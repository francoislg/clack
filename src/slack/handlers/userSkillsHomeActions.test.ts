import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewStateValue } from "@slack/bolt";
import { _setLanguageOverrideForTesting, t } from "../../i18n/t.js";
import type { UserSkill } from "../../userSkills.js";
import { createSlackAppMock, createViewSubmitArgs, type MockSlackApp } from "../testBoltApp.js";
import {
  ACTION_BODY_INPUT,
  ACTION_DESCRIPTION_INPUT,
  ACTION_NAME_INPUT,
  BLOCK_BODY,
  BLOCK_DESCRIPTION,
  BLOCK_NAME,
  CALLBACK_CREATE_SUBMIT,
  CALLBACK_EDIT_SUBMIT,
} from "../userSkillsHomeTab.js";
import { registerUserSkillsHomeActions } from "./userSkillsHomeActions.js";

const mocks = vi.hoisted(() => ({
  getRole: vi.fn(),
  getConfig: vi.fn(),
  readUserSkill: vi.fn(),
  writeUserSkill: vi.fn(),
  updateUserSkill: vi.fn(),
  userSkillExists: vi.fn(),
  validateSlug: vi.fn(),
  validateDescription: vi.fn(),
  validateBody: vi.fn(),
  publishHomeView: vi.fn(),
}));

vi.mock("../../roles.js", () => ({ getRole: mocks.getRole }));
vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  getConfig: mocks.getConfig,
}));
vi.mock("./homeTab.js", () => ({
  publishHomeView: mocks.publishHomeView,
  openOrPushModal: vi.fn(),
}));
vi.mock("../../userSkills.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../userSkills.js")>();
  return {
    ...actual,
    readUserSkill: mocks.readUserSkill,
    writeUserSkill: mocks.writeUserSkill,
    updateUserSkill: mocks.updateUserSkill,
    userSkillExists: mocks.userSkillExists,
    validateSlug: mocks.validateSlug,
    validateDescription: mocks.validateDescription,
    validateBody: mocks.validateBody,
  };
});

const skill: UserSkill = {
  slug: "copy-improver",
  description: "desc",
  body: "body",
  ownerUserId: "U_TEST",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function input(value: string): ViewStateValue {
  return { type: "plain_text_input", value };
}

let app: MockSlackApp;

function getViewHandler(id: string) {
  const handler = app.view.mock.calls.find(
    ([callbackId]) => typeof callbackId === "string" && callbackId === id,
  )?.[1];
  if (!handler) throw new Error(`no view handler registered for "${id}"`);
  return handler;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRole.mockResolvedValue("member");
  mocks.getConfig.mockReturnValue({ userSkills: { enabled: true, maxBodyChars: 20_000 } });
  mocks.readUserSkill.mockReturnValue(skill);
  mocks.writeUserSkill.mockReturnValue(skill);
  mocks.updateUserSkill.mockReturnValue(skill);
  mocks.userSkillExists.mockReturnValue(false);
  mocks.validateSlug.mockReturnValue({ ok: true });
  mocks.validateDescription.mockReturnValue({ ok: true });
  mocks.validateBody.mockReturnValue({ ok: true });
  mocks.publishHomeView.mockResolvedValue(undefined);
  app = createSlackAppMock();
  registerUserSkillsHomeActions(app);
});

afterEach(() => {
  _setLanguageOverrideForTesting(null);
});

describe("Home Tab create modal — body cap", () => {
  function createArgs(body: string) {
    return createViewSubmitArgs({
      callbackId: CALLBACK_CREATE_SUBMIT,
      values: {
        [BLOCK_NAME]: { [ACTION_NAME_INPUT]: input("copy-improver") },
        [BLOCK_DESCRIPTION]: { [ACTION_DESCRIPTION_INPUT]: input("desc") },
        [BLOCK_BODY]: { [ACTION_BODY_INPUT]: input(body) },
      },
    });
  }

  it("returns a body-field error for an oversized body and writes nothing", async () => {
    mocks.validateBody.mockReturnValue({ ok: false, reason: "too long" });
    const args = createArgs("x".repeat(25_000));

    await getViewHandler(CALLBACK_CREATE_SUBMIT)(args);

    expect(mocks.validateBody).toHaveBeenCalledWith("x".repeat(25_000), 20_000);
    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { [BLOCK_BODY]: t("userSkills.body_too_long", { length: "25,000", cap: "20,000" }) },
    });
    expect(mocks.writeUserSkill).not.toHaveBeenCalled();
  });

  it("formats the body-field error for the active language", async () => {
    _setLanguageOverrideForTesting("fr");
    mocks.validateBody.mockReturnValue({ ok: false, reason: "too long" });
    const args = createArgs("x".repeat(25_000));

    await getViewHandler(CALLBACK_CREATE_SUBMIT)(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: {
        [BLOCK_BODY]: t("userSkills.body_too_long", {
          length: (25_000).toLocaleString("fr-FR"),
          cap: (20_000).toLocaleString("fr-FR"),
        }),
      },
    });
  });

  it("writes a body within the cap, passing the cap to storage", async () => {
    const args = createArgs("short body");

    await getViewHandler(CALLBACK_CREATE_SUBMIT)(args);

    expect(mocks.writeUserSkill).toHaveBeenCalledWith(
      expect.objectContaining({ body: "short body", maxBodyChars: 20_000 }),
    );
    expect(args.ack).toHaveBeenCalledWith();
  });
});

describe("Home Tab edit modal — body cap", () => {
  function editArgs(values: Record<string, Record<string, ViewStateValue>>) {
    return createViewSubmitArgs({
      callbackId: CALLBACK_EDIT_SUBMIT,
      privateMetadata: JSON.stringify({ slug: "copy-improver" }),
      values,
    });
  }

  it("returns a body-field error for an oversized body and updates nothing", async () => {
    mocks.validateBody.mockReturnValue({ ok: false, reason: "too long" });
    const args = editArgs({
      [BLOCK_DESCRIPTION]: { [ACTION_DESCRIPTION_INPUT]: input("desc") },
      [BLOCK_BODY]: { [ACTION_BODY_INPUT]: input("x".repeat(25_000)) },
    });

    await getViewHandler(CALLBACK_EDIT_SUBMIT)(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { [BLOCK_BODY]: t("userSkills.body_too_long", { length: "25,000", cap: "20,000" }) },
    });
    expect(mocks.updateUserSkill).not.toHaveBeenCalled();
  });

  it("saves a description edit without a body input, skipping the body check", async () => {
    const args = editArgs({ [BLOCK_DESCRIPTION]: { [ACTION_DESCRIPTION_INPUT]: input("new") } });

    await getViewHandler(CALLBACK_EDIT_SUBMIT)(args);

    expect(mocks.validateBody).not.toHaveBeenCalled();
    expect(mocks.updateUserSkill).toHaveBeenCalledWith({
      slug: "copy-improver",
      description: "new",
      editableByAnyone: false,
      maxBodyChars: 20_000,
    });
    expect(args.ack).toHaveBeenCalledWith();
  });
});
