import { describe, expect, it } from "vitest";
import {
  applySectionUpdates,
  findTopLevelHeadingLines,
  stripLeadingSelfHeading,
} from "./markdownSections.js";

const STORED = [
  "Notes about the acme repo.",
  "",
  "## Ports",
  "web: 3000",
  "",
  "## Doc sources",
  "See docs.acme.dev",
  "",
  "## Owners",
  "team-acme",
  "",
].join("\n");

describe("applySectionUpdates", () => {
  it("replaces a middle section in place, keeping its heading and everything else", () => {
    const result = applySectionUpdates(STORED, {
      sections: [{ name: " doc Sources ", body: "See wiki.acme.dev" }],
    });
    expect(result.what).toBe(
      [
        "Notes about the acme repo.",
        "",
        "## Ports",
        "web: 3000",
        "",
        "## Doc sources",
        "See wiki.acme.dev",
        "",
        "## Owners",
        "team-acme",
        "",
      ].join("\n"),
    );
    expect(result.actions).toEqual([{ name: "doc Sources", action: "replaced" }]);
    expect(result.missing).toEqual([]);
  });

  it("appends an unknown name after the last section with a blank line", () => {
    const result = applySectionUpdates("## Ports\nweb: 3000\n", {
      sections: [{ name: "Owners", body: "team-acme" }],
    });
    expect(result.what).toBe("## Ports\nweb: 3000\n\n## Owners\nteam-acme\n");
    expect(result.actions).toEqual([{ name: "Owners", action: "appended" }]);
  });

  it("appends to text without a trailing newline", () => {
    const result = applySectionUpdates("## Ports\nweb: 3000", {
      sections: [{ name: "Owners", body: "team-acme" }],
    });
    expect(result.what).toBe("## Ports\nweb: 3000\n\n## Owners\nteam-acme\n");
  });

  it("appends to an empty text with no leading newlines", () => {
    const result = applySectionUpdates("", { sections: [{ name: " Ports ", body: "web: 3000" }] });
    expect(result.what).toBe("## Ports\nweb: 3000\n");
  });

  it("removes a section", () => {
    const result = applySectionUpdates(STORED, { removeSections: ["ports"] });
    expect(result.what).toBe(
      [
        "Notes about the acme repo.",
        "",
        "## Doc sources",
        "See docs.acme.dev",
        "",
        "## Owners",
        "team-acme",
        "",
      ].join("\n"),
    );
    expect(result.actions).toEqual([{ name: "ports", action: "removed" }]);
  });

  it("lists a missing removal name and leaves the text unchanged", () => {
    const result = applySectionUpdates(STORED, { removeSections: [" Deploys "] });
    expect(result.what).toBe(STORED);
    expect(result.actions).toEqual([]);
    expect(result.missing).toEqual(["Deploys"]);
  });

  it("lists every removal name as missing when what is empty", () => {
    const result = applySectionUpdates("", { removeSections: ["Quirks"] });
    expect(result).toEqual({ what: "", actions: [], missing: ["Quirks"] });
  });

  it("removes a name given twice once, without reporting it missing", () => {
    const result = applySectionUpdates(STORED, { removeSections: ["Ports", " ports "] });
    expect(result.actions).toEqual([{ name: "Ports", action: "removed" }]);
    expect(result.missing).toEqual([]);
  });

  it("reports a missing name given twice once", () => {
    const result = applySectionUpdates(STORED, { removeSections: ["Deploys", "deploys"] });
    expect(result.missing).toEqual(["Deploys"]);
  });

  it("adds a single trailing newline when replacing a last section that had none", () => {
    const result = applySectionUpdates("## Ports\nweb: 3000", {
      sections: [{ name: "Ports", body: "web: 4000" }],
    });
    expect(result.what).toBe("## Ports\nweb: 4000\n");
  });

  it("replaces one section and appends another in one call", () => {
    const result = applySectionUpdates("## Ports\nweb: 3000\n", {
      sections: [
        { name: "Ports", body: "web: 4000" },
        { name: "Owners", body: "team-acme" },
      ],
    });
    expect(result.what).toBe("## Ports\nweb: 4000\n\n## Owners\nteam-acme\n");
    expect(result.actions).toEqual([
      { name: "Ports", action: "replaced" },
      { name: "Owners", action: "appended" },
    ]);
  });

  it("keeps the last body when the same name is written twice", () => {
    const result = applySectionUpdates("", {
      sections: [
        { name: "Ports", body: "web: 3000" },
        { name: "ports", body: "web: 4000" },
      ],
    });
    expect(result.what).toBe("## Ports\nweb: 4000\n");
    expect(result.actions).toEqual([
      { name: "Ports", action: "appended" },
      { name: "ports", action: "replaced" },
    ]);
  });

  it("removes then appends a name present in both lists, moving it to the end", () => {
    const result = applySectionUpdates(STORED, {
      removeSections: ["Ports"],
      sections: [{ name: "Ports", body: "web: 4000" }],
    });
    expect(result.what).toBe(
      [
        "Notes about the acme repo.",
        "",
        "## Doc sources",
        "See docs.acme.dev",
        "",
        "## Owners",
        "team-acme",
        "",
        "## Ports",
        "web: 4000",
        "",
      ].join("\n"),
    );
    expect(result.actions).toEqual([
      { name: "Ports", action: "removed" },
      { name: "Ports", action: "appended" },
    ]);
  });

  it("keeps ### lines inside their section and replaces them with it", () => {
    const stored = "## Ports\n### Web\n3000\n### Api\n4000\n\n## Owners\nteam-acme\n";
    const result = applySectionUpdates(stored, {
      sections: [{ name: "Ports", body: "web: 5000" }],
    });
    expect(result.what).toBe("## Ports\nweb: 5000\n\n## Owners\nteam-acme\n");
  });

  it("does not treat a heading inside a closed backtick fence as a boundary", () => {
    const stored = "## Setup\n```\n## not a heading\n```\n\n## Owners\nteam-acme\n";
    const result = applySectionUpdates(stored, { sections: [{ name: "Setup", body: "npm i" }] });
    expect(result.what).toBe("## Setup\nnpm i\n\n## Owners\nteam-acme\n");
  });

  it("does not treat a heading inside a closed tilde fence as a boundary", () => {
    const stored = "## Setup\n~~~~\n## not a heading\n~~~\n~~~~\n\n## Owners\nteam-acme\n";
    const result = applySectionUpdates(stored, { sections: [{ name: "Setup", body: "npm i" }] });
    expect(result.what).toBe("## Setup\nnpm i\n\n## Owners\nteam-acme\n");
  });

  it("does not let a tilde line close a backtick fence", () => {
    const stored = "## Setup\n```\n~~~\n## not a heading\n```\n\n## Owners\nteam-acme\n";
    const result = applySectionUpdates(stored, { sections: [{ name: "Setup", body: "npm i" }] });
    expect(result.what).toBe("## Setup\nnpm i\n\n## Owners\nteam-acme\n");
  });

  it("runs an unclosed fence to the end of the text", () => {
    const stored = "## Setup\n```\nnpm i\n\n## Owners\nteam-acme\n";
    const result = applySectionUpdates(stored, { sections: [{ name: "Setup", body: "npm ci" }] });
    expect(result.what).toBe("## Setup\nnpm ci\n");
  });

  it("replaces only the first of duplicate stored headings", () => {
    const stored = "## Ports\nweb: 3000\n\n## Ports\napi: 4000\n";
    const result = applySectionUpdates(stored, {
      sections: [{ name: "Ports", body: "web: 5000" }],
    });
    expect(result.what).toBe("## Ports\nweb: 5000\n\n## Ports\napi: 4000\n");
  });

  it("stores a single heading when the body starts with its own heading", () => {
    const result = applySectionUpdates("## Ports\nweb: 3000\n", {
      sections: [{ name: "Ports", body: "\n## ports\nweb: 4000" }],
    });
    expect(result.what).toBe("## Ports\nweb: 4000\n");
  });

  it("replaces with an empty body without adding a blank line", () => {
    const result = applySectionUpdates("## Ports\nweb: 3000\n\n## Owners\nteam-acme\n", {
      sections: [{ name: "Ports", body: "  " }],
    });
    expect(result.what).toBe("## Ports\n\n## Owners\nteam-acme\n");
  });
});

describe("findTopLevelHeadingLines", () => {
  it("returns heading lines outside fences only", () => {
    const markdown =
      "intro\n## Ports\n```\n## fenced\n```\n### sub\n## Owners \n~~~\n## also fenced\n";
    expect(findTopLevelHeadingLines(markdown)).toEqual(["## Ports", "## Owners "]);
  });
});

describe("stripLeadingSelfHeading", () => {
  it("strips a matching heading regardless of case and padding", () => {
    expect(stripLeadingSelfHeading(" ports ", "\n## PORTS \nweb: 3000")).toBe("\nweb: 3000");
  });

  it("leaves a non-matching heading untouched", () => {
    expect(stripLeadingSelfHeading("Ports", "## Owners\nteam-acme")).toBe("## Owners\nteam-acme");
  });

  it("leaves a plain body untouched", () => {
    expect(stripLeadingSelfHeading("Ports", "web: 3000")).toBe("web: 3000");
  });
});
