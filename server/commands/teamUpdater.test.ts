import type { CustomTheme } from "@shared/types";
import { randomString } from "@shared/random";
import env from "@server/env";
import {
  EmailSigninMethod,
  CommentingAccess,
  TeamPreference,
} from "@shared/types";
import { buildTeam, buildUser } from "@server/test/factories";
import { setCloudHosted, withAPIContext } from "@server/test/support";
import teamUpdater from "./teamUpdater";

describe("teamUpdater", () => {
  describe("preferences", () => {
    it("should update preference when value changes", async () => {
      const team = await buildTeam();
      const user = await buildUser({ teamId: team.id });

      const newValue = CommentingAccess.None;

      const updatedTeam = await withAPIContext(user, (ctx) =>
        teamUpdater(ctx, {
          params: {
            preferences: {
              [TeamPreference.Commenting]: newValue,
            },
          },
          user,
          team,
        })
      );

      expect(updatedTeam.getPreference(TeamPreference.Commenting)).toEqual(
        newValue
      );
    });

    it("should not update preference when value is the same (isEqual check)", async () => {
      const team = await buildTeam();
      const user = await buildUser({ teamId: team.id });

      // Set a known preference value
      team.setPreference(TeamPreference.ViewersCanExport, true);
      await team.save();

      // Try to set the same value again
      const updatedTeam = await withAPIContext(user, (ctx) =>
        teamUpdater(ctx, {
          params: {
            preferences: {
              [TeamPreference.ViewersCanExport]: true,
            },
          },
          user,
          team,
        })
      );

      // Verify the value is still correct
      expect(
        updatedTeam.getPreference(TeamPreference.ViewersCanExport)
      ).toEqual(true);
    });

    it("should handle complex preference values with deep equality", async () => {
      const team = await buildTeam();
      const user = await buildUser({ teamId: team.id });

      // Set initial theme
      team.setPreference(TeamPreference.CustomTheme, {
        accent: "#FF0000",
        accentText: "#00FF00",
      });
      await team.save();

      // Pass an object with the same values (but different reference)
      const updatedTeam = await withAPIContext(user, (ctx) =>
        teamUpdater(ctx, {
          params: {
            preferences: {
              [TeamPreference.CustomTheme]: {
                accent: "#FF0000",
                accentText: "#00FF00",
              },
            },
          },
          user,
          team,
        })
      );

      // The theme should still be set correctly with isEqual comparison
      const theme = updatedTeam.getPreference(
        TeamPreference.CustomTheme
      ) as Partial<CustomTheme>;
      expect(theme?.accent).toEqual("#FF0000");
      expect(theme?.accentText).toEqual("#00FF00");
    });

    it("should update only preferences that have different values", async () => {
      const team = await buildTeam();
      const user = await buildUser({ teamId: team.id });

      // Set initial values
      team.setPreference(TeamPreference.Commenting, CommentingAccess.Members);
      team.setPreference(TeamPreference.ViewersCanExport, true);
      await team.save();

      const updatedTeam = await withAPIContext(user, (ctx) =>
        teamUpdater(ctx, {
          params: {
            preferences: {
              // Same - should skip due to isEqual
              [TeamPreference.Commenting]: CommentingAccess.Members,
              [TeamPreference.ViewersCanExport]: false, // Different - should update
            },
          },
          user,
          team,
        })
      );

      expect(updatedTeam.getPreference(TeamPreference.Commenting)).toEqual(
        CommentingAccess.Members
      );
      expect(
        updatedTeam.getPreference(TeamPreference.ViewersCanExport)
      ).toEqual(false);
    });
  });

  describe("basic attributes", () => {
    it("should update team name", async () => {
      const team = await buildTeam();
      const user = await buildUser({ teamId: team.id });

      const updatedTeam = await withAPIContext(user, (ctx) =>
        teamUpdater(ctx, {
          params: { name: "Updated Team Name" },
          user,
          team,
        })
      );

      expect(updatedTeam.name).toEqual("Updated Team Name");
    });
  });

  describe("subdomain", () => {
    beforeEach(setCloudHosted);

    it("should update subdomain when available", async () => {
      const subdomain = `available-${randomString({ length: 10, charset: "alphabetic", capitalization: "lowercase" })}`;
      const team = await buildTeam();
      const user = await buildUser({ teamId: team.id });

      const updatedTeam = await withAPIContext(user, (ctx) =>
        teamUpdater(ctx, {
          params: { subdomain },
          user,
          team,
        })
      );

      expect(updatedTeam.subdomain).toEqual(subdomain);
    });

    it("should throw a validation error when subdomain is taken", async () => {
      const subdomain = `taken-${randomString({ length: 10, charset: "alphabetic", capitalization: "lowercase" })}`;
      await buildTeam({ subdomain });
      const team = await buildTeam();
      const user = await buildUser({ teamId: team.id });

      await expect(
        withAPIContext(user, (ctx) =>
          teamUpdater(ctx, {
            params: { subdomain },
            user,
            team,
          })
        )
      ).rejects.toThrow("Subdomain is already in use");
    });
  });
});

describe("explicit email sign-in preference persistence", () => {
  const originalFallback = env.EMAIL_SIGNIN_DEFAULT_METHOD;
  afterEach(() => {
    env.EMAIL_SIGNIN_DEFAULT_METHOD = originalFallback;
  });

  it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
    "persists explicit %s even when it equals the inherited fallback",
    async (method) => {
      env.EMAIL_SIGNIN_DEFAULT_METHOD = method;
      const team = await buildTeam({
        preferences: { [TeamPreference.PublicBranding]: true },
      });
      const user = await buildUser({ teamId: team.id });
      await withAPIContext(user, (ctx) =>
        teamUpdater(ctx, {
          params: {
            preferences: { [TeamPreference.EmailSigninMethod]: method },
          },
          user,
          team,
        })
      );
      await team.reload();
      expect(team.preferences).toMatchObject({
        [TeamPreference.EmailSigninMethod]: method,
        [TeamPreference.PublicBranding]: true,
      });
      env.EMAIL_SIGNIN_DEFAULT_METHOD =
        method === EmailSigninMethod.Code
          ? EmailSigninMethod.Link
          : EmailSigninMethod.Code;
      expect(team.emailSigninMethod).toBe(method);
    }
  );

  it.each([EmailSigninMethod.Code, EmailSigninMethod.Link])(
    "removes explicit %s on reset and follows later installation defaults",
    async (method) => {
      const team = await buildTeam({
        preferences: {
          [TeamPreference.EmailSigninMethod]: method,
          [TeamPreference.PublicBranding]: true,
        },
      });
      const user = await buildUser({ teamId: team.id });
      await withAPIContext(user, (ctx) =>
        teamUpdater(ctx, {
          params: {
            preferences: {
              [TeamPreference.EmailSigninMethod]: null,
              [TeamPreference.ViewersCanExport]: false,
            },
          },
          user,
          team,
        })
      );
      await team.reload();
      expect(team.preferences).toMatchObject({
        [TeamPreference.PublicBranding]: true,
        [TeamPreference.ViewersCanExport]: false,
      });
      expect(team.preferences).not.toHaveProperty(
        TeamPreference.EmailSigninMethod
      );
      for (const fallback of Object.values(EmailSigninMethod)) {
        env.EMAIL_SIGNIN_DEFAULT_METHOD = fallback;
        expect(team.emailSigninMethod).toBe(fallback);
      }
    }
  );

  it("preserves the explicit method when its field is omitted", async () => {
    const team = await buildTeam({
      preferences: {
        [TeamPreference.EmailSigninMethod]: EmailSigninMethod.Link,
      },
    });
    const user = await buildUser({ teamId: team.id });
    await withAPIContext(user, (ctx) =>
      teamUpdater(ctx, {
        params: { preferences: { [TeamPreference.PublicBranding]: true } },
        user,
        team,
      })
    );
    await team.reload();
    expect(team.preferences).toMatchObject({
      [TeamPreference.EmailSigninMethod]: EmailSigninMethod.Link,
      [TeamPreference.PublicBranding]: true,
    });
  });

  it("keeps an inherited method absent when reset repeatedly", async () => {
    const team = await buildTeam({
      preferences: { [TeamPreference.PublicBranding]: true },
    });
    const originalPreferences = { ...team.preferences };
    const user = await buildUser({ teamId: team.id });
    await withAPIContext(user, (ctx) =>
      teamUpdater(ctx, {
        params: { preferences: { [TeamPreference.EmailSigninMethod]: null } },
        user,
        team,
      })
    );
    await team.reload();
    expect(team.preferences).toEqual(originalPreferences);
    expect(team.preferences).not.toHaveProperty(
      TeamPreference.EmailSigninMethod
    );
  });
});
