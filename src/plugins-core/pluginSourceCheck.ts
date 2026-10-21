import { builtinModules } from "node:module";

export interface SourceViolation {
  line: number;
  rule: "builtin" | "computed-specifier" | "url-specifier" | "identifier";
  detail: string;
}

export const ALLOWED_BUILTINS: ReadonlySet<string> = new Set([
  "path",
  "url",
  "crypto",
  "net",
  "events",
  "util",
  "buffer",
  "assert",
]);

export const BANNED_IDENTIFIERS: ReadonlySet<string> = new Set([
  "process",
  "global",
  "globalThis",
  "eval",
  "Function",
]);

interface StringToken {
  /** Offset of the opening quote. */
  start: number;
  /** Offset just past the closing quote. */
  end: number;
  value: string;
}

interface Lexed {
  /** Source with comment, string, template-text and regex bodies blanked. */
  code: string;
  strings: StringToken[];
}

interface Range {
  start: number;
  end: number;
}

const REGEX_PRECEDERS = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";"]);

const REGEX_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

const BUILTINS: ReadonlySet<string> = new Set(builtinModules);

const BANNED_ALTERNATION = [...BANNED_IDENTIFIERS].join("|");

const BANNED_IDENTIFIER_PATTERN = new RegExp(
  "(?<![\\w$.])(?:" + BANNED_ALTERNATION + ")(?![\\w$])",
  "g",
);

const DYNAMIC_SPECIFIER_PATTERN = /(?<![\w$.])(import|require)\s*\(/g;

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\w$]/.test(ch);
}

function isRegexStart(out: string[], at: number): boolean {
  let k = at - 1;
  while (k >= 0 && /\s/.test(out[k] ?? "")) k--;
  if (k < 0) return true;
  const ch = out[k] ?? "";
  if (REGEX_PRECEDERS.has(ch)) return true;
  if (!isIdentChar(ch)) return false;
  let start = k;
  while (start > 0 && isIdentChar(out[start - 1])) start--;
  return REGEX_KEYWORDS.has(out.slice(start, k + 1).join(""));
}

/**
 * Scans a quoted string opened at `start`; blanks its body. `end` is the offset
 * of the closing quote (or where the unterminated string stops).
 */
function scanStringLiteral(
  source: string,
  start: number,
  quoteChar: string,
  blank: (i: number) => void,
): { end: number; value: string } {
  const n = source.length;
  let j = start + 1;
  while (j < n && source[j] !== quoteChar && source[j] !== "\n") {
    j += source[j] === "\\" ? 2 : 1;
  }
  const end = Math.min(j, n);
  for (let k = start + 1; k < end; k++) blank(k);
  return { end, value: source.slice(start + 1, end) };
}

/**
 * Scans a regex literal opened at `i`; blanks its body. Returns the offset to
 * resume code at, or `i + 1` when no closing slash is found on the line.
 */
function scanRegexLiteral(source: string, i: number, blank: (i: number) => void): number {
  const n = source.length;
  let j = i + 1;
  let inClass = false;
  while (j < n && source[j] !== "\n") {
    const c = source[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) break;
    j++;
  }
  if (j < n && source[j] === "/") {
    for (let k = i + 1; k < j; k++) blank(k);
    return j + 1;
  }
  return i + 1;
}

function lex(source: string): Lexed {
  const out = source.split("");
  const strings: StringToken[] = [];
  const blank = (i: number): void => {
    if (out[i] !== "\n" && out[i] !== "\r") out[i] = " ";
  };
  // Each open `{` in code; "template" marks a `${` whose `}` resumes template text.
  const braces: ("code" | "template")[] = [];
  const n = source.length;

  /** Scans template text starting at `from`; returns the offset to resume code at. */
  const scanTemplateText = (from: number): number => {
    let i = from;
    while (i < n) {
      const ch = source[i];
      if (ch === "\\") {
        blank(i);
        if (i + 1 < n) blank(i + 1);
        i += 2;
      } else if (ch === "`") {
        return i + 1;
      } else if (ch === "$" && source[i + 1] === "{") {
        braces.push("template");
        return i + 2;
      } else {
        blank(i);
        i++;
      }
    }
    return n;
  };

  let i = 0;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < n && source[i] !== "\n") blank(i++);
    } else if (ch === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      const stop = close === -1 ? n : close + 2;
      while (i < stop) blank(i++);
    } else if (ch === "'" || ch === '"') {
      const start = i;
      const { end, value } = scanStringLiteral(source, start, ch, blank);
      strings.push({ start, end: end + 1, value });
      i = end + 1;
    } else if (ch === "`") {
      i = scanTemplateText(i + 1);
    } else if (ch === "{") {
      braces.push("code");
      i++;
    } else if (ch === "}") {
      const kind = braces.pop();
      i = kind === "template" ? scanTemplateText(i + 1) : i + 1;
    } else if (ch === "/" && isRegexStart(out, i)) {
      i = scanRegexLiteral(source, i, blank);
    } else {
      i++;
    }
  }
  return { code: out.join(""), strings };
}

function lineOf(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((lineStarts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function skipSpace(code: string, from: number): number {
  let i = from;
  while (i < code.length && /\s/.test(code[i] ?? "")) i++;
  return i;
}

function prevWord(code: string, before: number): { word: string; start: number } | null {
  let k = before - 1;
  while (k >= 0 && /\s/.test(code[k] ?? "")) k--;
  if (k < 0 || !isIdentChar(code[k])) return null;
  let start = k;
  while (start > 0 && isIdentChar(code[start - 1])) start--;
  return { word: code.slice(start, k + 1), start };
}

/** Offset of the nearest `import`/`export` keyword before `before`, or -1. */
function statementStart(code: string, before: number): number {
  let found = -1;
  for (const m of code.slice(0, before).matchAll(/(?<![\w$.])(?:import|export)(?![\w$])/g)) {
    found = m.index;
  }
  return found;
}

function isTypeOnly(code: string, start: number, fromAt: number): boolean {
  const head = code.slice(start, fromAt);
  return /^(?:import|export)\s+type\s+(?!from(?![\w$]))/.test(`${head} `);
}

function isBuiltin(name: string): boolean {
  const base = name.split("/")[0] ?? name;
  return [name, base, `node:${name}`, `node:${base}`].some((candidate) => BUILTINS.has(candidate));
}

function checkSpecifier(specifier: string): Omit<SourceViolation, "line"> | null {
  if (/^[a-z][a-z0-9+.-]*:/.test(specifier) && !specifier.startsWith("node:")) {
    return { rule: "url-specifier", detail: specifier };
  }
  const stripped = specifier.startsWith("node:") ? specifier.slice(5) : specifier;
  const base = stripped.split("/")[0] ?? stripped;
  if (isBuiltin(stripped) && !ALLOWED_BUILTINS.has(base)) {
    return { rule: "builtin", detail: specifier };
  }
  return null;
}

interface SpecifierToken {
  /** Offset of the specifier's opening quote. */
  offset: number;
  value: string;
  typeOnly: boolean;
}

interface ScannedSource {
  code: string;
  lineStarts: number[];
  specifiers: SpecifierToken[];
  /** Offsets and keyword of `import(`/`require(` calls whose argument is not a literal. */
  computed: { offset: number; keyword: string }[];
  typeOnlyRanges: Range[];
}

function scanSource(source: string): ScannedSource {
  const { code, strings } = lex(source);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);

  const specifiers: SpecifierToken[] = [];
  const computed: { offset: number; keyword: string }[] = [];
  const typeOnlyRanges: Range[] = [];
  const stringByStart = new Map(strings.map((s) => [s.start, s]));

  // Static `import ... from "x"`, `export ... from "x"` and bare `import "x"`.
  for (const token of strings) {
    const prev = prevWord(code, token.start);
    if (prev === null || code[prev.start - 1] === ".") continue;
    let typeOnly = false;
    if (prev.word === "from") {
      const start = statementStart(code, prev.start);
      if (start === -1) continue;
      typeOnly = isTypeOnly(code, start, prev.start);
      if (typeOnly) typeOnlyRanges.push({ start, end: token.end });
    } else if (prev.word !== "import") {
      continue;
    }
    specifiers.push({ offset: token.start, value: token.value, typeOnly });
  }

  // Dynamic `import(...)` and `require(...)`.
  for (const m of code.matchAll(DYNAMIC_SPECIFIER_PATTERN)) {
    const argAt = skipSpace(code, m.index + m[0].length);
    const token = stringByStart.get(argAt);
    const closeAt = token === undefined ? -1 : skipSpace(code, token.end);
    if (token === undefined || code[closeAt] !== ")") {
      computed.push({ offset: m.index, keyword: m[1] ?? "" });
      continue;
    }
    specifiers.push({ offset: token.start, value: token.value, typeOnly: false });
  }

  return { code, lineStarts, specifiers, computed, typeOnlyRanges };
}

/** Literal module specifiers of import/export-from/import()/require(), with their line. */
export function extractSpecifiers(source: string): { specifier: string; line: number }[] {
  const { lineStarts, specifiers } = scanSource(source);
  return specifiers
    .sort((a, b) => a.offset - b.offset)
    .map((s) => ({ specifier: s.value, line: lineOf(lineStarts, s.offset) }));
}

export function checkPluginSource(source: string): SourceViolation[] {
  const { code, lineStarts, specifiers, computed, typeOnlyRanges } = scanSource(source);
  const found: { offset: number; violation: Omit<SourceViolation, "line"> }[] = [];

  for (const s of specifiers) {
    const violation = checkSpecifier(s.value);
    if (violation === null) continue;
    if (violation.rule === "builtin" && s.typeOnly) continue;
    found.push({ offset: s.offset, violation });
  }

  for (const c of computed) {
    found.push({
      offset: c.offset,
      violation: { rule: "computed-specifier", detail: `${c.keyword}(...)` },
    });
  }

  // Banned identifiers.
  for (const m of code.matchAll(BANNED_IDENTIFIER_PATTERN)) {
    const offset = m.index;
    if (typeOnlyRanges.some((r) => offset >= r.start && offset < r.end)) continue;
    found.push({ offset, violation: { rule: "identifier", detail: m[0] } });
  }

  return found
    .sort((a, b) => a.offset - b.offset)
    .map(({ offset, violation }) => ({ line: lineOf(lineStarts, offset), ...violation }));
}
