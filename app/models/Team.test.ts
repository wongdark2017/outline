import { EmailSigninMethod, TeamPreference } from "@shared/types";
import env from "~/env";
import stores from "~/stores";
import Team from "./Team";

const originalFallback = env.EMAIL_SIGNIN_DEFAULT_METHOD;
afterEach(() => {
  env.EMAIL_SIGNIN_DEFAULT_METHOD = originalFallback;
});

it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
  "uses the public %s fallback without changing raw preferences",
  (fallback) => {
    env.EMAIL_SIGNIN_DEFAULT_METHOD = fallback;
    const team = new Team({ id: "method-team", preferences: {} }, stores.auth);
    expect(team.emailSigninMethod).toBe(fallback);
    expect(team.preferences).toEqual({});
  }
);

it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
  "preserves explicit %s during environment rollback",
  (method) => {
    env.EMAIL_SIGNIN_DEFAULT_METHOD =
      method === EmailSigninMethod.Code
        ? EmailSigninMethod.Link
        : EmailSigninMethod.Code;
    const team = new Team(
      {
        id: "explicit-team",
        preferences: { [TeamPreference.EmailSigninMethod]: method },
      },
      stores.auth
    );
    expect(team.emailSigninMethod).toBe(method);
  }
);

it("falls back to Code without public metadata from an older server", () => {
  delete env.EMAIL_SIGNIN_DEFAULT_METHOD;
  const team = new Team({ id: "old-server", preferences: null }, stores.auth);
  expect(team.emailSigninMethod).toBe(EmailSigninMethod.Code);
});
