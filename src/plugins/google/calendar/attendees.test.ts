import { WebClient } from "@slack/web-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { resolveAttendees } from "./attendees.js";

function createClient() {
  return vi.mockObject(new WebClient());
}

type UsersInfoResponse = Awaited<ReturnType<ReturnType<typeof createClient>["users"]["info"]>>;

function userWithEmail(id: string, email: string | undefined): UsersInfoResponse {
  return { ok: true, user: { id, profile: { email } } };
}

describe("resolveAttendees", () => {
  let client: ReturnType<typeof createClient>;
  let sdk: Pick<ClackSdk, "getSlackClient">;

  beforeEach(() => {
    client = createClient();
    sdk = { getSlackClient: () => client };
  });

  it("passes emails through, trimmed and lowercased", async () => {
    const result = await resolveAttendees(sdk, ["  Alice@Example.COM ", "bob@example.com"]);

    expect(result).toEqual({ ok: true, emails: ["alice@example.com", "bob@example.com"] });
    expect(client.users.info).not.toHaveBeenCalled();
  });

  it("resolves a mention, a labelled mention and a bare id through users.info", async () => {
    client.users.info.mockImplementation(async ({ user }) =>
      userWithEmail(user, `${user.toLowerCase()}@example.com`),
    );

    const result = await resolveAttendees(sdk, ["<@U111>", "<@U222|carol>", "W333"]);

    expect(result).toEqual({
      ok: true,
      emails: ["u111@example.com", "u222@example.com", "w333@example.com"],
    });
    expect(client.users.info).toHaveBeenCalledWith({ user: "U111" });
    expect(client.users.info).toHaveBeenCalledWith({ user: "U222" });
    expect(client.users.info).toHaveBeenCalledWith({ user: "W333" });
  });

  it("dedupes emails that resolve to the same address", async () => {
    client.users.info.mockResolvedValue(userWithEmail("U111", "Dave@Example.com"));

    const result = await resolveAttendees(sdk, ["dave@example.com", "<@U111>", "U111"]);

    expect(result).toEqual({ ok: true, emails: ["dave@example.com"] });
  });

  it("leaves a Slack user without an email unresolved", async () => {
    client.users.info.mockResolvedValue(userWithEmail("U111", undefined));

    const result = await resolveAttendees(sdk, ["<@U111>"]);

    expect(result).toEqual({ ok: false, unresolved: ["<@U111>"] });
  });

  it("leaves a Slack user unresolved when users.info throws", async () => {
    client.users.info.mockRejectedValue(new Error("user_not_found"));

    const result = await resolveAttendees(sdk, ["U111"]);

    expect(result).toEqual({ ok: false, unresolved: ["U111"] });
  });

  it("leaves Slack users unresolved when there is no Slack client", async () => {
    const noClient: Pick<ClackSdk, "getSlackClient"> = { getSlackClient: () => null };

    const result = await resolveAttendees(noClient, ["U111"]);

    expect(result).toEqual({ ok: false, unresolved: ["U111"] });
  });

  it("leaves text that is neither an email nor a Slack user unresolved", async () => {
    const result = await resolveAttendees(sdk, ["the whole team", "alice@", "u123"]);

    expect(result).toEqual({ ok: false, unresolved: ["the whole team", "alice@", "u123"] });
    expect(client.users.info).not.toHaveBeenCalled();
  });

  it("reports unresolved inputs in input order", async () => {
    client.users.info.mockImplementation(async ({ user }) =>
      userWithEmail(user, user === "U222" ? "u222@example.com" : undefined),
    );

    const result = await resolveAttendees(sdk, [
      "U111",
      "a@example.com",
      "nobody",
      "U222",
      "<@U333>",
    ]);

    expect(result).toEqual({ ok: false, unresolved: ["U111", "nobody", "<@U333>"] });
  });
});
