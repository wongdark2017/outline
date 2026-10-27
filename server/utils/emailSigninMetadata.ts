/** Browser and operating-system names supported in sign-in email copy. */
export interface EmailSigninDevice {
  browser?: "Chrome" | "Safari" | "Firefox" | "Edge";
  operatingSystem?: "macOS" | "Windows" | "iOS" | "Android" | "Linux";
}

/**
 * Coarsely identifies a requesting device without retaining user-agent details.
 *
 * @param userAgent the original request's user-agent header.
 * @returns recognized names, leaving unrecognized fields absent.
 */
export function getEmailSigninDevice(userAgent: string): EmailSigninDevice {
  const browser = /\b(?:Edg|Edge|EdgA|EdgiOS)\//.test(userAgent)
    ? "Edge"
    : /\b(?:Firefox|FxiOS)\//.test(userAgent)
      ? "Firefox"
      : /\b(?:Chrome|Chromium|CriOS)\//.test(userAgent)
        ? "Chrome"
        : /\bSafari\//.test(userAgent)
          ? "Safari"
          : undefined;
  const operatingSystem = /\b(?:iPhone|iPad|iPod)\b/.test(userAgent)
    ? "iOS"
    : /\bAndroid\b/.test(userAgent)
      ? "Android"
      : /\bWindows\b/.test(userAgent)
        ? "Windows"
        : /\b(?:Macintosh|Mac OS X)\b/.test(userAgent)
          ? "macOS"
          : /\bLinux\b/.test(userAgent)
            ? "Linux"
            : undefined;
  return { browser, operatingSystem };
}

/**
 * Formats an absolute email request time with an explicit date and time zone.
 *
 * @param timestamp the original request or credential cutoff in milliseconds.
 * @param timezone the live user's preferred time zone, falling back to UTC.
 * @param language the recipient's language, falling back to English.
 * @returns a localized timestamp including its IANA zone and UTC offset.
 */
export function formatEmailSigninTime(
  timestamp: number,
  timezone?: string | null,
  language?: string | null
): string {
  let timeZone = timezone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    timeZone = "UTC";
  }
  let locale = "en-US";
  if (language) {
    try {
      locale =
        Intl.DateTimeFormat.supportedLocalesOf(
          language.replace(/_/g, "-")
        )[0] || locale;
    } catch {
      // Invalid legacy language preferences must not prevent delivery.
    }
  }
  const formatted = new Intl.DateTimeFormat(locale, {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).format(timestamp);
  return `${formatted} (${timeZone})`;
}
