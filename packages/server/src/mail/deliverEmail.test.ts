import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const insertAuditLog = vi.fn();
vi.mock("../db", () => ({ getRepository: () => ({ insertAuditLog }) }));

import { deliverEmail, isPlaceholderAddress } from "./deliverEmail";

const email = { subject: "Report", html: "<p>Hi</p>", text: "Hi" };

describe("deliverEmail", () => {
  const send = vi.fn();
  const resend = { emails: { send } } as never;

  beforeEach(() => {
    send.mockReset().mockResolvedValue({ data: { id: "1" }, error: null });
    insertAuditLog.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recognizes placeholder addresses without catching real ones", () => {
    expect(isPlaceholderAddress("a@example.com")).toBe(true);
    expect(isPlaceholderAddress("autopilot@service.invalid")).toBe(true);
    expect(isPlaceholderAddress("a@delutti.com")).toBe(false);
    expect(isPlaceholderAddress("a@myexample.com")).toBe(false);
  });

  it("leaves placeholder addresses off and still sends to the rest", async () => {
    await deliverEmail(resend, { ...email, to: ["a@example.com", "cale@delutti.com"] });
    expect(send.mock.calls[0]![0].to).toEqual(["cale@delutti.com"]);
    expect(insertAuditLog).not.toHaveBeenCalled();
  });

  it("records a refusal Resend returns without throwing", async () => {
    send.mockResolvedValue({ data: null, error: { name: "validation_error", message: "Refused" } });
    await deliverEmail(resend, { ...email, to: ["cale@delutti.com"] });
    expect(insertAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "EMAIL_SEND_FAILED", details: { subject: "Report", to: ["cale@delutti.com"], error: "Refused" } }),
    );
  });

  it("records a thrown error and never throws itself", async () => {
    send.mockRejectedValue(new Error("Resend API down"));
    insertAuditLog.mockRejectedValue(new Error("db down"));
    await expect(deliverEmail(resend, { ...email, to: ["cale@delutti.com"] })).resolves.toBeUndefined();
    expect(insertAuditLog).toHaveBeenCalled();
  });

  it("records it when no address is left to send to", async () => {
    await deliverEmail(resend, { ...email, to: ["a@example.com"] });
    expect(send).not.toHaveBeenCalled();
    expect(insertAuditLog).toHaveBeenCalled();
  });
});
