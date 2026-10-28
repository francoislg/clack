import { describe, it, expect } from "vitest";
import { getSlackClient, setSlackClient } from "./slackClient.js";
import { createSlackClientMock } from "./testSlackClient.js";

describe("slackClient", () => {
  it("returns null before any set, then the client after setSlackClient", () => {
    expect(getSlackClient()).toBeNull();

    const client = createSlackClientMock();
    setSlackClient(client);

    expect(getSlackClient()).toBe(client);
  });
});
