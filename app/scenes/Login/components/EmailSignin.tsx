import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import styled from "styled-components";
import { CSRF } from "@shared/constants";
import { s } from "@shared/styles";
import { EmailSigninMethod } from "@shared/types";
import ButtonLarge from "~/components/ButtonLarge";
import { OneTimePasswordInput } from "~/components/OneTimePasswordInput";
import Text from "~/components/Text";
import { client } from "~/utils/ApiClient";
import { getCSRFToken } from "~/utils/csrf";
import type {
  EmailSigninResponse,
  PendingEmailSignin,
} from "~/utils/emailSignin";
import {
  consumeEmailSigninFailure,
  emailSigninTiming,
  receiveEmailSignin,
  savePendingEmailSignin,
} from "~/utils/emailSignin";
import { EmailInboxButtons } from "./EmailInboxButtons";
import { Notices } from "./Notices";

interface Props {
  pending: PendingEmailSignin;
  notice: string | null;
  preferOTP: boolean;
  onUpdate: (pending: PendingEmailSignin) => void;
  onReset: (email: string, expired?: boolean) => void;
}

/**
 * Renders the method selected by the server and a recoverable email code form.
 *
 * @param props the pending request, callback notice, and flow handlers.
 * @returns the code or magic-link waiting controls.
 */
export function EmailSignin({
  pending,
  notice,
  preferOTP,
  onUpdate,
  onReset,
}: Props) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [now, setNow] = useState(Date.now);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [invalid, setInvalid] = useState(notice === "invalid-code");
  const [resendError, setResendError] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  const resendInFlight = useRef(false);
  const handledNotice = useRef(false);
  const active = useRef(false);
  const timing = emailSigninTiming(pending, now);
  const isCode = pending.method === EmailSigninMethod.Code;

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const focusCode = useCallback(() => {
    formRef.current
      ?.querySelector<HTMLInputElement>('input:not([type="hidden"])')
      ?.focus();
  }, []);

  useEffect(() => {
    if (notice === "invalid-code" && !handledNotice.current) {
      handledNotice.current = true;
      onUpdate(consumeEmailSigninFailure(pending));
      setCode("");
      focusCode();
    }
  }, [focusCode, notice, onUpdate, pending]);

  useEffect(() => {
    const update = () => {
      const currentTime = Date.now();
      setNow(currentTime);
      if (emailSigninTiming(pending, currentTime).expired) {
        onReset(pending.email, true);
      }
    };
    update();
    const interval = window.setInterval(update, 1000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [onReset, pending]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (
      submitted.current ||
      resendInFlight.current ||
      !/^\d{6}$/.test(code) ||
      emailSigninTiming(pending).expired
    ) {
      event.preventDefault();
      return;
    }
    submitted.current = true;
    savePendingEmailSignin({ ...pending, awaitingResult: true });
    setSubmitting(true);

    // Allow the native POST to follow signIn's cookie and desktop redirects.
  };

  const handleResend = async () => {
    if (
      submitted.current ||
      resendInFlight.current ||
      emailSigninTiming(pending).resendSeconds > 0
    ) {
      return;
    }
    resendInFlight.current = true;
    setResending(true);
    setResendError(false);
    setCode("");
    try {
      const response = await client.post<
        EmailSigninResponse | { redirect: string }
      >(
        "/email",
        {
          email: pending.email,
          client: pending.client,
          preferOTP: preferOTP || isCode,
        },
        { baseUrl: "/auth", retry: false }
      );
      if (!active.current) {
        return;
      }
      if ("redirect" in response) {
        window.location.href = response.redirect;
        return;
      }
      onUpdate(
        receiveEmailSignin(pending.email, pending.client, response, pending)
      );
      setNow(Date.now());
      setInvalid(false);
      focusCode();
    } catch (_error) {
      if (active.current) {
        setResendError(true);
      }
    } finally {
      resendInFlight.current = false;
      if (active.current) {
        setResending(false);
      }
    }
  };

  return (
    <>
      <Note>
        {isCode ? (
          <Trans
            defaults="Enter the sign-in code sent to <em>{{ email }}</em> if an account exists."
            values={{ email: pending.email }}
            components={{ em: <em /> }}
          />
        ) : (
          <Trans
            defaults="A magic sign-in link has been sent to the email <em>{{ emailLinkSentTo }}</em> if an account exists."
            values={{ emailLinkSentTo: pending.email }}
            components={{ em: <em /> }}
          />
        )}
      </Note>
      {invalid && (
        <Alert role="alert" id="email-code-error">
          {t("Sorry, the code you entered is invalid or has expired.")}
        </Alert>
      )}
      {notice && notice !== "invalid-code" && (
        <div role="alert">
          <Notices />
        </div>
      )}
      {isCode ? (
        <Form
          ref={formRef}
          method="POST"
          action="/auth/email.callback"
          onSubmit={handleSubmit}
          aria-busy={submitting}
        >
          <input type="hidden" name="email" value={pending.email} />
          <input type="hidden" name="client" value={pending.client} />
          <input type="hidden" name="follow" value="true" />
          <input type="hidden" name={CSRF.fieldName} value={getCSRFToken()} />
          <CodeInput
            name="code"
            value={code}
            onValueChange={setCode}
            autoFocus
            autoSubmit
            disabled={submitting || resending}
            aria-label={t("Sign-in code")}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? "email-code-error" : undefined}
          />
          <ButtonLarge
            type="submit"
            disabled={code.length !== 6 || submitting || resending}
            fullwidth
          >
            {submitting ? t("Signing in…") : t("Continue")}
          </ButtonLarge>
        </Form>
      ) : (
        <EmailInboxButtons email={pending.email} />
      )}
      <ButtonLarge
        type="button"
        onClick={handleResend}
        disabled={timing.resendSeconds > 0 || submitting || resending}
        neutral={pending.failures < 2}
        fullwidth
      >
        {resending
          ? t("Sending…")
          : timing.resendSeconds > 0
            ? t("Resend email in {{ seconds }}s", {
                seconds: timing.resendSeconds,
              })
            : t("Resend email")}
      </ButtonLarge>
      <Availability role="status">
        {timing.resendSeconds === 0 ? t("You can now resend the email.") : ""}
      </Availability>
      {resendError && (
        <Alert role="alert">
          {t("Unable to request another email. Please try again later.")}
        </Alert>
      )}
      {pending.resendCount >= 3 && (
        <Note>
          {t("Still haven’t received it? Check spam or try again later.")}
        </Note>
      )}
      <ButtonLarge
        type="button"
        onClick={() => onReset(pending.email)}
        disabled={submitting || resending}
        fullwidth
        neutral
      >
        {t("Use a different email")}
      </ButtonLarge>
    </>
  );
}

const Form = styled.form`
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 20px;
  margin: 1em 0;
`;

const CodeInput = styled(OneTimePasswordInput)`
  width: 100%;
  gap: 4px;
  justify-content: center;

  input:not([type="hidden"]) {
    flex: 1 1 44px;
    min-width: 0;
    max-width: 44px;
    height: 48px;
  }
`;

const Note = styled(Text)`
  color: ${s("textTertiary")};
  text-align: center;
  font-size: 14px;
  margin-top: 8px;

  em {
    font-style: normal;
    font-weight: 500;
  }
`;

const Alert = styled(Note)`
  color: ${s("danger")};
`;

const Availability = styled.span`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
`;
