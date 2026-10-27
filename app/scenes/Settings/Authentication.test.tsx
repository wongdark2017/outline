import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactNode, ButtonHTMLAttributes } from "react";
import type { Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import { toast } from "sonner";
import { light } from "@shared/styles/theme";
import { EmailSigninMethod, TeamPreference } from "@shared/types";
import env from "~/env";
import Authentication from "./Authentication";

const { team, policy, authenticationProviders } = vi.hoisted(() => ({
  team: {
    guestSignin: true,
    passkeysEnabled: false,
    emailSigninMethod: "code",
    preferences: { publicBranding: true },
    save: vi.fn(),
  },
  policy: { update: true },
  authenticationProviders: { orderedData: [], fetchPage: vi.fn() },
}));

vi.mock("~/hooks/useMediaQuery", () => ({ default: () => false }));
vi.mock("~/hooks/useStores", () => ({
  default: () => ({ authenticationProviders, dialogs: {} }),
}));
vi.mock("~/hooks/useCurrentTeam", () => ({ default: () => team }));
vi.mock("~/hooks/usePolicy", () => ({ default: () => policy }));
vi.mock("~/hooks/useConsumeQueryParam", () => ({ default: () => undefined }));
vi.mock("~/hooks/useRequest", () => ({
  default: () => ({ data: [], loading: false, request: vi.fn() }),
}));
vi.mock("~/hooks/useLastVisitedPath", () => ({ setPostLoginPath: vi.fn() }));
vi.mock("~/components/ActionButton", () => ({
  default: (props: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props} />
  ),
}));
vi.mock("~/components/Scene", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./components/DomainManagement", () => ({ default: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let root: Root;
let container: HTMLDivElement;
const originalEmailEnabled = env.EMAIL_ENABLED;
const originalScrollIntoView = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView"
);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  env.EMAIL_ENABLED = true;
  team.guestSignin = true;
  team.emailSigninMethod = EmailSigninMethod.Code;
  policy.update = true;
  team.save.mockReset().mockResolvedValue(undefined);
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  env.EMAIL_ENABLED = originalEmailEnabled;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalScrollIntoView) {
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      originalScrollIntoView
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

/** Renders the authentication settings using the real selector and setting rows. */
async function renderSettings() {
  await act(async () =>
    root.render(
      <ThemeProvider theme={light}>
        <Authentication />
      </ThemeProvider>
    )
  );
}

/** Finds the actual method selector. */
function methodSelect(): HTMLButtonElement {
  const select = container.querySelector<HTMLButtonElement>(
    `#${TeamPreference.EmailSigninMethod}`
  );
  if (!select) {
    throw new Error("Missing method selector");
  }
  return select;
}

it("shows the inherited method below Email without saving it on load", async () => {
  await renderSettings();
  expect(methodSelect().textContent).toContain("Verification code");
  expect(team.save).not.toHaveBeenCalled();
  const email = container.querySelector("#guestSignin");
  if (!email) {
    throw new Error("Missing Email setting");
  }
  expect(
    email.compareDocumentPosition(methodSelect()) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
});

it.each(["smtp", "email", "permission"])(
  "disables the selector when %s is unavailable",
  async (condition) => {
    env.EMAIL_ENABLED = condition !== "smtp";
    team.guestSignin = condition !== "email";
    policy.update = condition !== "permission";
    await renderSettings();
    expect(methodSelect().disabled).toBe(true);
    expect(team.save).not.toHaveBeenCalled();
  }
);

/** Chooses a method through the real keyboard-opened Radix menu. */
async function chooseMethod(method: EmailSigninMethod) {
  await act(async () => {
    methodSelect().dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
  });
  const label =
    method === EmailSigninMethod.Code ? "Verification code" : "Magic link";
  const option = Array.from(
    document.querySelectorAll<HTMLElement>('[role="option"]')
  ).find((item) => item.textContent === label);
  if (!option) {
    throw new Error("Missing alternative method option");
  }
  await act(async () => {
    option.focus();
    option.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
  });
}

it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
  "saves %s and preserves unrelated preferences with the existing toast",
  async (method) => {
    team.emailSigninMethod =
      method === EmailSigninMethod.Code
        ? EmailSigninMethod.Link
        : EmailSigninMethod.Code;
    await renderSettings();
    await chooseMethod(method);
    expect(team.save).toHaveBeenCalledWith({
      preferences: {
        publicBranding: true,
        [TeamPreference.EmailSigninMethod]: method,
      },
    });
    expect(toast.success).toHaveBeenCalledWith("Settings saved");
  }
);

it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
  "persists an explicit %s choice equal to the inherited method",
  async (method) => {
    team.emailSigninMethod = method;
    await renderSettings();
    expect(team.save).not.toHaveBeenCalled();
    await chooseMethod(method);
    expect(team.save).toHaveBeenCalledWith({
      preferences: {
        publicBranding: true,
        [TeamPreference.EmailSigninMethod]: method,
      },
    });
    expect(toast.success).toHaveBeenCalledWith("Settings saved");
  }
);

it("uses the existing failure toast when saving fails", async () => {
  team.save.mockRejectedValueOnce(new Error("Could not save settings"));
  await renderSettings();
  await chooseMethod(EmailSigninMethod.Link);
  expect(toast.error).toHaveBeenCalledWith("Could not save settings");
  expect(toast.success).not.toHaveBeenCalled();
});
