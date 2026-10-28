// @vitest-isolate true
import { randomUUID } from "node:crypto";
import Redis from "@server/storage/redis";
import { EmailSigninRequest } from "./EmailSigninRequest";
import type { EmailSigninRequestData } from "./EmailSigninRequest";

const redis = Redis.defaultClient;

describe("EmailSigninRequest", () => {
  let request: EmailSigninRequestData;
  let now: number;
  let cooldownKey: string;
  let hourlyKey: string;

  beforeEach(() => {
    now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);

    // ioredis-mock TIME rounds wall seconds and reads its fraction from hrtime.
    vi.spyOn(Date.prototype, "getTime").mockImplementation(
      () => Math.floor(now / 1000) * 1000
    );
    vi.spyOn(process, "hrtime").mockImplementation(() => [
      0,
      (now % 1000) * 1000000,
    ]);
    request = {
      teamId: randomUUID(),
      email: "User@Example.COM",
      requestId: randomUUID(),
      requestedAt: now,
    };
    const scope = `${request.teamId}:${request.email.trim().toLowerCase()}`;
    cooldownKey = `email_signin_cooldown:${scope}`;
    hourlyKey = `email_signin_hourly:${scope}`;
  });

  afterEach(async () => {
    await redis.del(
      ...Object.values(
        EmailSigninRequest.getKeys(request.teamId, request.email)
      ),
      cooldownKey,
      hourlyKey
    );
    vi.restoreAllMocks();
  });

  it("normalizes team/email keys and immediately replaces the latest request", async () => {
    expect(await EmailSigninRequest.admit(request)).toBe(true);
    const next = {
      ...request,
      email: " user@example.com ",
      requestId: randomUUID(),
    };
    expect(await EmailSigninRequest.admit(next)).toBe(true);
    const keys = EmailSigninRequest.getKeys(request.teamId, request.email);
    expect(await redis.get(keys.latest)).toBe(next.requestId);
    expect(await redis.pttl(keys.latest)).toBe(600000);
    expect(await EmailSigninRequest.isCurrent(request)).toBe(false);
    expect(await EmailSigninRequest.isCurrent(next)).toBe(true);
  });

  it("admits repeated immediate requests without writing send quota keys", async () => {
    const keys = EmailSigninRequest.getKeys(request.teamId, request.email);
    let latestRequest = request;
    for (let i = 0; i < 16; i++) {
      const next = { ...request, requestId: randomUUID() };
      expect(await EmailSigninRequest.admit(next)).toBe(true);
      expect(await redis.get(keys.latest)).toBe(next.requestId);
      expect(await redis.get(cooldownKey)).toBeNull();
      expect(await redis.get(hourlyKey)).toBeNull();
      if (i > 0) {
        expect(await EmailSigninRequest.isCurrent(latestRequest)).toBe(false);
      }
      latestRequest = next;
    }
    expect(await EmailSigninRequest.isCurrent(latestRequest)).toBe(true);
    expect(await redis.pttl(keys.latest)).toBe(600000);
  });

  it("ignores obsolete cooldown and hourly keys without changing them", async () => {
    await redis.set(cooldownKey, "1", "PX", 45000);
    await redis.set(hourlyKey, "5", "PX", 3500000);
    expect(await EmailSigninRequest.admit(request)).toBe(true);
    expect(await redis.get(cooldownKey)).toBe("1");
    expect(await redis.pttl(cooldownKey)).toBe(45000);
    expect(await redis.get(hourlyKey)).toBe("5");
    expect(await redis.pttl(hourlyKey)).toBe(3500000);
  });

  it("invalidates the prior code, resets challenge attempts and preserves daily failures", async () => {
    const keys = EmailSigninRequest.getKeys(request.teamId, request.email);
    await redis.set(keys.verifier, "old-hmac", "PX", 120000);
    await redis.set(keys.legacyVerifier, "123456", "PX", 120000);
    await redis.set(keys.attempts, "3", "PX", 1000);
    await redis.set(keys.failures, "8", "PX", 800000);
    expect(await EmailSigninRequest.admit(request)).toBe(true);
    expect(await redis.get(keys.verifier)).toBeNull();
    expect(await redis.get(keys.legacyVerifier)).toBeNull();
    expect(await redis.get(keys.attempts)).toBeNull();
    expect(await redis.pttl(keys.attempts)).toBe(-2);
    expect(await redis.get(keys.failures)).toBe("8");
    expect(await redis.pttl(keys.failures)).toBeLessThanOrEqual(800000);
  });

  it("leaves existing verifier/pointer untouched when request metadata is expired", async () => {
    expect(await EmailSigninRequest.admit(request)).toBe(true);
    const keys = EmailSigninRequest.getKeys(request.teamId, request.email);
    await redis.set(keys.verifier, "old-hmac");
    await redis.set(keys.attempts, "5", "PX", 200000);
    await redis.set(keys.failures, "8", "PX", 400000);
    expect(
      await EmailSigninRequest.admit({
        ...request,
        requestId: randomUUID(),
        requestedAt: now - 600000,
      })
    ).toBe(false);
    expect(await redis.get(keys.latest)).toBe(request.requestId);
    expect(await redis.get(keys.verifier)).toBe("old-hmac");
    expect(await redis.get(keys.attempts)).toBe("5");
    expect(await redis.pttl(keys.attempts)).toBe(200000);
    expect(await redis.get(keys.failures)).toBe("8");
    expect(await redis.pttl(keys.failures)).toBe(400000);
  });

  it("guards replaced, consumed, expired and missing-identity worker tasks", async () => {
    expect(await EmailSigninRequest.isCurrent(request)).toBe(false);
    await EmailSigninRequest.admit(request);
    expect(await EmailSigninRequest.isCurrent(request)).toBe(true);
    expect(
      await EmailSigninRequest.isCurrent({ ...request, requestId: "" })
    ).toBe(false);
    const next = {
      ...request,
      requestId: randomUUID(),
      requestedAt: now + 60000,
    };
    now += 60000;
    await EmailSigninRequest.admit(next);
    expect(await EmailSigninRequest.isCurrent(request)).toBe(false);
    expect(await EmailSigninRequest.clear(request)).toBe(false);
    expect(await EmailSigninRequest.isCurrent(next)).toBe(true);
    expect(await EmailSigninRequest.clear(next)).toBe(true);
    expect(await EmailSigninRequest.isCurrent(next)).toBe(false);
    now = next.requestedAt + 600000;
    expect(await EmailSigninRequest.isCurrent(next)).toBe(false);
    expect(
      await EmailSigninRequest.admit({ ...request, requestedAt: now - 600000 })
    ).toBe(false);
  });

  it.each([-30000, 30000])(
    "accepts %i ms host skew without moving the request deadline",
    async (skew) => {
      request.requestedAt = now + skew;
      expect(EmailSigninRequest.isValid(request)).toBe(true);
      expect(await EmailSigninRequest.admit(request)).toBe(true);
      expect(await EmailSigninRequest.isCurrent(request)).toBe(true);
      const keys = EmailSigninRequest.getKeys(request.teamId, request.email);
      expect(await redis.pttl(keys.latest)).toBe(600000 + skew);
    }
  );

  it("rejects future drift beyond thirty seconds and expires at the absolute deadline", async () => {
    expect(
      EmailSigninRequest.isValid({ ...request, requestedAt: now + 30001 })
    ).toBe(false);
    expect(
      await EmailSigninRequest.admit({ ...request, requestedAt: now + 30001 })
    ).toBe(false);
    expect(
      EmailSigninRequest.isValid({ ...request, requestedAt: now - 600000 })
    ).toBe(false);
    expect(await EmailSigninRequest.admit(request)).toBe(true);
    now = request.requestedAt + 600000;
    expect(await EmailSigninRequest.isCurrent(request)).toBe(false);
  });

  it("preserves supersession, remaining lifetime and daily failures", async () => {
    const keys = EmailSigninRequest.getKeys(request.teamId, request.email);
    expect(await EmailSigninRequest.admit(request)).toBe(true);
    await redis.set(keys.verifier, "old-hmac", "PX", 600000);
    await redis.set(keys.legacyVerifier, "123456", "PX", 600000);
    await redis.set(keys.attempts, "5", "PX", 600000);
    await redis.set(keys.failures, "30", "PX", 86400000);
    now += 120000;
    const next = { ...request, requestId: randomUUID() };

    expect(await EmailSigninRequest.admit(next)).toBe(true);
    expect(await redis.pttl(keys.latest)).toBe(480000);
    expect(await EmailSigninRequest.isCurrent(request)).toBe(false);
    expect(await EmailSigninRequest.isCurrent(next)).toBe(true);
    expect(await EmailSigninRequest.clear(request)).toBe(false);
    expect(await redis.get(keys.verifier)).toBeNull();
    expect(await redis.get(keys.legacyVerifier)).toBeNull();
    expect(await redis.get(keys.attempts)).toBeNull();
    expect(await redis.get(keys.failures)).toBe("30");
    expect(await redis.pttl(keys.failures)).toBe(86280000);

    now = request.requestedAt + 600000;
    expect(await EmailSigninRequest.isCurrent(next)).toBe(false);
    expect(await EmailSigninRequest.admit(next)).toBe(false);
    expect(
      await EmailSigninRequest.admit({
        ...next,
        requestedAt: now + 30001,
      })
    ).toBe(false);
    expect(await redis.get(keys.latest)).toBeNull();
    expect(await redis.get(keys.failures)).toBe("30");
  });

  it("fails closed on Redis failure", async () => {
    vi.spyOn(redis, "eval").mockRejectedValueOnce(new Error("unavailable"));
    await expect(EmailSigninRequest.admit(request)).rejects.toThrow(
      "unavailable"
    );
  });
});
