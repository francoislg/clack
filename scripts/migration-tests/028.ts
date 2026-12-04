import type { FileTestCase, MigrationTest } from "./types.js";

/**
 * Tests for migration 028: instruction overrides in `topics/<owner>:<key>/` folders move to
 * `topics/<owner>+<key>/`. Windows cannot create the `:` input paths, so only the no-op case
 * runs there; CI runs every case.
 */

const CONF = "data/configuration";

interface MoveCase {
  colon: string;
  plus: string;
}

const MOVES: MoveCase[] = [
  ["user", "clack", "scheduling", "scheduling.md"],
  ["user", "clack", "scheduling", "scheduled-messages.md"],
  ["admin", "clack", "admin", "config-updates.md"],
  ["admin", "casual-talk", "management", "casual-talk-admin.md"],
  ["admin", "trivia", "management", "trivia__trivia-games.md"],
  ["user", "giphy", "gifs", "giphy__usage.md"],
  ["user", "tenor-gif", "gifs", "tenor-gif__usage.md"],
  ["user", "gemini-image", "images", "gemini-image__usage.md"],
  ["user", "geolocation", "lookup", "geolocation__usage.md"],
].map(([role, owner, key, file]) => ({
  colon: `${CONF}/${role}/topics/${owner}:${key}/${file}`,
  plus: `${CONF}/${role}/topics/${owner}+${key}/${file}`,
}));

function contentFor(move: MoveCase): string {
  return `# Override for ${move.colon}\n`;
}

const alreadyMoved: FileTestCase = {
  name: "overrides already in '+' folders are a no-op",
  inputFiles: { [MOVES[2].plus]: "moved\n" },
  validateFiles: (output) =>
    output[MOVES[2].plus] === "moved\n" ? null : "moved file must be kept unchanged",
};

const colonPathCases: FileTestCase[] = [
  {
    name: "every override in a ':' folder moves to its '+' folder",
    inputFiles: Object.fromEntries(MOVES.map((move) => [move.colon, contentFor(move)])),
    additionalOutputPaths: MOVES.map((move) => move.plus),
    validateFiles: (output) => {
      for (const move of MOVES) {
        if (move.colon in output) return `${move.colon} should be deleted`;
        if (output[move.plus] !== contentFor(move)) return `${move.plus} missing or wrong`;
      }
      return null;
    },
  },
  {
    name: "destination already exists: both files are left in place",
    inputFiles: {
      [MOVES[2].colon]: "colon admin override\n",
      [MOVES[2].plus]: "plus admin override\n",
    },
    validateFiles: (output) => {
      if (output[MOVES[2].colon] !== "colon admin override\n") return "':' file must be kept";
      if (output[MOVES[2].plus] !== "plus admin override\n") return "'+' file must be kept";
      return null;
    },
  },
];

export const test: MigrationTest = {
  version: 28,
  fileCases: process.platform === "win32" ? [alreadyMoved] : [...colonPathCases, alreadyMoved],
};
