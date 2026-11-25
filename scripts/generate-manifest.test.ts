import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { generateManifest, parseManifestConfig } from "./generate-manifest.js";

function getScopes(m: ReturnType<typeof generateManifest>): readonly string[] {
  return (m.oauth_config?.scopes?.bot ?? []) as readonly string[];
}

function getEvents(m: ReturnType<typeof generateManifest>): readonly string[] {
  return (m.settings?.event_subscriptions?.bot_events ?? []) as readonly string[];
}

function getAgentPrompts(
  m: ReturnType<typeof generateManifest>,
): Array<{ title: string; message: string }> {
  const features = m.features as {
    agent_view?: { suggested_prompts?: Array<{ title: string; message: string }> };
  };
  return features.agent_view?.suggested_prompts ?? [];
}

describe("generateManifest — dmType branching", () => {
  it("emits assistant scope/events/feature when dmType is assistant", () => {
    const manifest = generateManifest({
      directMessages: { enabled: true, dmType: "assistant" },
    });
    const scopes = getScopes(manifest);
    const events = getEvents(manifest);

    assert.ok(scopes.includes("im:history"));
    assert.ok(scopes.includes("im:read"));
    assert.ok(scopes.includes("mpim:history"));
    assert.ok(scopes.includes("mpim:read"));
    assert.ok(scopes.includes("assistant:write"));

    assert.ok(events.includes("message.im"));
    assert.ok(events.includes("assistant_thread_started"));
    assert.ok(events.includes("assistant_thread_context_changed"));

    assert.ok(manifest.features && "assistant_view" in manifest.features);
  });

  it("defaults to assistant mode when dmType is absent", () => {
    const manifest = generateManifest({ directMessages: { enabled: true } });
    const scopes = getScopes(manifest);
    const events = getEvents(manifest);

    assert.ok(scopes.includes("assistant:write"));
    assert.ok(events.includes("assistant_thread_started"));
    assert.ok(events.includes("assistant_thread_context_changed"));
    assert.ok(manifest.features && "assistant_view" in manifest.features);
  });

  it("omits assistant scope/events/feature when dmType is classic", () => {
    const manifest = generateManifest({
      directMessages: { enabled: true, dmType: "classic" },
    });
    const scopes = getScopes(manifest);
    const events = getEvents(manifest);

    assert.equal(scopes.includes("assistant:write"), false);
    assert.equal(events.includes("assistant_thread_started"), false);
    assert.equal(events.includes("assistant_thread_context_changed"), false);
    assert.equal(manifest.features && "assistant_view" in manifest.features, false);

    // Core DM scopes/events still present
    assert.ok(scopes.includes("im:history"));
    assert.ok(scopes.includes("im:read"));
    assert.ok(scopes.includes("mpim:history"));
    assert.ok(scopes.includes("mpim:read"));
    assert.ok(events.includes("message.im"));
  });

  it("omits all DM scopes/events when DMs are disabled regardless of dmType", () => {
    const manifestClassicDisabled = generateManifest({
      directMessages: { enabled: false, dmType: "classic" },
    });
    const manifestAssistantDisabled = generateManifest({
      directMessages: { enabled: false, dmType: "assistant" },
    });

    for (const manifest of [manifestClassicDisabled, manifestAssistantDisabled]) {
      const scopes = getScopes(manifest);
      const events = getEvents(manifest);

      assert.equal(scopes.includes("im:history"), false);
      assert.equal(scopes.includes("im:read"), false);
      assert.equal(scopes.includes("assistant:write"), false);
      assert.equal(events.includes("message.im"), false);
      assert.equal(events.includes("assistant_thread_started"), false);
      assert.equal(manifest.features && "assistant_view" in manifest.features, false);
    }
  });

  it("always includes im:write regardless of DM enablement or dmType", () => {
    const manifests = [
      generateManifest({}),
      generateManifest({ directMessages: { enabled: false } }),
      generateManifest({ directMessages: { enabled: true, dmType: "classic" } }),
      generateManifest({ directMessages: { enabled: true, dmType: "assistant" } }),
    ];
    for (const m of manifests) {
      assert.ok(getScopes(m).includes("im:write"));
    }
  });
});

describe("generateManifest — agent dmType", () => {
  it("emits agent_view (not assistant_view) with assistant:write and no thread events", () => {
    const manifest = generateManifest({
      directMessages: { enabled: true, dmType: "agent" },
    });
    const scopes = getScopes(manifest);
    const events = getEvents(manifest);

    assert.ok(manifest.features && "agent_view" in manifest.features);
    assert.equal(manifest.features && "assistant_view" in manifest.features, false);

    assert.ok(scopes.includes("assistant:write"));
    assert.ok(scopes.includes("im:history"));

    assert.ok(events.includes("message.im"));
    assert.ok(events.includes("app_home_opened"));
    assert.equal(events.includes("assistant_thread_started"), false);
    assert.equal(events.includes("assistant_thread_context_changed"), false);
  });

  it("populates agent_view.suggested_prompts with well-formed static prompts", () => {
    const manifest = generateManifest({
      directMessages: { enabled: true, dmType: "agent" },
    });
    const prompts = getAgentPrompts(manifest);

    assert.ok(prompts.length > 0);
    for (const p of prompts) {
      assert.ok(typeof p.title === "string" && p.title.length > 0);
      assert.ok(typeof p.message === "string" && p.message.length > 0);
    }
  });

  it("leaves assistant and classic emission unchanged (no agent_view)", () => {
    for (const dmType of ["assistant", "classic"] as const) {
      const manifest = generateManifest({ directMessages: { enabled: true, dmType } });
      assert.equal(manifest.features && "agent_view" in manifest.features, false);
    }
  });
});

describe("generateManifest — allowPublicSearch", () => {
  it("adds search:read.public when allowPublicSearch is true", () => {
    const manifest = generateManifest({ allowPublicSearch: true });
    assert.ok(getScopes(manifest).includes("search:read.public"));
  });

  it("omits search:read.public when allowPublicSearch is false or absent", () => {
    for (const config of [{ allowPublicSearch: false }, {}]) {
      const manifest = generateManifest(config);
      assert.equal(getScopes(manifest).includes("search:read.public"), false);
    }
  });

  it("does not change bot_events when toggled (no event subscription added)", () => {
    const enabled = generateManifest({ allowPublicSearch: true });
    const disabled = generateManifest({ allowPublicSearch: false });
    assert.deepEqual(getEvents(enabled), getEvents(disabled));
  });
});

describe("generateManifest — investigations", () => {
  it("does not add channels:join scope when investigations is enabled", () => {
    const manifest = generateManifest({ investigations: { enabled: true } });
    assert.equal(getScopes(manifest).includes("channels:join"), false);
  });

  it("adds message.channels and message.groups events when investigations is enabled", () => {
    const manifest = generateManifest({ investigations: { enabled: true } });
    const events = getEvents(manifest);
    assert.ok(events.includes("message.channels"));
    assert.ok(events.includes("message.groups"));
  });

  it("does not duplicate message.channels/message.groups when both investigations and autoRespond are enabled", () => {
    const manifest = generateManifest({
      investigations: { enabled: true },
      autoRespond: { enabled: true },
    });
    const events = getEvents(manifest);
    const channelsCount = events.filter((e) => e === "message.channels").length;
    const groupsCount = events.filter((e) => e === "message.groups").length;
    assert.equal(channelsCount, 1, "message.channels should appear exactly once");
    assert.equal(groupsCount, 1, "message.groups should appear exactly once");
  });

  it("omits channels:join and investigation events when investigations is false or absent", () => {
    for (const config of [{ investigations: { enabled: false } }, {}]) {
      const manifest = generateManifest(config);
      assert.equal(getScopes(manifest).includes("channels:join"), false);
    }
  });

  it("generates identical manifest when investigations is disabled vs absent", () => {
    const disabled = generateManifest({ investigations: { enabled: false } });
    const absent = generateManifest({});
    assert.deepEqual(getScopes(disabled), getScopes(absent));
    assert.deepEqual(getEvents(disabled), getEvents(absent));
  });
});

describe("generateManifest — code channels", () => {
  it("declares the code_channels feature and code_channels:manage when enabled", () => {
    const manifest = generateManifest({ codeChannels: { enabled: true } });
    const codeChannels = Object.entries(manifest.features ?? {}).find(
      ([key]) => key === "code_channels",
    )?.[1];
    assert.deepEqual(codeChannels, { enabled: true });
    assert.ok(getScopes(manifest).includes("code_channels:manage"));
    assert.ok(getScopes(manifest).includes("canvases:write"));
    assert.ok(getEvents(manifest).includes("message.session"));
    assert.ok(getEvents(manifest).includes("code_channel_action"));
  });

  it("omits the feature, scope and events when disabled or absent", () => {
    for (const config of [{}, { codeChannels: { enabled: false } }]) {
      const manifest = generateManifest(config);
      assert.equal(manifest.features && "code_channels" in manifest.features, false);
      assert.equal(getScopes(manifest).includes("code_channels:manage"), false);
      assert.equal(getScopes(manifest).includes("canvases:write"), false);
      assert.equal(getEvents(manifest).includes("message.session"), false);
      assert.equal(getEvents(manifest).includes("code_channel_action"), false);
    }
  });
});

describe("generateManifest — config validation", () => {
  it("rejects a wrong-typed codeChannels.enabled, naming the key", () => {
    assert.throws(
      () => generateManifest({ codeChannels: { enabled: "yes" } }),
      /codeChannels\.enabled/,
    );
  });

  it("rejects a wrong-typed investigations.enabled, naming the key", () => {
    assert.throws(
      () => generateManifest({ investigations: { enabled: "true" } }),
      /investigations\.enabled/,
    );
  });

  it("rejects an unsupported canvases.mode, naming the key", () => {
    assert.throws(() => generateManifest({ canvases: { mode: "edit" } }), /canvases\.mode/);
  });

  it("rejects an unsupported lists.mode, naming the key", () => {
    assert.throws(() => generateManifest({ lists: { mode: "edit" } }), /lists\.mode/);
  });

  it("names every invalid value in one error", () => {
    assert.throws(
      () =>
        generateManifest({
          directMessages: { enabled: true, dmType: "threads" },
          investigations: { enabled: "true" },
        }),
      (error: Error) => {
        assert.match(error.message, /directMessages\.dmType/);
        assert.match(error.message, /investigations\.enabled/);
        return true;
      },
    );
  });

  it("lists the supported values when dmType is invalid", () => {
    assert.throws(
      () => generateManifest({ directMessages: { enabled: true, dmType: "threads" } }),
      /must be one of: assistant, classic, agent/,
    );
  });

  it("generates from a config with no repositories key", () => {
    const manifest = generateManifest({ mentions: { enabled: true } });
    assert.ok(getScopes(manifest).includes("app_mentions:read"));
  });

  it("ignores an invalid value under a key the manifest does not read", () => {
    const manifest = generateManifest({ repositories: "nope", mentions: { enabled: true } });
    assert.deepEqual(manifest, generateManifest({ mentions: { enabled: true } }));
  });

  it("generates the default manifest from an empty config", () => {
    const manifest = generateManifest({});

    assert.deepEqual(manifest.display_information, {
      name: "Clack",
      description: "Ask questions about your codebase using reactions",
      background_color: "#4A154B",
    });
    assert.deepEqual(getScopes(manifest), [
      "channels:history",
      "channels:read",
      "chat:write",
      "emoji:read",
      "files:read",
      "files:write",
      "groups:history",
      "groups:read",
      "im:write",
      "reactions:read",
      "reactions:write",
      "users:read",
    ]);
    assert.deepEqual(getEvents(manifest), [
      "agent_session_stopped",
      "app_home_opened",
      "reaction_added",
    ]);
    assert.equal(manifest.features?.app_home?.messages_tab_enabled, false);
    assert.equal(manifest.features && "assistant_view" in manifest.features, false);
  });

  it("parseManifestConfig keeps the keys the summary reads", () => {
    const parsed = parseManifestConfig({
      slack: { fetchAndStoreUsername: true },
      allowScheduledMessages: true,
    });
    assert.equal(parsed.slack?.fetchAndStoreUsername, true);
    assert.equal(parsed.allowScheduledMessages, true);
  });
});
