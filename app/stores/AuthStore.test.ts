import "~/stores";
import Storage from "@shared/utils/Storage";
import { Client, EmailSigninMethod } from "@shared/types";
import { client } from "~/utils/ApiClient";
import {
  readPendingEmailSignin,
  receiveEmailSignin,
} from "~/utils/emailSignin";
import RootStore from "./RootStore";

const authResponse = {
  data: {
    user: { id: "signin-user", name: "Alice", timezone: "UTC" },
    team: { id: "signin-team", name: "Workspace", url: "http://localhost" },
    groups: [],
    groupUsers: [],
  },
  policies: [],
};

beforeEach(() => {
  sessionStorage.clear();
  Storage.remove("AUTH_STORE");
  vi.mocked(client.post).mockResolvedValue(authResponse);
});

afterEach(() => {
  Storage.remove("AUTH_STORE");
  vi.restoreAllMocks();
});

/** Creates a pending flow without mounting Login. */
function seedPending() {
  receiveEmailSignin("alice@example.com", Client.Web, {
    success: true,
    method: EmailSigninMethod.Code,
    requestedAt: Date.now(),
  });
}

it("keeps pending metadata while cached authentication awaits server confirmation", async () => {
  Storage.set("AUTH_STORE", authResponse.data);
  seedPending();
  let confirm: (response: typeof authResponse) => void = () => {
    throw new Error("Missing authentication resolver");
  };
  vi.mocked(client.post).mockReturnValue(
    new Promise((resolve) => {
      confirm = resolve;
    })
  );

  const stores = new RootStore();
  expect(stores.auth.authenticated).toBe(true);
  expect(stores.auth.isFetching).toBe(true);
  expect(readPendingEmailSignin()?.email).toBe("alice@example.com");

  confirm(authResponse);
  await Promise.resolve();
  expect(readPendingEmailSignin()).toBeUndefined();
});

it("clears pending metadata on successful auth.info when Login never mounts", async () => {
  seedPending();
  const stores = new RootStore();
  await Promise.resolve();
  expect(stores.auth.authenticated).toBe(true);
  expect(readPendingEmailSignin()).toBeUndefined();
});

it("retains recovery metadata when authentication cannot be confirmed", async () => {
  const stores = new RootStore();
  await Promise.resolve();
  seedPending();
  vi.mocked(client.post).mockRejectedValue(new Error("Network unavailable"));
  await expect(stores.auth.fetchAuth()).rejects.toThrow("Network unavailable");
  expect(readPendingEmailSignin()?.email).toBe("alice@example.com");
});
