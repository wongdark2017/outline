import type { JSDOM } from "jsdom";
import { getCookie } from "tiny-cookie";
import { CSRF } from "@shared/constants";
import { getCSRFToken } from "./csrf";

declare const jsdom: JSDOM;

vi.mock("tiny-cookie", () => ({ getCookie: vi.fn() }));

describe("getCSRFToken", () => {
  const originalUrl = window.location.href;
  const cookies = new Map<string, string>();

  beforeEach(() => {
    vi.mocked(getCookie).mockImplementation(
      (name) => cookies.get(name) ?? null
    );
  });

  afterEach(() => {
    cookies.clear();
    vi.clearAllMocks();
    jsdom.reconfigure({ url: originalUrl });
  });

  it.each([
    {
      protocol: "http",
      secure: "old-secure-token",
      plain: "fresh-http-token",
      expected: "fresh-http-token",
    },
    {
      protocol: "http",
      secure: undefined,
      plain: "http-token",
      expected: "http-token",
    },
    {
      protocol: "http",
      secure: "old-secure-token",
      plain: undefined,
      expected: "",
    },
    { protocol: "http", secure: undefined, plain: undefined, expected: "" },
    {
      protocol: "https",
      secure: "host-bound-token",
      plain: "other-token",
      expected: "host-bound-token",
    },
    {
      protocol: "https",
      secure: "host-bound-token",
      plain: undefined,
      expected: "host-bound-token",
    },
    {
      protocol: "https",
      secure: undefined,
      plain: "untrusted-plain-token",
      expected: "",
    },
    { protocol: "https", secure: undefined, plain: undefined, expected: "" },
  ])(
    "uses the matching cookie on $protocol with secure=$secure and plain=$plain",
    ({ protocol, secure, plain, expected }) => {
      jsdom.reconfigure({ url: `${protocol}://localhost:3000` });
      if (secure !== undefined) {
        cookies.set(CSRF.secureCookieName, secure);
      }
      if (plain !== undefined) {
        cookies.set(CSRF.cookieName, plain);
      }

      expect(getCSRFToken()).toBe(expected);
    }
  );

  it("reads a rotated token again for each request attempt", () => {
    jsdom.reconfigure({ url: "http://localhost:3000" });
    cookies.set(CSRF.cookieName, "first-token");
    expect(getCSRFToken()).toBe("first-token");

    cookies.set(CSRF.cookieName, "rotated-token");
    expect(getCSRFToken()).toBe("rotated-token");
  });
});
