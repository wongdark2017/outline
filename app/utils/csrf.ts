import { getCookie } from "tiny-cookie";
import { CSRF } from "@shared/constants";

/**
 * Reads the CSRF cookie for the current protocol, matching server validation.
 * HTTPS requires the host-bound cookie and never falls back to the HTTP cookie.
 *
 * @returns the token, or an empty string when the matching cookie is absent.
 */
export function getCSRFToken(): string {
  const cookieName =
    window.location.protocol === "https:"
      ? CSRF.secureCookieName
      : CSRF.cookieName;
  return getCookie(cookieName) ?? "";
}
