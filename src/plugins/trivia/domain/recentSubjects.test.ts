import { describe, expect, it } from "vitest";
import type { TriviaQuestion } from "../core/types.js";
import { distinctSubjectNames, recentSubjects } from "./recentSubjects.js";

function question(
  id: string,
  createdAt: number,
  extra: Partial<TriviaQuestion> = {},
): TriviaQuestion {
  return {
    id,
    category: "Games",
    statement: `Question ${id}?`,
    emojis: ["🎮"],
    createdAt,
    ...extra,
  };
}

describe("recentSubjects", () => {
  it("returns the subjects of the newest questions, newest first", () => {
    const questions = [
      question("a", 1, { subject: "Nintendo" }),
      question("b", 3, { subject: "Team Cherry" }),
      question("c", 2, { subject: "FromSoftware" }),
    ];
    expect(recentSubjects(questions, 30)).toEqual([
      { id: "b", subject: "Team Cherry" },
      { id: "c", subject: "FromSoftware" },
      { id: "a", subject: "Nintendo" },
    ]);
  });

  it("keeps the 30th newest question and drops the 31st", () => {
    const questions = Array.from({ length: 31 }, (_, i) =>
      question(`q${i}`, 100 - i, { subject: `S${i}` }),
    );
    const ids = recentSubjects(questions, 30).map((s) => s.id);
    expect(ids).toContain("q29");
    expect(ids).not.toContain("q30");
  });

  it("counts an invalidated question", () => {
    const questions = [question("a", 1, { subject: "Team Cherry", invalidated: true })];
    expect(recentSubjects(questions, 30)).toEqual([{ id: "a", subject: "Team Cherry" }]);
  });

  it("lets a question without a subject take a place in the window", () => {
    const questions = [question("old", 1, { subject: "Team Cherry" }), question("new", 2)];
    expect(recentSubjects(questions, 1)).toEqual([]);
  });

  it("returns nothing for window 0", () => {
    expect(recentSubjects([question("a", 1, { subject: "Nintendo" })], 0)).toEqual([]);
  });
});

describe("distinctSubjectNames", () => {
  it("dedupes in first-seen order", () => {
    expect(
      distinctSubjectNames([
        { id: "a", subject: "Team Cherry" },
        { id: "b", subject: "Nintendo" },
        { id: "c", subject: "Team Cherry" },
      ]),
    ).toEqual(["Team Cherry", "Nintendo"]);
  });
});
