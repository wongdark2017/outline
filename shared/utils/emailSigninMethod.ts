import { EmailSigninMethodDefault } from "../constants";
import type { TeamPreferences } from "../types";
import { EmailSigninMethod, TeamPreference } from "../types";

/**
 * Resolves the explicit workspace method before the runtime installation fallback.
 *
 * @param preferences the raw workspace preferences, without materialized defaults.
 * @param runtimeDefault the public installation fallback, when available.
 * @returns the effective email sign-in method.
 */
export function resolveEmailSigninMethod(
  preferences?: TeamPreferences | null,
  runtimeDefault?: string
): EmailSigninMethod {
  const explicit = preferences?.[TeamPreference.EmailSigninMethod];
  if (explicit) {
    return explicit;
  }
  if (
    runtimeDefault === EmailSigninMethod.Code ||
    runtimeDefault === EmailSigninMethod.Link
  ) {
    return runtimeDefault;
  }
  return EmailSigninMethodDefault;
}
