import { validate } from "class-validator";
import { EmailSigninMethod } from "@shared/types";
import env from "./env";

const originalFallback = env.EMAIL_SIGNIN_DEFAULT_METHOD;
afterEach(() => {
  env.EMAIL_SIGNIN_DEFAULT_METHOD = originalFallback;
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
