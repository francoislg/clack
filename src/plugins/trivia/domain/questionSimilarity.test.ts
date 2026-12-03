import { describe, expect, it } from "vitest";

import {
  classifySimilarity,
  commonTerms,
  findSimilarQuestions,
  isNumericAnswer,
  scoreSimilarity,
  similarityTerms,
  type SimilarityDraft,
} from "./questionSimilarity.js";

function q(statement: string, answers: readonly string[] = []): SimilarityDraft {
  return { statement, answers };
}

describe("scoreSimilarity / classifySimilarity", () => {
  it("classifies the sheep pair as similar with the shared core terms", () => {
    const score = scoreSimilarity(
      q("A farmer had 17 sheep. All but 9 died. How many sheep does the farmer have left?"),
      q("A farmer has 17 sheep. All but 9 run away. How many are left?"),
    );
    expect(score.sharedTerms).toEqual(
      expect.arrayContaining(["farmer", "17", "sheep", "9", "left"]),
    );
    expect(classifySimilarity(score)).toBe("similar");
  });

  it("classifies the future pair as similar with the same answer", () => {
    const score = scoreSimilarity(
      q("I'm always ahead of you, yet you can never catch up to me. What am I?", ["The future"]),
      q("I'm always ahead of you, yet you can never reach me or see me. What am I?", [
        "the future",
      ]),
    );
    expect(score.sameAnswer).toBe(true);
    expect(classifySimilarity(score)).toBe("similar");
  });

  it("classifies the fishing pair as similar or near-identical", () => {
    const score = scoreSimilarity(
      q(
        "Two fathers and two sons went fishing. Each caught one fish, but only three fish were caught in total. How is that possible?",
      ),
      q("Two fathers and two sons each catch one fish, yet only three fish are caught. How?"),
    );
    expect(["similar", "nearIdentical"]).toContain(classifySimilarity(score));
  });

  it("classifies a case and punctuation variant as near-identical", () => {
    const score = scoreSimilarity(
      q(
        "Two fathers and two sons each catch one fish, yet only three fish are caught in total. How?",
      ),
      q("two fathers and two sons each catch one fish yet only three fish are caught in total how"),
    );
    expect(classifySimilarity(score)).toBe("nearIdentical");
  });

  it("classifies unrelated questions as none", () => {
    const score = scoreSimilarity(
      q("How many months of the year have 28 days?"),
      q("What has keys but can't open locks?"),
    );
    expect(classifySimilarity(score)).toBe("none");
  });

  it("ignores a shared numeric answer", () => {
    const score = scoreSimilarity(
      q("How many labors was Hercules tasked with completing?", ["12"]),
      q("How many months of the year have 28 days?", ["12"]),
    );
    expect(score.sameAnswer).toBe(false);
    expect(classifySimilarity(score)).toBe("none");
  });

  it("matches word answers regardless of articles and case", () => {
    const score = scoreSimilarity(q("What comes next?", ["The future"]), q("Riddle?", ["future"]));
    expect(score.sameAnswer).toBe(true);
  });

  it("keeps a shared answer with different statements below similar", () => {
    const score = scoreSimilarity(
      q("Which country gave the Statue of Liberty to the United States?", ["France"]),
      q("Which country hosts the Tour de France cycling race?", ["France"]),
    );
    expect(score.sameAnswer).toBe(true);
    const cls = classifySimilarity(score);
    expect(cls).not.toBe("similar");
    expect(cls).not.toBe("nearIdentical");
  });

  it("reports no same answer when one side has no answers", () => {
    const score = scoreSimilarity(q("What comes next?", ["The future"]), q("What comes next?", []));
    expect(score.sameAnswer).toBe(false);
  });

  it("lists a reworded riddle with the same answer", () => {
    const score = scoreSimilarity(
      q("Which breakfast item has to be cracked open before it is any use?", ["Egg"]),
      q("What must you break before you can use it?", ["An egg"]),
    );
    expect(score.sameAnswer).toBe(true);
    expect(classifySimilarity(score)).toBe("listed");
  });
});

describe("isNumericAnswer", () => {
  it("recognizes digits and number words, and rejects other text", () => {
    for (const text of ["9", "12", "3.14", "1,5", "21st", "twenty-one", "one hundred"]) {
      expect(isNumericAnswer(text)).toBe(true);
    }
    for (const text of ["The future", "and", "", "Route 66"]) {
      expect(isNumericAnswer(text)).toBe(false);
    }
  });
});

describe("similarityTerms", () => {
  it("strips accents and plurals but keeps double-s words", () => {
    expect(similarityTerms("Les élèves")).toContain("eleve");
    expect(similarityTerms("Fathers")).toEqual(["father"]);
    expect(similarityTerms("glass")).toEqual(["glass"]);
  });
});

function rebus(pair: string): string {
  return `${pair} = ? Say these two emojis out loud, back to back, to spell one word.`;
}

const REBUS_PAIRS: readonly (readonly [string, string])[] = [
  ["🐝 + 🍃", "belief"],
  ["🌞 + 🌻", "sunflower"],
  ["🔥 + 🚒", "fire truck"],
  ["🌙 + 🚶", "moonwalk"],
  ["⭐ + 🐟", "starfish"],
  ["🦋 + 🧈", "butterfly"],
  ["🌈 + 🎀", "rainbow"],
  ["🍎 + 🥧", "apple pie"],
  ["❄ + 👨", "snowman"],
  ["🐎 + 👞", "horseshoe"],
];

describe("similarityTerms emoji and single letters", () => {
  it("keeps emoji as terms and drops single letters", () => {
    const terms = similarityTerms("🐝 + 🍃 = ? Say these two emojis");
    expect(terms).toContain("🐝");
    expect(terms).toContain("🍃");
    expect(similarityTerms("Group H")).not.toContain("h");
  });
});

describe("commonTerms", () => {
  it("includes a term found in enough drafts", () => {
    const drafts = [
      ...Array.from({ length: 10 }, (_, i) => q(`Pop quiz number ${i}`)),
      q("Unrelated question"),
    ];
    expect(commonTerms(drafts).has("quiz")).toBe(true);
  });

  it("excludes a term found in too few drafts", () => {
    const drafts = [
      ...Array.from({ length: 9 }, (_, i) => q(`Pop quiz number ${i}`)),
      q("Unrelated question"),
    ];
    expect(commonTerms(drafts).has("quiz")).toBe(false);
  });
});

describe("rebus pool", () => {
  const candidates = REBUS_PAIRS.map(([pair, answer]) => q(rebus(pair), [answer]));
  const toDraft = (c: SimilarityDraft): SimilarityDraft => c;

  it("finds no match for a new emoji pair on the shared template", () => {
    const draft = q(rebus("🐱 + 🐶"), ["catdog"]);
    expect(findSimilarQuestions(draft, candidates, toDraft, "similar")).toEqual([]);
  });

  it("returns an exact copy first as near-identical", () => {
    const draft = q(rebus("🌞 + 🌻"), ["sunflower"]);
    const matches = findSimilarQuestions(draft, candidates, toDraft, "similar");
    expect(matches[0]?.candidate).toBe(candidates[1]);
    expect(matches[0]?.class).toBe("nearIdentical");
  });

  it("does not treat statements differing only by emoji pair as near-identical", () => {
    const score = scoreSimilarity(q(rebus("🐝 + 🍃")), q(rebus("🌞 + 🌻")));
    expect(classifySimilarity(score)).not.toBe("nearIdentical");
  });
});

describe("findSimilarQuestions", () => {
  it("filters by minimum class and orders the strongest class first", () => {
    const draft = q(
      "Two fathers and two sons each catch one fish, yet only three fish are caught in total. How?",
      ["France"],
    );
    const candidates = [
      { id: "listed", ...q("Which country hosts the Tour de France cycling race?", ["France"]) },
      { id: "none", ...q("How many months of the year have 28 days?") },
      {
        id: "similar",
        ...q(
          "Two fathers and two sons went fishing. Each caught one fish, but only three fish were caught. How?",
        ),
      },
      {
        id: "nearIdentical",
        ...q(
          "two fathers and two sons each catch one fish yet only three fish are caught in total how",
        ),
      },
    ];
    const toDraft = (c: (typeof candidates)[number]): SimilarityDraft => c;

    const similar = findSimilarQuestions(draft, candidates, toDraft, "similar");
    expect(similar.map((m) => m.candidate.id)).toEqual(["nearIdentical", "similar"]);
    expect(similar.map((m) => m.class)).toEqual(["nearIdentical", "similar"]);

    const listed = findSimilarQuestions(draft, candidates, toDraft, "listed");
    expect(listed.map((m) => m.candidate.id)).toEqual(["nearIdentical", "similar", "listed"]);
  });
});
