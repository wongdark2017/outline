import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "styled-components";
import { light } from "@shared/styles/theme";
import { Client, EmailSigninMethod } from "@shared/types";
import Desktop from "~/utils/Desktop";
import {
  readPendingEmailSignin,
  receiveEmailSignin,
} from "~/utils/emailSignin";
import DesktopRedirect from "./DesktopRedirect";

vi.mock("~/components/PageTitle", () => ({ default: () => null }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([true, false])(
  "clears pending metadata only with a desktop transfer token: %s",
  async (hasToken) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    sessionStorage.clear();
    receiveEmailSignin("alice@example.com", Client.Desktop, {
      success: true,
      method: EmailSigninMethod.Code,
      requestedAt: Date.now(),
    });
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () =>
      root.render(
        <ThemeProvider theme={light}>
          <MemoryRouter
            initialEntries={[
              hasToken
                ? "/desktop-redirect?token=transfer-token"
                : "/desktop-redirect",
            ]}
          >
            <DesktopRedirect />
          </MemoryRouter>
        </ThemeProvider>
      )
    );

    if (hasToken) {
      expect(readPendingEmailSignin()).toBeUndefined();
      expect(open).toHaveBeenCalledWith(
        `${Desktop.protocol}://localhost/auth/redirect?token=transfer-token`,
        "_self"
      );
    } else {
      expect(readPendingEmailSignin()?.email).toBe("alice@example.com");
      expect(open).not.toHaveBeenCalled();
    }

    await act(async () => root.unmount());
    container.remove();
  }
);
