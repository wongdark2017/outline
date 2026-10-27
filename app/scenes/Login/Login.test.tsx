import { act } from "react";
import type { ButtonHTMLAttributes } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { createMemoryHistory } from "history";
import { Router } from "react-router-dom";
import { ThemeProvider } from "styled-components";
import { CSRF } from "@shared/constants";
import { light } from "@shared/styles/theme";
import { Client, EmailSigninMethod } from "@shared/types";
import type * as browserUtils from "@shared/utils/browser";
import { client } from "~/utils/ApiClient";
import env from "~/env";
import type { Config } from "~/stores/AuthStore";
import {
  readPendingEmailSignin,
  receiveEmailSignin,
  savePendingEmailSignin,
} from "~/utils/emailSignin";
import Login from "./Login";

const { auth, browser } = vi.hoisted(() => {
  const config: Config = {
    name: "Test workspace",
    providers: [{ id: "email", name: "Email", authUrl: "/auth/email" }],
  };
  return {
    browser: { isPWA: false },
    auth: {
      authenticated: false,
      isFetching: false,
      config,
      fetchConfig: vi.fn(() => Promise.resolve()),
    },
  };
});

vi.mock("~/hooks/useStores", () => ({ default: () => ({ auth }) }));
vi.mock("@shared/utils/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof browserUtils>()),
  get isPWA() {
    return browser.isPWA;
  },
}));
vi.mock("~/hooks/useCurrentUser", () => ({ default: () => undefined }));
vi.mock("~/hooks/useLastVisitedPath", () => ({
  useLastVisitedPath: () => ["/home"],
  usePostLoginPath: () => [() => undefined],
}));
vi.mock("~/components/ActionButton", () => ({
  default: (props: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props} />
  ),
}));
vi.mock("~/components/ChangeLanguage", () => ({ default: () => null }));
vi.mock("~/components/TeamLogo", () => ({ default: () => null }));
vi.mock("~/env", () => ({
  default: {
    URL: "http://localhost",
    APP_NAME: "Outline",
    ENVIRONMENT: "test",
  },
}));
vi.mock("./components/SwitchHostButton", () => ({
  SwitchHostButton: () => null,
}));
vi.mock("./components/PasskeyAuthenticationProvider", () => ({
  PasskeyAuthenticationProvider: () => null,
}));

const serverTime = 1_800_000_000_000;
const response = {
  success: true,
  method: EmailSigninMethod.Code,
  requestedAt: serverTime,
} as const;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  window.env.URL = "http://localhost";
  browser.isPWA = false;
  delete env.EMAIL_SIGNIN_DEFAULT_METHOD;
  delete env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED;
  auth.config.providers = [
    { id: "email", name: "Email", authUrl: "/auth/email" },
  ];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(serverTime);
  sessionStorage.clear();
  vi.mocked(client.post).mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  delete env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED;
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.cookie = `${CSRF.cookieName}=; max-age=0`;
});

/** Renders the real login, provider and Radix controls at a callback URL. */
async function renderLogin(path = "/") {
  const history = createMemoryHistory({ initialEntries: [path] });
  await act(async () => {
    root.render(
      <ThemeProvider theme={light}>
        <Router history={history}>
          <Login />
        </Router>
      </ThemeProvider>
    );
  });
  return history;
}

/** Finds a button by its visible text. */
function button(text: string): HTMLButtonElement {
  const result = Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent?.includes(text)
  );
  if (!result) {
    throw new Error(`Missing button: ${text}`);
  }
  return result;
}

/** Opens and submits email entry using normal browser form events. */
async function requestEmail(email = "alice@example.com") {
  if (!container.querySelector('input[type="email"]')) {
    await act(async () => button("Continue with Email").click());
  }
  const input = container.querySelector<HTMLInputElement>(
    'input[type="email"]'
  );
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  if (!input || !descriptor?.set) {
    throw new Error("Missing email input");
  }
  await act(async () => {
    descriptor.set?.call(input, email);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Send ").click());
}

/** Seeds a recoverable request without putting credentials in storage. */
function seedPending(failures = 0, awaitingResult = false, resendCount = 0) {
  const pending = receiveEmailSignin("alice@example.com", Client.Web, response);
  savePendingEmailSignin({ ...pending, failures, awaitingResult, resendCount });
}

/** Pastes through Radix's real sanitization and auto-submit path. */
async function pasteCode(value: string) {
  const group = container.querySelector('[role="group"]');
  if (!group) {
    throw new Error("Missing code group");
  }
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { getData: () => value },
  });
  await act(async () => group.dispatchEvent(event));
}

it.each([
  [EmailSigninMethod.Code, true],
  [EmailSigninMethod.Link, false],
])(
  "uses returned %s on a non-PWA browser without forceOTP",
  async (method, hasCode) => {
    vi.mocked(client.post).mockResolvedValue({ ...response, method });
    await renderLogin();
    await requestEmail();
    expect(!!container.querySelector('input[name="code"]')).toBe(hasCode);
    expect(button("Resend email in 60s").disabled).toBe(true);
    expect(client.post).toHaveBeenCalledWith(
      "http://localhost/auth/email",
      expect.objectContaining({ preferOTP: false })
    );
  }
);

it("preserves the forceOTP upgrade request and displays the returned code method", async () => {
  vi.mocked(client.post).mockResolvedValue(response);
  await renderLogin("/?forceOTP=true");
  await requestEmail();
  expect(client.post).toHaveBeenCalledWith(
    "http://localhost/auth/email",
    expect.objectContaining({ preferOTP: true })
  );
  expect(container.querySelector('input[name="code"]')).not.toBeNull();
});

it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
  "allows immediate %s resends with sending limits disabled and prevents duplicate in-flight requests",
  async (method) => {
    env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED = false;
    const result = { ...response, method };
    let complete: (value: typeof result) => void = () => {
      throw new Error("Missing resend resolver");
    };
    vi.mocked(client.post)
      .mockResolvedValueOnce(result)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          complete = resolve;
        })
      );
    await renderLogin();
    await requestEmail();
    const resend = button("Resend email");
    expect(resend.disabled).toBe(false);
    expect(container.textContent).not.toContain("Resend email in");

    await act(async () => {
      resend.click();
      resend.click();
    });
    expect(client.post).toHaveBeenCalledTimes(2);
    expect(button("Sending…").disabled).toBe(true);
    await act(async () => complete(result));
    expect(button("Resend email").disabled).toBe(false);

    vi.mocked(client.post).mockResolvedValue(result);
    await act(async () => button("Resend email").click());
    expect(client.post).toHaveBeenCalledTimes(3);
    expect(button("Resend email").disabled).toBe(false);
    expect(Date.now()).toBe(serverTime);
  }
);

it("preserves the installed PWA upgrade without forceOTP", async () => {
  browser.isPWA = true;
  vi.mocked(client.post).mockResolvedValue(response);
  await renderLogin();
  await requestEmail();
  expect(client.post).toHaveBeenCalledWith(
    "http://localhost/auth/email",
    expect.objectContaining({ preferOTP: true })
  );
  expect(container.querySelector('input[name="code"]')).not.toBeNull();
});

it("restores an invalid callback, focuses empty inputs and counts it once through reload", async () => {
  seedPending(1, true);
  await renderLogin("/?notice=invalid-code");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "invalid or has expired"
  );
  expect(readPendingEmailSignin()).toMatchObject({
    failures: 2,
    awaitingResult: false,
  });
  const inputs = container.querySelectorAll<HTMLInputElement>(
    'input:not([type="hidden"])'
  );
  expect(inputs).toHaveLength(6);
  expect(inputs[0]).toBe(document.activeElement);
  expect(Array.from(inputs).every((input) => input.value === "")).toBe(true);

  await act(async () => root.unmount());
  root = createRoot(container);
  await renderLogin("/?notice=invalid-code");
  expect(readPendingEmailSignin()?.failures).toBe(2);
});

it.each([-300_000, 300_000])(
  "restores future-server metadata and local boundaries with %i ms offset",
  async (offset) => {
    vi.setSystemTime(serverTime + offset);
    seedPending();
    vi.setSystemTime(serverTime + offset + 59_000);
    await renderLogin();
    expect(button("Resend email in 1s").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(button("Resend email").disabled).toBe(false);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "now resend"
    );

    vi.setSystemTime(serverTime + offset + 599_000);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(container.querySelector('input[name="code"]')).not.toBeNull();
    vi.setSystemTime(serverTime + offset + 600_000);
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange"))
    );
    expect(readPendingEmailSignin()).toBeUndefined();
    expect(
      container.querySelector<HTMLInputElement>('input[type="email"]')?.value
    ).toBe("alice@example.com");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "expired"
    );
  }
);

it("sanitizes paste, submits one native POST, and keeps hidden credentials enabled", async () => {
  seedPending();
  document.cookie = `${CSRF.cookieName}=csrf-example`;
  await renderLogin();
  const form = container.querySelector("form");
  if (!form) {
    throw new Error("Missing callback form");
  }
  const submissions: FormData[] = [];
  container.addEventListener("submit", (event) => {
    if (!event.defaultPrevented) {
      submissions.push(new FormData(form));
    }
    event.preventDefault();
  });
  await pasteCode("12 a3-456");
  expect(submissions).toHaveLength(1);
  expect(Object.fromEntries(submissions[0])).toMatchObject({
    email: "alice@example.com",
    code: "123456",
    client: Client.Web,
    follow: "true",
    [CSRF.fieldName]: "csrf-example",
  });
  expect(form.method).toBe("post");
  expect(form.getAttribute("action")).toBe("/auth/email.callback");
  expect(
    container.querySelectorAll('input:not([type="hidden"]):disabled')
  ).toHaveLength(6);
  expect(new FormData(form).get("code")).toBe("123456");
  expect(readPendingEmailSignin()?.awaitingResult).toBe(true);
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
  expect(submissions).toHaveLength(1);
  expect(sessionStorage.getItem("email-signin-pending")).not.toContain(
    "123456"
  );
});

it("rejects incomplete manual submission and retains Continue for manual retry", async () => {
  seedPending();
  await renderLogin();
  const form = container.querySelector("form");
  if (!form) {
    throw new Error("Missing callback form");
  }
  const event = new Event("submit", { bubbles: true, cancelable: true });
  await act(async () => form.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(button("Continue").disabled).toBe(true);
  expect(readPendingEmailSignin()?.awaitingResult).toBe(false);
});

it.each(["typing", "autofill"])(
  "submits exactly once when %s completes the sixth digit",
  async (entry) => {
    seedPending();
    await renderLogin();
    const form = container.querySelector("form");
    const inputs = container.querySelectorAll<HTMLInputElement>(
      'input:not([type="hidden"])'
    );
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    );
    if (!form || !descriptor?.set) {
      throw new Error("Missing code form");
    }
    const submissions: FormData[] = [];
    container.addEventListener("submit", (event) => {
      if (!event.defaultPrevented) {
        submissions.push(new FormData(form));
      }
      event.preventDefault();
    });

    const values =
      entry === "typing" ? ["1", "2", "3", "4", "5", "6"] : ["123456"];
    for (const [index, value] of values.entries()) {
      await act(async () => {
        descriptor.set?.call(inputs[index], value);
        inputs[index].dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            data: value,
            inputType: "insertText",
          })
        );
      });
    }
    expect(submissions).toHaveLength(1);
    expect(submissions[0].get("code")).toBe("123456");
    await act(async () =>
      inputs[5].dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
      )
    );
    expect(submissions).toHaveLength(1);
  }
);

it.each(["Continue", "Enter"])(
  "supports explicit %s submission when auto-submit did not navigate",
  async (trigger) => {
    seedPending();
    await renderLogin();
    const requestSubmit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    await pasteCode("123456");
    expect(button("Continue").disabled).toBe(false);
    requestSubmit.mockRestore();
    const submissions: string[] = [];
    container.addEventListener("submit", (event) => {
      if (!event.defaultPrevented) {
        const form = container.querySelector("form");
        if (form) {
          const code = new FormData(form).get("code");
          if (typeof code === "string") {
            submissions.push(code);
          }
        }
      }
      event.preventDefault();
    });
    if (trigger === "Continue") {
      await act(async () => button("Continue").click());
    } else {
      const input = container.querySelector('input:not([type="hidden"])');
      await act(async () =>
        input?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          })
        )
      );
    }
    expect(submissions).toEqual(["123456"]);
  }
);

it("uses the login-only maximum code dimensions", async () => {
  seedPending();
  await renderLogin();
  const input = container.querySelector('input:not([type="hidden"])');
  const group = container.querySelector('[role="group"]');
  if (!input || !group) {
    throw new Error("Missing code inputs");
  }
  expect(getComputedStyle(input).maxWidth).toBe("44px");
  expect(getComputedStyle(input).height).toBe("48px");
  expect(getComputedStyle(group).gap).toBe("4px");
});

it("preserves resend counts, restarts local timers and shows neutral help after the third normal resend", async () => {
  seedPending(2, false, 2);
  vi.setSystemTime(serverTime + 60_000);
  vi.mocked(client.post).mockResolvedValue({
    ...response,
    requestedAt: serverTime + 300_000,
  });
  await renderLogin();
  await act(async () => button("Resend email").click());
  expect(readPendingEmailSignin()).toMatchObject({
    failures: 2,
    resendCount: 3,
    receivedAtLocal: serverTime + 60_000,
    requestedAt: serverTime + 300_000,
  });
  expect(button("Resend email in 60s").disabled).toBe(true);
  expect(container.textContent).toContain(
    "Still haven’t received it? Check spam or try again later."
  );
  expect(client.post).toHaveBeenCalledWith(
    "/email",
    { email: "alice@example.com", client: Client.Web, preferOTP: true },
    { baseUrl: "/auth", retry: false }
  );
});

it("preserves the code preference when forceOTP is absent after callback recovery", async () => {
  seedPending(0, true);
  vi.setSystemTime(serverTime + 60_000);
  vi.mocked(client.post).mockImplementation(async (_url, data) => ({
    ...response,
    method:
      data && !(data instanceof FormData) && data.preferOTP === true
        ? EmailSigninMethod.Code
        : EmailSigninMethod.Link,
  }));
  await renderLogin("/?notice=invalid-code");
  await act(async () => button("Resend email").click());
  expect(client.post).toHaveBeenCalledWith(
    "/email",
    expect.objectContaining({ preferOTP: true }),
    { baseUrl: "/auth", retry: false }
  );
  expect(container.querySelector('input[name="code"]')).not.toBeNull();
  expect(readPendingEmailSignin()).toMatchObject({
    method: EmailSigninMethod.Code,
    failures: 1,
    resendCount: 1,
  });
});

it.each(["network", "429"])(
  "does not claim a resend or renew timers for a %s failure",
  async (message) => {
    seedPending(0, false, 2);
    vi.setSystemTime(serverTime + 60_000);
    vi.mocked(client.post).mockRejectedValue(new Error(message));
    await renderLogin();
    await act(async () => button("Resend email").click());
    expect(readPendingEmailSignin()).toMatchObject({
      resendCount: 2,
      receivedAtLocal: serverTime,
    });
    expect(container.textContent).not.toContain("Still haven’t received it?");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Unable to request another email"
    );
    expect(button("Resend email").disabled).toBe(false);
  }
);

it("clears the flow on change-email and prefills the email entry", async () => {
  seedPending(2, false, 3);
  await renderLogin();
  await act(async () => button("Use a different email").click());
  expect(readPendingEmailSignin()).toBeUndefined();
  expect(
    container.querySelector<HTMLInputElement>('input[type="email"]')?.value
  ).toBe("alice@example.com");
  expect(container.textContent).not.toContain("Still haven’t received it?");
});

it("clears a prior callback notice when changing email and preserves other query parameters", async () => {
  seedPending(0, true);
  vi.mocked(client.post).mockResolvedValue(response);
  const history = await renderLogin(
    "/?notice=invalid-code&forceOTP=true&ref=keep-me"
  );
  await act(async () => button("Use a different email").click());
  expect(new URLSearchParams(history.location.search).has("notice")).toBe(
    false
  );
  expect(new URLSearchParams(history.location.search).get("forceOTP")).toBe(
    "true"
  );
  expect(new URLSearchParams(history.location.search).get("ref")).toBe(
    "keep-me"
  );
  expect(container.textContent).not.toContain(
    "the code you entered is invalid"
  );
  await requestEmail("bob@example.com");
  expect(readPendingEmailSignin()).toMatchObject({
    email: "bob@example.com",
    failures: 0,
    resendCount: 0,
  });
  expect(container.querySelector('input[name="code"]')).not.toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("ignores an in-flight resend response after the pending screen expires", async () => {
  seedPending();
  vi.setSystemTime(serverTime + 599_000);
  let complete: (value: typeof response) => void = () => {
    throw new Error("Missing resend resolver");
  };
  vi.mocked(client.post).mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    })
  );
  await renderLogin();
  await act(async () => button("Resend email").click());
  expect(button("Sending…").disabled).toBe(true);
  await act(async () => vi.advanceTimersByTime(1000));
  expect(readPendingEmailSignin()).toBeUndefined();
  expect(container.querySelector('input[type="email"]')).not.toBeNull();
  await act(async () => complete(response));
  expect(readPendingEmailSignin()).toBeUndefined();
  expect(container.querySelector('input[type="email"]')).not.toBeNull();
  expect(container.querySelector('input[name="code"]')).toBeNull();
});

it("still follows a returned Link method when resending a restored Code flow", async () => {
  seedPending();
  vi.setSystemTime(serverTime + 60_000);
  vi.mocked(client.post).mockResolvedValue({
    ...response,
    method: EmailSigninMethod.Link,
  });
  await renderLogin();
  await act(async () => button("Resend email").click());
  expect(container.querySelector('input[name="code"]')).toBeNull();
  expect(container.textContent).toContain("A magic sign-in link");
  expect(readPendingEmailSignin()).toBeUndefined();
});

it("ignores an initial email response after the login page unmounts", async () => {
  let complete: (value: typeof response) => void = () => {
    throw new Error("Missing request resolver");
  };
  vi.mocked(client.post).mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    })
  );
  await renderLogin();
  await requestEmail();
  await act(async () => root.render(<div>Signed in</div>));
  expect(readPendingEmailSignin()).toBeUndefined();
  await act(async () => complete(response));
  expect(readPendingEmailSignin()).toBeUndefined();
});

it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
  "labels the initial request using provider method %s",
  async (method) => {
    auth.config.providers[0].emailSigninMethod = method;
    await renderLogin();
    await act(async () => button("Continue with Email").click());
    expect(
      button(
        method === EmailSigninMethod.Code ? "Send code" : "Send sign-in link"
      )
    ).toBeDefined();
  }
);

it("uses the public fallback when an older config omits method metadata", async () => {
  env.EMAIL_SIGNIN_DEFAULT_METHOD = EmailSigninMethod.Code;
  await renderLogin();
  await act(async () => button("Continue with Email").click());
  expect(button("Send code")).toBeDefined();
});

it.each(["/?forceOTP=true", "/"])(
  "labels code requests for forceOTP/PWA upgrades at %s",
  async (path) => {
    auth.config.providers[0].emailSigninMethod = EmailSigninMethod.Link;
    browser.isPWA = path === "/";
    await renderLogin(path);
    await act(async () => button("Continue with Email").click());
    expect(button("Send code")).toBeDefined();
  }
);

it("keeps the server response authoritative when provider metadata is stale", async () => {
  auth.config.providers[0].emailSigninMethod = EmailSigninMethod.Link;
  vi.mocked(client.post).mockResolvedValue(response);
  await renderLogin();
  await requestEmail();
  expect(container.querySelector('[role="group"]')).not.toBeNull();
  expect(vi.mocked(client.post)).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ preferOTP: false })
  );
});

it("uses the Code source default without metadata, then follows a returned Link method", async () => {
  vi.mocked(client.post).mockResolvedValue({
    ...response,
    method: EmailSigninMethod.Link,
  });
  await renderLogin();
  await act(async () => button("Continue with Email").click());
  expect(button("Send code")).toBeDefined();
  await requestEmail();
  expect(container.querySelector('input[name="code"]')).toBeNull();
  expect(container.textContent).toContain("A magic sign-in link");
  expect(readPendingEmailSignin()).toBeUndefined();
});
