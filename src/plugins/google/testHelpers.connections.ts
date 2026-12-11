import { vi } from "vitest";
import type { ClackSdk } from "../../plugins-sdk/sdk.js";

type Connections = ClackSdk["connections"];

/** A `sdk.connections` whose every member is a vitest mock; pass `fetch` to keep a handle on it. */
export function createFakeConnections(fetch = vi.fn<Connections["fetch"]>()) {
  return {
    fetch,
    fetchBytes: vi.fn<Connections["fetchBytes"]>(),
    registerAction: vi.fn<Connections["registerAction"]>(),
    stageAction: vi.fn<Connections["stageAction"]>(),
  };
}

type Files = ClackSdk["files"];

/** A `sdk.files` whose every member is a vitest mock; pass `open` to keep a handle on it. */
export function createFakeFiles(open = vi.fn<Files["open"]>()) {
  return {
    create: vi.fn<Files["create"]>(),
    reservePath: vi.fn<Files["reservePath"]>(),
    open,
  };
}
