import { z } from "zod";
import { Client, EmailSigninMethod } from "@shared/types";
import env from "~/env";

/** The normal, recipient-independent response from email sign-in. */
export interface EmailSigninResponse {
  success: true;
  method: EmailSigninMethod;
  requestedAt: number;
}

/** Public request metadata retained while waiting for email sign-in. */
export interface PendingEmailSignin {
  email: string;
  client: Client;
  method: EmailSigninMethod;
  requestedAt: number;
  receivedAtLocal: number;
  failures: number;
  resendCount: number;
  awaitingResult: boolean;
}

const storageKey = "email-signin-pending";
const resendInterval = 60_000;
const pendingLifetime = 600_000;
const pendingSchema = z
  .object({
    email: z.string().email(),
    client: z.nativeEnum(Client),
    method: z.literal(EmailSigninMethod.Code),
    requestedAt: z.number().int().nonnegative(),
    receivedAtLocal: z.number().int().nonnegative(),
    failures: z.number().int().nonnegative(),
    resendCount: z.number().int().nonnegative(),
    awaitingResult: z.boolean(),
  })
  .strict();

/**
 * Clears pending sign-in metadata, including when storage is unavailable.
 *
 * @returns nothing.
 */
export function clearPendingEmailSignin(): void {
  try {
    sessionStorage.removeItem(storageKey);
  } catch (_error) {
    // Private browsing and storage policies must not prevent sign-in.
  }
}

/**
 * Persists only public metadata for a recoverable code flow.
 *
 * @param pending the pending request metadata.
 * @returns nothing.
 */
export function savePendingEmailSignin(pending: PendingEmailSignin): void {
  if (pending.method !== EmailSigninMethod.Code) {
    clearPendingEmailSignin();
    return;
  }

  try {
    sessionStorage.setItem(
      storageKey,
      JSON.stringify({
        email: pending.email,
        client: pending.client,
        method: pending.method,
        requestedAt: pending.requestedAt,
        receivedAtLocal: pending.receivedAtLocal,
        failures: pending.failures,
        resendCount: pending.resendCount,
        awaitingResult: pending.awaitingResult,
      })
    );
  } catch (_error) {
    // The in-memory flow remains usable without session storage.
  }
}

/**
 * Restores validated metadata without comparing server and device clocks.
 *
 * @returns the pending code request, or undefined for absent/corrupt storage.
 */
export function readPendingEmailSignin(): PendingEmailSignin | undefined {
  try {
    const value = sessionStorage.getItem(storageKey);
    if (!value) {
      return undefined;
    }
    const result = pendingSchema.safeParse(JSON.parse(value));
    if (result.success) {
      return result.data;
    }
  } catch (_error) {
    // Malformed or unavailable storage must not crash the login page.
  }
  clearPendingEmailSignin();
  return undefined;
}

/**
 * Starts the local waiting window when a normal response reaches the device.
 *
 * @param email the requested recipient.
 * @param client the originating client.
 * @param response the normal response, without any delivery information.
 * @param previous the prior flow for a completed resend.
 * @returns newly persisted metadata; no credential is retained.
 */
export function receiveEmailSignin(
  email: string,
  client: Client,
  response: EmailSigninResponse,
  previous?: PendingEmailSignin
): PendingEmailSignin {
  const pending: PendingEmailSignin = {
    email: email.trim().toLowerCase(),
    client,
    method: response.method,
    requestedAt: response.requestedAt,
    receivedAtLocal: Date.now(),
    failures: previous?.failures ?? 0,
    resendCount: previous ? previous.resendCount + 1 : 0,
    awaitingResult: false,
  };
  savePendingEmailSignin(pending);
  return pending;
}

/**
 * Computes local timers, allowing resends when sending limits are disabled.
 *
 * @param pending the pending request metadata.
 * @param now the current device time.
 * @returns the remaining cooldown in seconds and local expiration state.
 */
export function emailSigninTiming(
  pending: PendingEmailSignin,
  now = Date.now()
) {
  const elapsed = Math.max(0, now - pending.receivedAtLocal);
  return {
    resendSeconds:
      env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED === false
        ? 0
        : Math.max(0, Math.ceil((resendInterval - elapsed) / 1000)),
    expired: elapsed >= pendingLifetime,
  };
}

/**
 * Records a returned invalid-code result once for the preceding submission.
 *
 * @param pending the pending request metadata.
 * @returns metadata with the awaiting flag consumed and failure count updated.
 */
export function consumeEmailSigninFailure(
  pending: PendingEmailSignin
): PendingEmailSignin {
  if (!pending.awaitingResult) {
    return pending;
  }
  const next = {
    ...pending,
    failures: pending.failures + 1,
    awaitingResult: false,
  };
  savePendingEmailSignin(next);
  return next;
}
