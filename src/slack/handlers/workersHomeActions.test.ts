import { beforeEach, describe, expect, it, vi } from "vitest";
import type { View } from "@slack/types";
import { createBlockActionArgs, createSlackAppMock, type MockSlackApp } from "../testBoltApp.js";
import { registerWorkersHomeActions, type WorkersHomeActionsDeps } from "./workersHomeActions.js";

const modalView: View = {
  type: "modal",
  callback_id: "workers_modal_view",
  title: { type: "plain_text", text: "Workers: api" },
  blocks: [],
};

let app: MockSlackApp;
let isDev: ReturnType<typeof vi.fn<WorkersHomeActionsDeps["isDev"]>>;
let buildWorkersModalView: ReturnType<
  typeof vi.fn<WorkersHomeActionsDeps["buildWorkersModalView"]>
>;

function getHandler() {
  const handler = app.action.mock.calls.find(
    ([actionId]) => typeof actionId === "string" && actionId === "clack_workers_view_all",
  )?.[1];
  if (!handler) throw new Error("no clack_workers_view_all handler registered");
  return handler;
}

beforeEach(() => {
  app = createSlackAppMock();
  isDev = vi.fn<WorkersHomeActionsDeps["isDev"]>().mockResolvedValue(true);
  buildWorkersModalView = vi
    .fn<WorkersHomeActionsDeps["buildWorkersModalView"]>()
    .mockReturnValue(modalView);
  registerWorkersHomeActions(app, { isDev, buildWorkersModalView });
});

describe("clack_workers_view_all", () => {
  it("opens the repo's workers modal for a dev", async () => {
    const args = createBlockActionArgs({
      actionId: "clack_workers_view_all",
      value: "api",
      userId: "U_DEV",
      triggerId: "trigger-42",
    });
    await getHandler()(args);

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(isDev).toHaveBeenCalledWith("U_DEV");
    expect(buildWorkersModalView).toHaveBeenCalledWith("api");
    expect(args.client.views.open).toHaveBeenCalledWith({
      trigger_id: "trigger-42",
      view: modalView,
    });
  });

  it("does not open the modal for a non-dev", async () => {
    isDev.mockResolvedValue(false);
    const args = createBlockActionArgs({ actionId: "clack_workers_view_all", value: "api" });
    await getHandler()(args);

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(args.client.views.open).not.toHaveBeenCalled();
  });

  it("does not open the modal when the button carries no repo", async () => {
    const args = createBlockActionArgs({ actionId: "clack_workers_view_all", value: "" });
    await getHandler()(args);

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(args.client.views.open).not.toHaveBeenCalled();
  });
});
