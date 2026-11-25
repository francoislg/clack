import { beforeEach, describe, expect, it } from "vitest";
import {
  clearCodeChannelSteps,
  recentCodeChannelMilestones,
  recentCodeChannelSteps,
  recordCodeChannelMilestone,
  recordCodeChannelStep,
} from "./stepBuffers.js";

describe("code channel step buffers", () => {
  beforeEach(() => {
    clearCodeChannelSteps("C1");
    clearCodeChannelSteps("C2");
  });

  it("is empty for an unknown channel", () => {
    expect(recentCodeChannelSteps("C1")).toEqual([]);
    expect(recentCodeChannelMilestones("C1")).toEqual([]);
  });

  it("records steps in order and keeps the last 20", () => {
    for (let i = 1; i <= 25; i++) recordCodeChannelStep("C1", `step ${i}`);
    const steps = recentCodeChannelSteps("C1");
    expect(steps).toHaveLength(20);
    expect(steps[0]).toBe("step 6");
    expect(steps[19]).toBe("step 25");
  });

  it("records milestones in order and keeps the last 3", () => {
    for (let i = 1; i <= 5; i++) recordCodeChannelMilestone("C1", `milestone ${i}`);
    expect(recentCodeChannelMilestones("C1")).toEqual([
      "milestone 3",
      "milestone 4",
      "milestone 5",
    ]);
  });

  it("returns copies of the buffers", () => {
    recordCodeChannelStep("C1", "label");
    recordCodeChannelMilestone("C1", "done");
    recentCodeChannelSteps("C1").push("mutated");
    recentCodeChannelMilestones("C1").push("mutated");
    expect(recentCodeChannelSteps("C1")).toEqual(["label"]);
    expect(recentCodeChannelMilestones("C1")).toEqual(["done"]);
  });

  it("keeps buffers per channel", () => {
    recordCodeChannelStep("C1", "one");
    recordCodeChannelStep("C2", "two");
    expect(recentCodeChannelSteps("C1")).toEqual(["one"]);
    expect(recentCodeChannelSteps("C2")).toEqual(["two"]);
  });

  it("clear empties the channel's steps and milestones only", () => {
    recordCodeChannelStep("C1", "label");
    recordCodeChannelMilestone("C1", "done");
    recordCodeChannelStep("C2", "other");
    clearCodeChannelSteps("C1");
    expect(recentCodeChannelSteps("C1")).toEqual([]);
    expect(recentCodeChannelMilestones("C1")).toEqual([]);
    expect(recentCodeChannelSteps("C2")).toEqual(["other"]);
  });
});
