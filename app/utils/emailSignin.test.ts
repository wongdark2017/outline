import { Client, EmailSigninMethod } from "@shared/types";
import env from "~/env";
import {
  clearPendingEmailSignin,
  consumeEmailSigninFailure,
  emailSigninTiming,
  readPendingEmailSignin,
  receiveEmailSignin,
  savePendingEmailSignin,
} from "./emailSignin";

const serverTime = 1_800_000_000_000;
const response = {
  success: true,
  method: EmailSigninMethod.Code,
  requestedAt: serverTime,
} as const;

beforeEach(() => {
  delete env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED;
  sessionStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(serverTime);
});

afterEach(() => {
  delete env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("email sign-in local timers", () => {
  it("allows immediate resends with sending limits disabled while preserving expiry", () => {
    env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED = false;
    const pending = receiveEmailSignin(
      "alice@example.com",
      Client.Web,
      response
    );

    for (const elapsed of [-5_000, 0, 59_000, 60_000, 599_000, 600_000]) {
      vi.setSystemTime(serverTime + elapsed);
      expect(emailSigninTiming(pending)).toEqual({
        resendSeconds: 0,
        expired: elapsed >= 600_000,
      });
    }
  });

  it.each([true, undefined, "false"])(
    "retains the cooldown unless the public setting is boolean false: %s",
    (enabled) => {
      env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED = enabled;
      const pending = receiveEmailSignin(
        "alice@example.com",
        Client.Web,
        response
      );
      expect(emailSigninTiming(pending)).toEqual({
        resendSeconds: 60,
        expired: false,
      });
      vi.setSystemTime(serverTime + 59_000);
      expect(emailSigninTiming(pending).resendSeconds).toBe(1);
      vi.setSystemTime(serverTime + 60_000);
      expect(emailSigninTiming(pending).resendSeconds).toBe(0);
    }
  );

  it.each([-300_000, 0, 300_000])(
    "keeps both boundaries with a %i ms device offset and restoration",
    (offset) => {
      vi.setSystemTime(serverTime + offset);
      const pending = receiveEmailSignin(
        " Alice@Example.com ",
        Client.Web,
        response
      );
      expect(pending.email).toBe("alice@example.com");
      expect(pending.requestedAt).toBe(serverTime);
      expect(pending.receivedAtLocal).toBe(serverTime + offset);

      for (const [elapsed, resendSeconds, expired] of [
        [59_000, 1, false],
        [60_000, 0, false],
        [599_000, 0, false],
        [600_000, 0, true],
      ] as const) {
        vi.setSystemTime(serverTime + offset + elapsed);
        const restored = readPendingEmailSignin();
        expect(restored).toEqual(pending);
        if (!restored) {
          throw new Error("Expected pending request");
        }
        expect(emailSigninTiming(restored)).toEqual({ resendSeconds, expired });
      }
    }
  );

  it("starts a fresh local window for each completed resend and preserves cumulative counts", () => {
    const original = receiveEmailSignin(
      "alice@example.com",
      Client.Desktop,
      response
    );
    const failed = consumeEmailSigninFailure({
      ...original,
      awaitingResult: true,
    });
    vi.setSystemTime(serverTime + 61_000);
    const resent = receiveEmailSignin(
      original.email,
      original.client,
      { ...response, requestedAt: serverTime + 61_000 },
      failed
    );
    expect(resent).toMatchObject({
      failures: 1,
      resendCount: 1,
      awaitingResult: false,
      receivedAtLocal: serverTime + 61_000,
    });
    expect(emailSigninTiming(resent)).toEqual({
      resendSeconds: 60,
      expired: false,
    });
    expect(readPendingEmailSignin()).toEqual(resent);
  });
});

describe("email sign-in recovery metadata", () => {
  it("consumes each invalid callback only once, including after refresh", () => {
    const pending = receiveEmailSignin(
      "alice@example.com",
      Client.Web,
      response
    );
    savePendingEmailSignin({ ...pending, awaitingResult: true });
    const failed = consumeEmailSigninFailure({
      ...pending,
      awaitingResult: true,
    });
    expect(failed.failures).toBe(1);
    expect(consumeEmailSigninFailure(failed)).toBe(failed);
    expect(readPendingEmailSignin()).toEqual(failed);
  });

  it("writes only the metadata whitelist even if the caller includes credentials", () => {
    const pending = receiveEmailSignin(
      "alice@example.com",
      Client.Web,
      response
    );
    savePendingEmailSignin(
      Object.assign({}, pending, {
        code: "123456",
        token: "secret-token",
        requestIp: "127.0.0.1",
        userAgent: "private-agent",
      })
    );
    const raw = sessionStorage.getItem("email-signin-pending");
    expect(raw).toBe(JSON.stringify(pending));
    expect(raw).not.toMatch(/123456|secret-token|127\.0\.0\.1|private-agent/);
  });

  it("clears prior codes for link responses and explicit cleanup", () => {
    receiveEmailSignin("alice@example.com", Client.Web, response);
    const link = receiveEmailSignin("alice@example.com", Client.Web, {
      ...response,
      method: EmailSigninMethod.Link,
    });
    expect(link.method).toBe(EmailSigninMethod.Link);
    expect(readPendingEmailSignin()).toBeUndefined();
    receiveEmailSignin("alice@example.com", Client.Web, response);
    clearPendingEmailSignin();
    expect(readPendingEmailSignin()).toBeUndefined();
  });

  it.each([
    "{",
    "null",
    JSON.stringify({ ...response, email: "alice@example.com" }),
    JSON.stringify({ ...response, receivedAtLocal: -1 }),
  ])("discards corrupt storage: %s", (raw) => {
    sessionStorage.setItem("email-signin-pending", raw);
    expect(readPendingEmailSignin()).toBeUndefined();
    expect(sessionStorage.getItem("email-signin-pending")).toBeNull();
  });

  it("keeps the current flow usable when session storage is unavailable", () => {
    vi.spyOn(window.Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Blocked storage");
    });
    vi.spyOn(window.Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Blocked storage");
    });
    vi.spyOn(window.Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("Blocked storage");
    });
    expect(readPendingEmailSignin()).toBeUndefined();
    expect(() =>
      receiveEmailSignin("alice@example.com", Client.Web, response)
    ).not.toThrow();
    expect(() => clearPendingEmailSignin()).not.toThrow();
  });
});
