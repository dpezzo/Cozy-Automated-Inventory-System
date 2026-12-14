import { describe, it, expect } from "vitest";
import { describeMailboxError } from "./imapError";

describe("describeMailboxError", () => {
  it("names a refused sign-in and repeats the server's reply", () => {
    const err = Object.assign(new Error("Command failed"), { authenticationFailed: true, serverResponseCode: "AUTHENTICATIONFAILED", responseText: "Invalid credentials (Failure)" });
    expect(describeMailboxError(err)).toBe(
      "The mailbox refused the sign-in. Check AUTOPILOT_IMAP_USER and the app password in AUTOPILOT_IMAP_PASSWORD. The mail server said: AUTHENTICATIONFAILED Invalid credentials (Failure)",
    );
  });

  it("keeps the message and code for other failures", () => {
    expect(describeMailboxError(Object.assign(new Error("Connection timed out"), { code: "ETIMEDOUT" }))).toBe("Connection timed out (ETIMEDOUT).");
  });
});
