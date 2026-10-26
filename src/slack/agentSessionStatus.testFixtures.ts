import { vi } from "vitest";
import type { WorkingHold } from "./agentSessionStatus.js";

/** The canonical fake working-indicator hold: `release` is a typed mock; `stopRequested` is settable. */
export function createFakeWorkingHold(stopRequested = false) {
  return { release: vi.fn<WorkingHold["release"]>(), stopRequested } satisfies WorkingHold;
}
export type FakeWorkingHold = ReturnType<typeof createFakeWorkingHold>;
