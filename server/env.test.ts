import { validate } from "class-validator";
import { EmailSigninMethod } from "@shared/types";
import env from "./env";

const originalFallback = env.EMAIL_SIGNIN_DEFAULT_METHOD;
const originalSigninLimits = env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED;
afterEach(() => {
  env.EMAIL_SIGNIN_DEFAULT_METHOD = originalFallback;
  env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED = originalSigninLimits;
});

it("starts with the verified Code fallback and exposes it publicly", () => {
  expect(originalFallback).toBe(EmailSigninMethod.Code);
  expect(env.public.EMAIL_SIGNIN_DEFAULT_METHOD).toBe(EmailSigninMethod.Code);
});

it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
  "accepts the %s environment value",
  async (method) => {
    env.EMAIL_SIGNIN_DEFAULT_METHOD = method;
    const errors = await validate(env);
    expect(
      errors.filter((error) => error.property === "EMAIL_SIGNIN_DEFAULT_METHOD")
    ).toEqual([]);
  }
);

it.each(["invalid", "CODE", "", "code,link"])(
  "rejects an invalid environment value %j",
  async (value) => {
    env.EMAIL_SIGNIN_DEFAULT_METHOD = value;
    const errors = await validate(env);
    expect(
      errors.find((error) => error.property === "EMAIL_SIGNIN_DEFAULT_METHOD")
        ?.constraints
    ).toHaveProperty("isIn");
  }
);

describe("email sign-in send limits", () => {
  it("enables send limits by default and exposes the boolean publicly", () => {
    expect(originalSigninLimits).toBe(true);
    expect(env.public.EMAIL_SIGNIN_RATE_LIMITER_ENABLED).toBe(true);
  });

  it.each([true, false])("accepts the boolean %s", async (enabled) => {
    env.EMAIL_SIGNIN_RATE_LIMITER_ENABLED = enabled;
    const errors = await validate(env);
    expect(
      errors.filter(
        (error) => error.property === "EMAIL_SIGNIN_RATE_LIMITER_ENABLED"
      )
    ).toEqual([]);
  });

  it.each(["true", "false", "invalid", 0, 1, null])(
    "rejects a non-boolean value %j",
    async (value) => {
      Reflect.set(env, "EMAIL_SIGNIN_RATE_LIMITER_ENABLED", value);
      const errors = await validate(env);
      expect(
        errors.find(
          (error) => error.property === "EMAIL_SIGNIN_RATE_LIMITER_ENABLED"
        )?.constraints
      ).toHaveProperty("isBoolean");
    }
  );
});
