import { EmailIcon } from "outline-icons";
import * as React from "react";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import { Client, EmailSigninMethod } from "@shared/types";
import { resolveEmailSigninMethod } from "@shared/utils/emailSigninMethod";
import env from "~/env";
import ButtonLarge from "~/components/ButtonLarge";
import InputLarge from "~/components/InputLarge";
import PluginIcon from "~/components/PluginIcon";
import { client } from "~/utils/ApiClient";
import Desktop from "~/utils/Desktop";
import { getRedirectUrl } from "~/utils/urls";
import type {
  EmailSigninResponse,
  PendingEmailSignin,
} from "~/utils/emailSignin";
import { receiveEmailSignin } from "~/utils/emailSignin";
import { PasskeyAuthenticationProvider } from "./PasskeyAuthenticationProvider";

type Props = React.ComponentProps<typeof ButtonLarge> & {
  id: string;
  name: string;
  authUrl: string;
  isCreate: boolean;
  onEmailSuccess: (pending: PendingEmailSignin) => void;
  preferOTP: boolean;
  emailSigninMethod?: EmailSigninMethod;
  initialEmail?: string;
};

type AuthState = "initial" | "email" | "code";

function AuthenticationProvider(props: Props) {
  const { t } = useTranslation();
  const [authState, setAuthState] = React.useState<AuthState>(() =>
    props.initialEmail ? "email" : "initial"
  );
  const [isSubmitting, setSubmitting] = React.useState(false);
  const [email, setEmail] = React.useState(props.initialEmail ?? "");
  const {
    isCreate,
    id,
    name,
    authUrl,
    onEmailSuccess,
    preferOTP,
    emailSigninMethod,
    initialEmail: _initialEmail,
    ...rest
  } = props;
  const usesCode =
    preferOTP ||
    (emailSigninMethod ??
      resolveEmailSigninMethod(undefined, env.EMAIL_SIGNIN_DEFAULT_METHOD)) ===
      EmailSigninMethod.Code;
  const clientType = Desktop.isElectron() ? Client.Desktop : Client.Web;
  const active = React.useRef(false);

  React.useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const handleChangeEmail = (event: React.ChangeEvent<HTMLInputElement>) => {
    setEmail(event.target.value);
  };

  const handleSubmitEmail = async (
    event: React.SyntheticEvent<HTMLFormElement>
  ) => {
    event.preventDefault();

    if (authState === "email" && email) {
      setSubmitting(true);

      try {
        const response = await client.post<
          EmailSigninResponse | { redirect: string }
        >(event.currentTarget.action, {
          email,
          client: clientType,
          preferOTP,
        });

        if (!active.current) {
          return;
        }
        if ("redirect" in response) {
          window.location.href = response.redirect;
        } else {
          setSubmitting(false);
          onEmailSuccess(receiveEmailSignin(email, clientType, response));
        }
      } catch (_err) {
        if (active.current) {
          setSubmitting(false);
        }
      }
    } else {
      setAuthState("email");
    }
  };

  const href = getRedirectUrl(authUrl);

  if (id === "passkeys") {
    return <PasskeyAuthenticationProvider {...rest} />;
  }

  if (id === "email") {
    if (isCreate) {
      return null;
    }

    return (
      <Wrapper>
        <Form method="POST" action="/auth/email" onSubmit={handleSubmitEmail}>
          {authState === "email" ? (
            <>
              <InputLarge
                type="email"
                name="email"
                placeholder="me@domain.com"
                value={email}
                onChange={handleChangeEmail}
                disabled={isSubmitting}
                autoFocus
                required
                short
              />
              <ButtonLarge type="submit" disabled={isSubmitting} {...rest}>
                {usesCode ? t("Send code") : t("Send sign-in link")} →
              </ButtonLarge>
            </>
          ) : (
            <ButtonLarge type="submit" icon={<EmailIcon />} fullwidth {...rest}>
              {t("Continue with Email")}
            </ButtonLarge>
          )}
        </Form>
      </Wrapper>
    );
  }

  return (
    <ButtonLarge
      onClick={() => (window.location.href = href)}
      icon={<PluginIcon id={id} />}
      fullwidth
      {...rest}
    >
      {t("Continue with {{ authProviderName }}", {
        authProviderName: name,
      })}
    </ButtonLarge>
  );
}

const Wrapper = styled.div`
  width: 100%;
`;

const Form = styled.form`
  width: 100%;
  display: flex;
  justify-content: space-between;
`;

export default AuthenticationProvider;
