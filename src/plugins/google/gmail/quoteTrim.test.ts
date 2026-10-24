import { describe, expect, it } from "vitest";
import { trimQuotedReply } from "./quoteTrim.js";

describe("trimQuotedReply", () => {
  it("removes an English attribution and its quote", () => {
    const text =
      "Sounds good.\n\nOn Mon, Oct 20, 2026 at 9:00 AM Ana <ana@example.com> wrote:\n> Can we meet?\n>\n> Ana\n";
    expect(trimQuotedReply(text)).toBe("Sounds good.");
  });

  it("removes a French attribution and its quote", () => {
    const text =
      "Parfait.\n\nLe lun. 20 oct. 2026, à 09 h 00, Ana <ana@example.com> a écrit :\n> On se voit?";
    expect(trimQuotedReply(text)).toBe("Parfait.");
  });

  it("removes quoted lines without an attribution", () => {
    expect(trimQuotedReply("Yes.\n  > earlier\n\n> more")).toBe("Yes.");
  });

  it("keeps the text after the quoted block", () => {
    const text = "Answers inline.\n\n> Question one?\n\nAnswer one.";
    expect(trimQuotedReply(text)).toBe("Answers inline.\n\nAnswer one.");
  });

  it("returns a body with no quote unchanged", () => {
    const text = "Just a note.\n\nThanks\n";
    expect(trimQuotedReply(text)).toBe(text);
  });

  it("removes an attribution wrapped over two lines", () => {
    const text =
      "Thanks!\n\nOn Mon, Oct 20, 2026 at 9:00 AM Ana Long-Name\n<ana@example.com> wrote:\n> Hi";
    expect(trimQuotedReply(text)).toBe("Thanks!");
  });
});
