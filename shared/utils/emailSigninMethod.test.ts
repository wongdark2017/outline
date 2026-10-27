import { EmailSigninMethodDefault, TeamPreferenceDefaults } from "../constants";
import { EmailSigninMethod, TeamPreference } from "../types";
import { resolveEmailSigninMethod } from "./emailSigninMethod";

describe("resolveEmailSigninMethod", () => {
  it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
    "inherits %s without persisting the fallback",
    (runtimeDefault) => {
      const preferences = {};
      expect(resolveEmailSigninMethod(preferences, runtimeDefault)).toBe(
        runtimeDefault
      );
      expect(preferences).toEqual({});
      expect(resolveEmailSigninMethod(null, runtimeDefault)).toBe(
        runtimeDefault
      );
    }
  );

  it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
    "keeps explicit %s through either environment setting",
    (method) => {
      const preferences = { [TeamPreference.EmailSigninMethod]: method };
      for (const fallback of Object.values(EmailSigninMethod)) {
        expect(resolveEmailSigninMethod(preferences, fallback)).toBe(method);
      }
    }
  );

  it("uses the staged Link source default only when runtime metadata is absent", () => {
    expect(EmailSigninMethodDefault).toBe(EmailSigninMethod.Link);
    expect(TeamPreferenceDefaults[TeamPreference.EmailSigninMethod]).toBe(
      EmailSigninMethod.Link
    );
    expect(resolveEmailSigninMethod()).toBe(EmailSigninMethod.Link);
  });
});
