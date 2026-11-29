import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SqliteRepository } from "../db/sqliteRepository";

// vite can't resolve the node:sqlite builtin by itself, so hand it the real module through Node's own loader.
vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});
// Real SQLite (migrations seed the K&H vendor) and real file storage in a temp dir; only the network is faked.
let repo: SqliteRepository;
vi.mock("../db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db")>()),
  getRepository: () => repo,
}));

import {
  downloadVendorFile,
  getVendorDownloadLink,
  listDownloadableVendors,
  listVendorDownloadLinks,
  setVendorDownloadLink,
  type Fetcher,
} from "./vendorDownloadService";

const LINK = "https://example.test/stock.php?custid=1&key=secret-key-123";
const KH_CSV = Buffer.from(
  [
    '"﻿Item ID",UPC,QOH,Cost,MAP,Brand,Weight,Length,Width,Height,"Item Name"',
    'KH1,000111111111,5,10,,"K&H Pet Products",1,1,1,1,"K&H Bed"',
    'X1,000222222222,9,10,,"Other Brand",1,1,1,1,"Other thing"',
    'KH2,000333333333,0,10,,"K&H Pet Products",1,1,1,1,"K&H Toy"',
  ].join("\n"),
  "utf8",
);
const OLLIIX_FILE = readFileSync(path.resolve(__dirname, "../../test-fixtures/synthetic/Olliix_synthetic_inventory.xlsx"));

function respond(body: Buffer | string, init: { status?: number; headers?: Record<string, string> } = {}): Fetcher {
  return async () => new Response(body, { status: init.status ?? 200, headers: init.headers });
}
const csvHeaders = { "content-type": "application/csv", "content-disposition": 'attachment; filename="psusa_inventory.csv";' };

let tmp: string;
let adminId: string;

async function auditActions(): Promise<{ action: string; details: unknown }[]> {
  return (await repo.listAuditLog(200)).map((e) => ({ action: e.action, details: e.details }));
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "vendor-download-"));
  process.env.UPLOAD_DIR = path.join(tmp, "files");
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
  adminId = (await repo.createUser({ email: "admin@example.com", role: "admin", passwordHash: "x" })).id;
});
afterAll(async () => {
  await repo.close();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.UPLOAD_DIR;
});

describe("vendor download links", () => {
  it("rejects links that are not http/https and unknown vendors", async () => {
    await expect(setVendorDownloadLink("kh", "not a url", adminId)).rejects.toMatchObject({ code: "INVALID_DOWNLOAD_LINK" });
    await expect(setVendorDownloadLink("kh", "ftp://example.test/file.csv", adminId)).rejects.toMatchObject({ code: "INVALID_DOWNLOAD_LINK" });
    await expect(setVendorDownloadLink("no-such-vendor", LINK, adminId)).rejects.toMatchObject({ name: "NotFoundError" });
    expect(await listDownloadableVendors()).toEqual([]);
  });

  it("saves a link, exposes only key + label to the Home page, and never logs the link itself", async () => {
    expect(await setVendorDownloadLink("kh", `  ${LINK}  `, adminId)).toBe(LINK);
    expect(await getVendorDownloadLink("kh")).toBe(LINK);
    expect(await listVendorDownloadLinks()).toEqual({ kh: LINK });
    const downloadable = await listDownloadableVendors();
    expect(downloadable).toHaveLength(1);
    expect(downloadable[0]).toEqual({ vendorKey: "kh", vendorLabel: expect.any(String) });
    expect(JSON.stringify(await repo.listAuditLog(200))).not.toContain("secret-key-123");
  });

  it("downloads the file, stores it as a K&H file under the server's filename, and logs it", async () => {
    const result = await downloadVendorFile("kh", adminId, false, respond(KH_CSV, { headers: csvHeaders }));
    expect(result.duplicateOf).toBeNull();
    expect(result.file.kind).toBe("kh_workbook");
    expect(result.file.originalFilename).toBe("psusa_inventory.csv");
    expect(result.file.rowCount).toBe(2);
    expect((await auditActions()).some((a) => a.action === "VENDOR_FILE_DOWNLOADED")).toBe(true);
  });

  it("an unchanged file is not stored again; the existing copy comes back instead", async () => {
    const before = (await repo.listFiles("kh_workbook")).length;
    const result = await downloadVendorFile("kh", adminId, false, respond(KH_CSV, { headers: csvHeaders }));
    expect(result.duplicateOf).not.toBeNull();
    expect((await repo.listFiles("kh_workbook")).length).toBe(before);
  });

  it("refuses an error status, an HTML page, an empty body and an unreachable server, without leaking the link", async () => {
    const cases: Fetcher[] = [
      respond("Not found", { status: 404 }),
      respond("<!DOCTYPE html><html><body>Please log in</body></html>", { headers: { "content-type": "text/html" } }),
      respond("<html><body>Login</body></html>", { headers: { "content-type": "application/csv" } }),
      respond(""),
      async () => {
        throw new TypeError("fetch failed");
      },
    ];
    for (const fetcher of cases) {
      const err = await downloadVendorFile("kh", adminId, false, fetcher).catch((e: Error & { code?: string }) => e);
      expect(err).toMatchObject({ code: "DOWNLOAD_FAILED" });
      expect(err.message).not.toContain("secret-key-123");
    }
    const failures = (await auditActions()).filter((a) => a.action === "VENDOR_FILE_DOWNLOAD_FAILED");
    expect(failures.length).toBeGreaterThanOrEqual(cases.length);
    expect(JSON.stringify(failures)).not.toContain("secret-key-123");
  });

  it("refuses a file that belongs to a different vendor instead of storing it", async () => {
    const before = (await repo.listFiles("olliix_workbook")).length;
    await expect(downloadVendorFile("kh", adminId, false, respond(OLLIIX_FILE))).rejects.toMatchObject({ code: "DOWNLOAD_VENDOR_MISMATCH" });
    expect((await repo.listFiles("olliix_workbook")).length).toBe(before);
  });

  it("removing the link takes the vendor off the Home page and blocks downloads", async () => {
    expect(await setVendorDownloadLink("kh", "", adminId)).toBeNull();
    expect(await listDownloadableVendors()).toEqual([]);
    expect(await listVendorDownloadLinks()).toEqual({});
    await expect(downloadVendorFile("kh", adminId, false, respond(KH_CSV))).rejects.toMatchObject({ code: "NO_DOWNLOAD_LINK" });
    expect((await auditActions()).some((a) => a.action === "VENDOR_DOWNLOAD_LINK_REMOVED")).toBe(true);
  });
});
