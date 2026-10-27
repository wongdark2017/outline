import env from "@server/env";
import type { Team } from "@server/models";
import { resolveEmailSigninMethod } from "@shared/utils/emailSigninMethod";
import { signin } from "@shared/utils/routeHelpers";
import type { Plugin, Hook } from "@server/utils/PluginManager";

/**
 * Presents public provider configuration and the effective email method.
 *
 * @param config the configured authentication provider.
 * @param team the workspace whose explicit preference takes precedence.
 * @returns public provider metadata without account-specific information.
 */
export default function presentProviderConfig(
  config: Plugin<Hook.AuthProvider>,
  team?: Team
) {
  return {
    id: config.value.id,
    name: config.name,
    authUrl: signin(config.value.id),
    ...(config.value.id === "email"
      ? {
          emailSigninMethod: resolveEmailSigninMethod(
            team?.preferences,
            env.EMAIL_SIGNIN_DEFAULT_METHOD
          ),
        }
      : {}),
  };
}
