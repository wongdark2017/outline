import {
  formatEmailSigninTime,
  getEmailSigninDevice,
} from "./emailSigninMetadata";

describe("getEmailSigninDevice", () => {
  it.each([
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0",
      "Edge",
      "Windows",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36",
      "Chrome",
      "macOS",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15",
      "Safari",
      "macOS",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0",
      "Firefox",
      "Linux",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1",
      "Safari",
      "iOS",
    ],
    [
      "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/130.0 Mobile Safari/604.1",
      "Chrome",
      "iOS",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 FxiOS/130.0 Mobile Safari/605.1.15",
      "Firefox",
      "iOS",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 EdgiOS/130.0 Mobile Safari/605.1.15",
      "Edge",
      "iOS",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36 EdgA/130.0",
      "Edge",
      "Android",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36",
      "Chrome",
      "Android",
    ],
  ])(
    "recognizes overlapping browser/OS tokens in %s",
    (ua, browser, operatingSystem) => {
      expect(getEmailSigninDevice(ua)).toEqual({ browser, operatingSystem });
    }
  );

  it.each(["", "private-device-header", "curl/8.10.1"])(
    "leaves unrecognized names absent for %s",
    (userAgent) => {
      expect(getEmailSigninDevice(userAgent)).toEqual({
        browser: undefined,
        operatingSystem: undefined,
      });
    }
  );
});

describe("formatEmailSigninTime", () => {
  it("omits seconds without rounding the request time or cutoff", () => {
    const request = Date.parse("2026-10-27T10:12:59.999Z");
    expect(formatEmailSigninTime(request, "Asia/Shanghai", "en_US")).toBe(
      "Oct 27, 2026, 18:12 GMT+08:00 (Asia/Shanghai)"
    );
    expect(
      formatEmailSigninTime(request + 600000, "Asia/Shanghai", "en_US")
    ).toBe("Oct 27, 2026, 18:22 GMT+08:00 (Asia/Shanghai)");
  });

  it("shows a date, UTC offset and the user's zone across midnight", () => {
    const request = Date.parse("2026-12-31T15:55:00Z");
    expect(formatEmailSigninTime(request, "Asia/Shanghai", "en_US")).toBe(
      "Dec 31, 2026, 23:55 GMT+08:00 (Asia/Shanghai)"
    );
    expect(
      formatEmailSigninTime(request + 600000, "Asia/Shanghai", "en_US")
    ).toBe("Jan 1, 2027, 00:05 GMT+08:00 (Asia/Shanghai)");
  });

  it("formats each side of a daylight-saving transition with its own offset", () => {
    const request = Date.parse("2026-11-01T05:55:00Z");
    expect(formatEmailSigninTime(request, "America/New_York")).toBe(
      "Nov 1, 2026, 01:55 GMT-04:00 (America/New_York)"
    );
    expect(formatEmailSigninTime(request + 600000, "America/New_York")).toBe(
      "Nov 1, 2026, 01:05 GMT-05:00 (America/New_York)"
    );
  });

  it.each([undefined, null, "", "Invalid/Zone"])(
    "uses UTC for missing or invalid zones: %s",
    (timezone) => {
      expect(
        formatEmailSigninTime(Date.parse("2026-10-27T10:02:00Z"), timezone)
      ).toMatch(/^Oct 27, 2026, 10:02 GMT(?:\+00:00)? \(UTC\)$/);
    }
  );

  it("handles CLDR language preferences and invalid legacy language values", () => {
    const request = Date.parse("2026-01-02T10:00:00Z");
    expect(formatEmailSigninTime(request, "UTC", "fr_FR")).toContain("janv.");
    expect(formatEmailSigninTime(request, "UTC", "not a locale")).toMatch(
      /^Jan 2, 2026, 10:00 GMT(?:\+00:00)? \(UTC\)$/
    );
  });

  it("does not inherit the worker host's time zone", () => {
    const previous = process.env.TZ;
    process.env.TZ = "Pacific/Honolulu";
    try {
      expect(formatEmailSigninTime(Date.parse("2026-01-02T10:00:00Z"))).toMatch(
        /^Jan 2, 2026, 10:00 GMT(?:\+00:00)? \(UTC\)$/
      );
    } finally {
      if (previous === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previous;
      }
    }
  });
});
