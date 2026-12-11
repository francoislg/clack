import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestClackSdk, NoopFileWatcher } from "../../plugins-sdk/testHelpers.js";
import { GOOGLE_DOC_URL_PATTERN, GOOGLE_DRIVE_FILE_URL_PATTERN } from "./docs/readDriveFile.js";
import { googlePlugin } from "./index.js";
import {
  buildCalendarEditFeature,
  buildCalendarFeature,
  buildGmailFeature,
  buildGoogleProvider,
} from "./provider.js";

function configText(config: unknown): string {
  return JSON.stringify(config);
}

const ENABLED = { enabled: true, workspaceDomain: "example.com", features: { docs: true } };

function setup(raw: string) {
  const { sdk, harvest } = createTestClackSdk("google", "/tmp/google-plugin-test");
  const spies = {
    readFileOrSeed: vi.spyOn(sdk, "readFileOrSeed").mockResolvedValue(raw),
    readFile: vi.spyOn(sdk, "readFile"),
    dmOwner: vi.spyOn(sdk, "dmOwner").mockResolvedValue({ ok: true }),
    requestSoftRestart: vi.spyOn(sdk, "requestSoftRestart").mockReturnValue(undefined),
    watchFile: vi.spyOn(sdk, "watchFile").mockReturnValue(new NoopFileWatcher()),
    warn: vi.spyOn(sdk.logger, "warn").mockReturnValue(undefined),
    error: vi.spyOn(sdk, "error").mockReturnValue(undefined),
    registerConnectionProvider: vi
      .spyOn(sdk, "registerConnectionProvider")
      .mockReturnValue({ ok: true }),
    registerConnectionFeature: vi
      .spyOn(sdk, "registerConnectionFeature")
      .mockReturnValue({ ok: true }),
    registerRefKind: vi.spyOn(sdk, "registerRefKind").mockReturnValue({ ok: true }),
  };
  return { sdk, harvest, spies };
}

type Setup = ReturnType<typeof setup>;

function expectNothingRegistered({ harvest, spies }: Setup): void {
  expect(spies.registerConnectionProvider).not.toHaveBeenCalled();
  expect(spies.registerConnectionFeature).not.toHaveBeenCalled();
  expect(spies.registerRefKind).not.toHaveBeenCalled();
  expect(harvest().tools).toEqual([]);
}

function watchCallback(spies: Setup["spies"]): () => void {
  return spies.watchFile.mock.calls[0][1];
}

async function flush(): Promise<void> {
  await setImmediate();
}

describe("google plugin load", () => {
  let ctx: Setup;

  describe("disabled config", () => {
    beforeEach(() => {
      ctx = setup(configText({ enabled: false }));
    });

    it("registers nothing but still watches config.json", async () => {
      await googlePlugin(ctx.sdk);

      expectNothingRegistered(ctx);
      expect(ctx.spies.watchFile).toHaveBeenCalledWith("config.json", expect.any(Function));
    });
  });

  describe("enabled with an empty domain", () => {
    beforeEach(() => {
      ctx = setup(configText({ enabled: true, workspaceDomain: "" }));
    });

    it("records the error without a DM and registers nothing", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.spies.error).toHaveBeenCalledWith(
        "The google plugin is enabled but `workspaceDomain` is empty in data/plugins/google/config.json, so it stays off.",
      );
      expect(ctx.spies.dmOwner).not.toHaveBeenCalled();
      expectNothingRegistered(ctx);
    });
  });

  describe("enabled with docs on", () => {
    beforeEach(() => {
      ctx = setup(configText(ENABLED));
    });

    it("registers the provider, feature, tools and ref kind", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.spies.registerConnectionProvider).toHaveBeenCalledWith(
        buildGoogleProvider("example.com"),
      );
      expect(ctx.spies.registerConnectionFeature).toHaveBeenCalledWith(
        expect.objectContaining({ label: "Google Drive (read)" }),
      );
      const result = ctx.harvest();
      expect(result.tools.map((tool) => tool.name)).toEqual(["search_drive", "read_drive_file"]);
      for (const tool of result.tools) {
        expect(tool.requiresConnection).toEqual(
          expect.objectContaining({ provider: "google", feature: "google:docs" }),
        );
      }
      expect(result.tools.map((tool) => tool.serverKey)).toEqual([undefined, undefined]);
      expect(result.mcpServers).toEqual([]);
      expect(result.toolMappings.get("search_drive")).toBe(
        "Searching Google Drive for {query|files}",
      );
      expect(ctx.spies.registerRefKind).toHaveBeenCalledWith({
        key: "google_doc",
        pattern: GOOGLE_DOC_URL_PATTERN,
        reader: "read_drive_file",
        mustOpen: true,
      });
      expect(ctx.spies.registerRefKind).toHaveBeenCalledWith({
        key: "google_drive_file",
        pattern: GOOGLE_DRIVE_FILE_URL_PATTERN,
        reader: "read_drive_file",
        mustOpen: true,
      });
      expect(ctx.spies.registerRefKind).toHaveBeenCalledTimes(2);
    });

    it("lets read_drive_file share in the thread by file id, and search_drive not", async () => {
      await googlePlugin(ctx.sdk);

      const tools = ctx.harvest().tools;
      const readDriveFile = tools.find((tool) => tool.name === "read_drive_file");
      const searchDrive = tools.find((tool) => tool.name === "search_drive");
      const shareInThread = readDriveFile?.requiresConnection?.shareInThread;
      expect(shareInThread?.resourceArg).toBe("file");
      expect(
        shareInThread?.resourceId("https://docs.google.com/document/d/abcDEF123_-xyz/edit"),
      ).toBe("abcDEF123_-xyz");
      expect(
        shareInThread?.resourceId("https://drive.google.com/file/d/fileABC123_-xyz/view"),
      ).toBe("fileABC123_-xyz");
      expect(searchDrive?.requiresConnection?.shareInThread).toBeUndefined();
    });
  });

  describe("refused registrations", () => {
    beforeEach(() => {
      ctx = setup(configText(ENABLED));
    });

    it("records the error and registers nothing further when the provider is refused", async () => {
      ctx.spies.registerConnectionProvider.mockReturnValue({ ok: false, error: "bad provider" });

      await googlePlugin(ctx.sdk);

      expect(ctx.spies.error).toHaveBeenCalledWith(
        "The google plugin could not register its Google connection provider: bad provider",
      );
      expect(ctx.spies.registerConnectionFeature).not.toHaveBeenCalled();
      expect(ctx.spies.registerRefKind).not.toHaveBeenCalled();
      expect(ctx.harvest().tools).toEqual([]);
    });

    it("records the error and registers no tools when the feature is refused", async () => {
      ctx.spies.registerConnectionFeature.mockReturnValue({ ok: false, error: "bad feature" });

      await googlePlugin(ctx.sdk);

      expect(ctx.spies.error).toHaveBeenCalledWith(
        "The google plugin could not register its Google Drive connection feature: bad feature",
      );
      expect(ctx.spies.registerRefKind).not.toHaveBeenCalled();
      expect(ctx.harvest().tools).toEqual([]);
    });

    it("records the error and registers no tools when the calendar read feature is refused", async () => {
      ctx = setup(configText({ ...ENABLED, features: { docs: false, calendar: true } }));
      ctx.spies.registerConnectionFeature.mockReturnValue({ ok: false, error: "bad feature" });

      await googlePlugin(ctx.sdk);

      expect(ctx.spies.error).toHaveBeenCalledWith(
        "The google plugin could not register its Google Calendar read connection feature: bad feature",
      );
      expect(ctx.harvest().tools).toEqual([]);
    });

    it("records the error and registers no tools when the calendar edit feature is refused", async () => {
      ctx = setup(configText({ ...ENABLED, features: { docs: false, calendarEdit: true } }));
      ctx.spies.registerConnectionFeature.mockReturnValue({ ok: false, error: "bad feature" });

      await googlePlugin(ctx.sdk);

      expect(ctx.spies.error).toHaveBeenCalledWith(
        "The google plugin could not register its Google Calendar edit connection feature: bad feature",
      );
      expect(ctx.harvest().tools).toEqual([]);
    });

    it("records the error and registers no tools when the gmail feature is refused", async () => {
      ctx = setup(configText({ ...ENABLED, features: { docs: false, gmail: true } }));
      ctx.spies.registerConnectionFeature.mockReturnValue({ ok: false, error: "bad feature" });

      await googlePlugin(ctx.sdk);

      expect(ctx.spies.error).toHaveBeenCalledWith(
        "The google plugin could not register its Gmail read connection feature: bad feature",
      );
      expect(ctx.harvest().tools).toEqual([]);
    });

    it("creates no calendar or gmail group when their features are refused", async () => {
      ctx = setup(
        configText({
          ...ENABLED,
          features: { docs: false, calendar: true, calendarEdit: true, gmail: true },
        }),
      );
      ctx.spies.registerConnectionFeature.mockReturnValue({ ok: false, error: "bad feature" });

      await googlePlugin(ctx.sdk);

      expect(ctx.harvest().mcpServers).toEqual([]);
    });

    it("keeps the calendar group when one of its two features registers", async () => {
      ctx = setup(
        configText({ ...ENABLED, features: { docs: false, calendar: true, calendarEdit: true } }),
      );
      ctx.spies.registerConnectionFeature
        .mockReturnValueOnce({ ok: true })
        .mockReturnValueOnce({ ok: false, error: "bad feature" });

      await googlePlugin(ctx.sdk);

      expect(ctx.harvest().mcpServers).toEqual([
        expect.objectContaining({ fullName: "google:calendar", kind: "onDemand" }),
      ]);
    });

    it("records the error and keeps the tools when the ref kind is refused", async () => {
      ctx.spies.registerRefKind.mockReturnValue({ ok: false, error: "bad kind" });

      await googlePlugin(ctx.sdk);

      expect(ctx.spies.error).toHaveBeenCalledWith(
        "The google plugin could not register its Google Drive link reference: bad kind",
      );
      expect(ctx.harvest().tools.map((tool) => tool.name)).toEqual([
        "search_drive",
        "read_drive_file",
      ]);
    });
  });

  describe("enabled with docs off", () => {
    beforeEach(() => {
      ctx = setup(configText({ ...ENABLED, features: { docs: false } }));
    });

    it("registers only the provider", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.spies.registerConnectionProvider).toHaveBeenCalledTimes(1);
      expect(ctx.spies.registerConnectionFeature).not.toHaveBeenCalled();
      expect(ctx.spies.registerRefKind).not.toHaveBeenCalled();
      expect(ctx.harvest().tools).toEqual([]);
    });
  });

  describe("enabled with calendar on and docs off", () => {
    beforeEach(() => {
      ctx = setup(
        configText({ ...ENABLED, features: { docs: false, calendar: true, calendarEdit: false } }),
      );
    });

    it("registers the calendar read feature and its tools without sharing or a ref kind", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.spies.registerConnectionFeature).toHaveBeenCalledTimes(1);
      expect(ctx.spies.registerConnectionFeature).toHaveBeenCalledWith(
        buildCalendarFeature("Google Calendar (read)"),
      );
      const tools = ctx.harvest().tools;
      expect(tools.map((tool) => tool.name)).toEqual([
        "list_calendars",
        "search_calendar",
        "get_event",
        "find_free_time",
      ]);
      for (const tool of tools) {
        expect(tool.requiresConnection).toEqual(
          expect.objectContaining({ provider: "google", feature: "google:calendar" }),
        );
        expect(tool.requiresConnection?.shareInThread).toBeUndefined();
        expect(tool.serverKey).toBe("calendar");
      }
      expect(ctx.harvest().mcpServers.map((server) => server.fullName)).toEqual([
        "google:calendar",
      ]);
      expect(ctx.spies.registerRefKind).not.toHaveBeenCalled();
    });

    it("maps search_calendar to its label", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.harvest().toolMappings.get("search_calendar")).toBe("Searching Google Calendar");
    });
  });

  describe("enabled with only calendar edit on", () => {
    beforeEach(() => {
      ctx = setup(
        configText({ ...ENABLED, features: { docs: false, calendar: false, calendarEdit: true } }),
      );
    });

    it("registers the calendar edit feature, its tools and its confirmed-action executors", async () => {
      const registerAction = vi.spyOn(ctx.sdk.connections, "registerAction").mockReturnValue();
      await googlePlugin(ctx.sdk);

      expect(registerAction.mock.calls.map(([key]) => key)).toEqual([
        "calendar.create",
        "calendar.update",
        "calendar.respond",
        "calendar.delete",
      ]);

      expect(ctx.spies.registerConnectionFeature).toHaveBeenCalledTimes(1);
      expect(ctx.spies.registerConnectionFeature).toHaveBeenCalledWith(
        buildCalendarEditFeature("Google Calendar (edit)"),
      );
      const tools = ctx.harvest().tools;
      expect(tools.map((tool) => tool.name)).toEqual([
        "create_event",
        "update_event",
        "respond_to_event",
        "delete_event",
      ]);
      for (const tool of tools) {
        expect(tool.requiresConnection).toEqual(
          expect.objectContaining({ provider: "google", feature: "google:calendar-edit" }),
        );
        expect(tool.requiresConnection?.shareInThread).toBeUndefined();
        expect(tool.serverKey).toBe("calendar");
      }
      expect(ctx.harvest().mcpServers.map((server) => server.fullName)).toEqual([
        "google:calendar",
      ]);
    });

    it("maps create_event to its label", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.harvest().toolMappings.get("create_event")).toBe("Creating a calendar event");
    });

    it("maps respond_to_event to its label", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.harvest().toolMappings.get("respond_to_event")).toBe(
        "Responding to a calendar invite",
      );
    });
  });

  describe("enabled with only gmail on", () => {
    beforeEach(() => {
      ctx = setup(
        configText({
          ...ENABLED,
          features: { docs: false, calendar: false, calendarEdit: false, gmail: true },
        }),
      );
    });

    it("registers the gmail feature and its tools without sharing or a ref kind", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.spies.registerConnectionFeature).toHaveBeenCalledTimes(1);
      expect(ctx.spies.registerConnectionFeature).toHaveBeenCalledWith(
        buildGmailFeature("Gmail (read)"),
      );
      const tools = ctx.harvest().tools;
      expect(tools.map((tool) => tool.name)).toEqual([
        "list_gmail_labels",
        "search_gmail",
        "get_email",
        "get_email_thread",
      ]);
      for (const tool of tools) {
        expect(tool.requiresConnection).toEqual(
          expect.objectContaining({ provider: "google", feature: "google:gmail" }),
        );
        expect(tool.requiresConnection?.shareInThread).toBeUndefined();
        expect(tool.serverKey).toBe("gmail");
      }
      expect(ctx.harvest().mcpServers.map((server) => server.fullName)).toEqual(["google:gmail"]);
      expect(ctx.spies.registerRefKind).not.toHaveBeenCalled();
    });

    it("maps search_gmail to its label", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.harvest().toolMappings.get("search_gmail")).toBe("Searching Gmail");
    });
  });

  describe("enabled with every feature on", () => {
    beforeEach(() => {
      ctx = setup(
        configText({
          ...ENABLED,
          features: { docs: true, calendar: true, calendarEdit: true, gmail: true },
        }),
      );
    });

    it("registers every tool, docs first", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.spies.registerConnectionFeature).toHaveBeenCalledTimes(4);
      expect(ctx.harvest().tools.map((tool) => tool.name)).toEqual([
        "search_drive",
        "read_drive_file",
        "list_calendars",
        "search_calendar",
        "get_event",
        "find_free_time",
        "create_event",
        "update_event",
        "respond_to_event",
        "delete_event",
        "list_gmail_labels",
        "search_gmail",
        "get_email",
        "get_email_thread",
      ]);
    });

    it("keeps docs tools inline and puts calendar and gmail tools on their groups", async () => {
      await googlePlugin(ctx.sdk);

      const result = ctx.harvest();
      expect(result.tools.map((tool) => [tool.name, tool.serverKey])).toEqual([
        ["search_drive", undefined],
        ["read_drive_file", undefined],
        ["list_calendars", "calendar"],
        ["search_calendar", "calendar"],
        ["get_event", "calendar"],
        ["find_free_time", "calendar"],
        ["create_event", "calendar"],
        ["update_event", "calendar"],
        ["respond_to_event", "calendar"],
        ["delete_event", "calendar"],
        ["list_gmail_labels", "gmail"],
        ["search_gmail", "gmail"],
        ["get_email", "gmail"],
        ["get_email_thread", "gmail"],
      ]);
      expect(result.mcpServers).toEqual([
        expect.objectContaining({ fullName: "google:calendar", kind: "onDemand" }),
        expect.objectContaining({ fullName: "google:gmail", kind: "onDemand" }),
      ]);
    });
  });

  describe("enabled with every feature off", () => {
    beforeEach(() => {
      ctx = setup(
        configText({
          ...ENABLED,
          features: { docs: false, calendar: false, calendarEdit: false, gmail: false },
        }),
      );
    });

    it("registers only the provider", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.spies.registerConnectionProvider).toHaveBeenCalledTimes(1);
      expect(ctx.spies.registerConnectionFeature).not.toHaveBeenCalled();
      expect(ctx.spies.registerRefKind).not.toHaveBeenCalled();
      expect(ctx.harvest().tools).toEqual([]);
      expect(ctx.harvest().mcpServers).toEqual([]);
    });
  });

  describe("invalid config at load", () => {
    beforeEach(() => {
      ctx = setup("{ not json");
    });

    it("records the localized error without a DM and registers nothing", async () => {
      await googlePlugin(ctx.sdk);

      expect(ctx.spies.error).toHaveBeenCalledTimes(1);
      const [message] = ctx.spies.error.mock.calls[0];
      expect(message).toContain(
        "The google plugin could not load data/plugins/google/config.json and stays off: ",
      );
      expect(message).toContain("JSON");
      expect(ctx.spies.dmOwner).not.toHaveBeenCalled();
      expectNothingRegistered(ctx);
    });
  });
});

describe("google plugin config watch", () => {
  let ctx: Setup;

  async function fireWatch(nextRaw: string): Promise<void> {
    ctx.spies.readFile.mockResolvedValue(nextRaw);
    watchCallback(ctx.spies)();
    await setImmediate();
    expect(ctx.spies.readFile).toHaveBeenCalledWith("config.json");
    await flush();
  }

  describe("after a valid load", () => {
    beforeEach(async () => {
      ctx = setup(configText(ENABLED));
      await googlePlugin(ctx.sdk);
    });

    it("requests a soft restart when the file changes", async () => {
      await fireWatch(configText({ ...ENABLED, workspaceDomain: "other.com" }));

      expect(ctx.spies.requestSoftRestart).toHaveBeenCalledTimes(1);
    });

    it("does nothing when the file is unchanged", async () => {
      await fireWatch(configText(ENABLED));

      expect(ctx.spies.requestSoftRestart).not.toHaveBeenCalled();
    });

    it("DMs the owner and keeps running when the file is invalid", async () => {
      await fireWatch("{ not json");

      expect(ctx.spies.requestSoftRestart).not.toHaveBeenCalled();
      expect(ctx.spies.dmOwner).toHaveBeenCalledWith(expect.stringContaining("invalid"));
      expect(ctx.spies.warn).not.toHaveBeenCalledWith(expect.stringContaining("could not DM"));
    });

    it("logs a warning when the owner DM fails", async () => {
      ctx.spies.dmOwner.mockResolvedValue({ ok: false, error: "Slack client is not connected" });

      await fireWatch("{ not json");

      expect(ctx.spies.warn).toHaveBeenCalledWith(expect.stringContaining("could not DM"));
    });

    it("records the localized error when the reload throws", async () => {
      ctx.spies.readFile.mockRejectedValue(new Error("disk gone"));

      watchCallback(ctx.spies)();
      await setImmediate();
      expect(ctx.spies.error).toHaveBeenCalledWith(
        "The google plugin could not reload data/plugins/google/config.json: disk gone",
      );
    });

    it("warns and keeps the loaded config when the file reads as null", async () => {
      ctx.spies.readFile.mockResolvedValue(null);

      watchCallback(ctx.spies)();
      await setImmediate();
      expect(ctx.spies.readFile).toHaveBeenCalledWith("config.json");
      await flush();

      expect(ctx.spies.warn).toHaveBeenCalledWith(
        "google plugin: config.json is missing or unreadable after a change; keeping the loaded config",
      );
      expect(ctx.spies.requestSoftRestart).not.toHaveBeenCalled();
      expect(ctx.spies.dmOwner).not.toHaveBeenCalled();
    });
  });

  describe("after a failed load", () => {
    beforeEach(async () => {
      ctx = setup("{ not json");
      await googlePlugin(ctx.sdk);
    });

    it("requests a soft restart once the file is valid", async () => {
      await fireWatch(configText(ENABLED));

      expect(ctx.spies.requestSoftRestart).toHaveBeenCalledTimes(1);
    });
  });
});
