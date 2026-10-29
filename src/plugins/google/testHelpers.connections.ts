import { vi } from "vitest";
import type { ClackSdk } from "../../plugins-sdk/sdk.js";

type Connections = ClackSdk["connections"];

/** A `sdk.connections` whose every member is a vitest mock; pass `fetch` to keep a handle on it. */
export function createFakeConnections(fetch = vi.fn<Connections["fetch"]>()) {
  return {
    fetch,
    registerAction: vi.fn<Connections["registerAction"]>(),
    stageAction: vi.fn<Connections["stageAction"]>(),
  };
}
