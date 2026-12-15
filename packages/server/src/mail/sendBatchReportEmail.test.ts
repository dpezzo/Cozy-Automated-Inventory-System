import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const getRepository = vi.fn();
vi.mock("../db", () => ({ getRepository: () => getRepository() }));

const getResendClient = vi.fn();
vi.mock("./resendClient", () => ({ getResendClient: () => getResendClient() }));

const getRunSummary = vi.fn();
const getWarningCodeBreakdown = vi.fn();
vi.mock("../domain/runService", () => ({
  getRunSummary: (...args: unknown[]) => getRunSummary(...args),
  getWarningCodeBreakdown: (...args: unknown[]) => getWarningCodeBreakdown(...args),
}));

vi.mock("../domain/batchService", () => ({ vendorSlugFromRuleId: (ruleId: string) => ruleId.split("-")[0] }));

function baseRepo(overrides: Record<string, unknown> = {}) {
  return {
    getReportEnabled: vi.fn().mockResolvedValue(true),
    getReportRecipientEmail: vi.fn().mockResolvedValue("ops@customdomain.com"),
    getMivaActiveSite: vi.fn().mockResolvedValue("development"),
    findBatchById: vi.fn().mockResolvedValue({ id: "batch-1", runId: "run-1" }),
    findRunById: vi.fn().mockResolvedValue({ id: "run-1", ruleId: "acme-inventory-v1", runDate: "2026-10-15" }),
    findVendorConfigByKey: vi.fn().mockResolvedValue({ vendorLabel: "Acme Test Brand" }),
    listRunRows: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function basePushResult() {
  return {
    pushed: 5,
    failed: 0,
    verificationMismatches: 0,
    results: [
      { productCode: "P1", success: true },
      { productCode: "P2", success: true },
    ],
  };
}

describe("sendBatchReportEmail", () => {
  const send = vi.fn().mockResolvedValue({ data: { id: "email-1" }, error: null });

  beforeEach(() => {
    getRepository.mockReset();
    getResendClient.mockReset();
    getRunSummary
      .mockReset()
      .mockResolvedValue({ total: 10, byReviewClass: { CLEAN: 8, WARNING: 2 }, byDecisionStatus: { APPROVED: 10 }, changed: 2, unchanged: 8 });
    getWarningCodeBreakdown.mockReset().mockResolvedValue([]);
    send.mockClear();
    // getResendClient() itself is mocked above, so RESEND_API_KEY is irrelevant here --
    // only APP_BASE_URL (read directly in sendBatchReportEmail.ts) needs stubbing.
    vi.stubEnv("APP_BASE_URL", "https://app.example.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("never calls resend.emails.send when getResendClient() returns null (no API key configured)", async () => {
    getResendClient.mockReturnValue(null);
    getRepository.mockReturnValue(baseRepo());

    const { sendBatchReportEmail } = await import("./sendBatchReportEmail");
    await expect(
      sendBatchReportEmail({ batchId: "batch-1", target: "update", action: "API_PUSH_SUCCEEDED", pushResult: basePushResult() }),
    ).resolves.toBeUndefined();

    expect(send).not.toHaveBeenCalled();
  });

  it("never calls resend.emails.send when reports are disabled, even if a key is configured", async () => {
    getResendClient.mockReturnValue({ emails: { send } });
    getRepository.mockReturnValue(baseRepo({ getReportEnabled: vi.fn().mockResolvedValue(false) }));

    const { sendBatchReportEmail } = await import("./sendBatchReportEmail");
    await sendBatchReportEmail({ batchId: "batch-1", target: "update", action: "API_PUSH_SUCCEEDED", pushResult: basePushResult() });

    expect(send).not.toHaveBeenCalled();
  });

  it("sends to whatever the repository's recipient setting returns -- never a hardcoded address", async () => {
    getResendClient.mockReturnValue({ emails: { send } });
    getRepository.mockReturnValue(
      baseRepo({ getReportRecipientEmail: vi.fn().mockResolvedValue("someone-else@customdomain.com") }),
    );

    const { sendBatchReportEmail } = await import("./sendBatchReportEmail");
    await sendBatchReportEmail({ batchId: "batch-1", target: "update", action: "API_PUSH_SUCCEEDED", pushResult: basePushResult() });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].to).toEqual(["someone-else@customdomain.com"]);
  });

  it("lists used-up tracked products and copies the admins so tracking gets turned off", async () => {
    getResendClient.mockReturnValue({ emails: { send } });
    getRepository.mockReturnValue(
      baseRepo({
        listRunRows: vi.fn().mockResolvedValue([{ row: { productCode: "P-EMPTY", warningCodes: ["MIVA_TRACKED_STOCK_EMPTY"] } }]),
        listUsers: vi.fn().mockResolvedValue([{ email: "admin@customdomain.com", role: "admin", isActive: true }]),
      }),
    );

    const { sendBatchReportEmail } = await import("./sendBatchReportEmail");
    await sendBatchReportEmail({ batchId: "batch-1", target: "update", action: "API_PUSH_SUCCEEDED", pushResult: basePushResult() });

    expect(send.mock.calls[0]![0].to).toEqual(["ops@customdomain.com", "admin@customdomain.com"]);
    expect(send.mock.calls[0]![0].html).toContain("P-EMPTY");
    expect(send.mock.calls[0]![0].text).toContain("P-EMPTY");
  });

  it("swallows a resend.emails.send rejection and logs it, never throwing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockRejectedValueOnce(new Error("Resend API down"));
    getResendClient.mockReturnValue({ emails: { send } });
    getRepository.mockReturnValue(baseRepo());

    const { sendBatchReportEmail } = await import("./sendBatchReportEmail");
    await expect(
      sendBatchReportEmail({ batchId: "batch-1", target: "update", action: "API_PUSH_SUCCEEDED", pushResult: basePushResult() }),
    ).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("computes skippedCount as total minus approved rows, never double-counting BLOCKED+PENDING overlap", async () => {
    // Regression test for a real production bug: 6841 total rows, 78 clean,
    // the rest a mix of BLOCKED (always PENDING) and UNCHANGED-but-undecided
    // (also PENDING) rows. The old formula (byReviewClass.BLOCKED +
    // byDecisionStatus.PENDING) double-counted every BLOCKED row, since it's
    // PENDING in *both* buckets, producing a reported skipped count (13203)
    // that exceeded the run's own total (6841).
    getRunSummary.mockResolvedValue({
      total: 6841,
      byReviewClass: { CLEAN: 78, BLOCKED: 6600, UNCHANGED: 163 },
      byDecisionStatus: { APPROVED: 5, PENDING: 6836 },
      changed: 5,
      unchanged: 6836,
    });
    getResendClient.mockReturnValue({ emails: { send } });
    getRepository.mockReturnValue(baseRepo());

    const { sendBatchReportEmail } = await import("./sendBatchReportEmail");
    await sendBatchReportEmail({
      batchId: "batch-1",
      target: "update",
      action: "API_PUSH_SUCCEEDED",
      pushResult: { pushed: 5, failed: 0, verificationMismatches: 0, results: [] },
    });

    expect(send).toHaveBeenCalledTimes(1);
    const html: string = send.mock.calls[0]![0].html;
    // 6841 total - 5 approved = 6836, matching byDecisionStatus.PENDING exactly -- never 13203.
    expect(html).toContain("Skipped &middot; 6836");
  });

  it("resolves without sending when the batch or run can no longer be found", async () => {
    getResendClient.mockReturnValue({ emails: { send } });
    getRepository.mockReturnValue(baseRepo({ findBatchById: vi.fn().mockResolvedValue(null) }));

    const { sendBatchReportEmail } = await import("./sendBatchReportEmail");
    await sendBatchReportEmail({ batchId: "missing", target: "update", action: "API_PUSH_SUCCEEDED", pushResult: basePushResult() });

    expect(send).not.toHaveBeenCalled();
  });
});
