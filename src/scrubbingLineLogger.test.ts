import { describe, it, expect, vi, beforeEach } from "vitest";
import { createScrubbingLineLogger } from "./scrubbingLineLogger.js";
import { scrub } from "./secretRedaction.js";

vi.mock("./secretRedaction.js", () => ({ scrub: vi.fn() }));

const TOKEN = "tok_lineLoggerSecret_0123456789";

beforeEach(() => {
  vi.mocked(scrub)
    .mockReset()
    .mockImplementation((text) => text.replaceAll(TOKEN, "[redacted]"));
});

describe("createScrubbingLineLogger", () => {
  it("logs each complete line through scrub", () => {
    const log = vi.fn<(line: string) => void>();
    const logger = createScrubbingLineLogger(log);

    logger.write(`first ${TOKEN}\nsecond\n`);

    expect(scrub).toHaveBeenCalledWith(`first ${TOKEN}`);
    expect(log.mock.calls).toEqual([["first [redacted]"], ["second"]]);
  });

  it("scrubs a token split across two chunks of one line", () => {
    const log = vi.fn<(line: string) => void>();
    const logger = createScrubbingLineLogger(log);

    logger.write(`auth failed: ${TOKEN.slice(0, 10)}`);
    expect(log).not.toHaveBeenCalled();
    logger.write(`${TOKEN.slice(10)} rejected\n`);

    expect(scrub).toHaveBeenCalledWith(`auth failed: ${TOKEN} rejected`);
    expect(log.mock.calls).toEqual([["auth failed: [redacted] rejected"]]);
  });

  it("logs the buffered partial line on flush, once", () => {
    const log = vi.fn<(line: string) => void>();
    const logger = createScrubbingLineLogger(log);

    logger.write(`tail ${TOKEN}`);
    logger.flush();
    logger.flush();

    expect(log.mock.calls).toEqual([["tail [redacted]"]]);
  });

  it("drops blank lines and trailing carriage returns", () => {
    const log = vi.fn<(line: string) => void>();
    const logger = createScrubbingLineLogger(log);

    logger.write("one\r\n\n  \ntwo\n");
    logger.flush();

    expect(log.mock.calls).toEqual([["one"], ["two"]]);
  });
});
