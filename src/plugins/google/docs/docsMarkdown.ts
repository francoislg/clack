import type {
  DocsList,
  DocsTab,
  InlineObject,
  Paragraph,
  ParagraphElement,
  StructuralElement,
  Table,
  TextStyle,
} from "./docsSchema.js";

export interface RenderedHeading {
  level: number;
  text: string;
  start: number;
  end: number;
}

export interface RenderedTab {
  id: string;
  path: string;
  markdown: string;
  headings: RenderedHeading[];
}

interface TabContext {
  lists: Record<string, DocsList>;
  inlineObjects: Record<string, InlineObject>;
}

interface Block {
  markdown: string;
  listItem: boolean;
  heading?: { level: number; text: string };
}

interface InlineOptions {
  styles: boolean;
  escapeLeading: boolean;
}

const HEADING_LEVELS: Record<string, number> = {
  TITLE: 1,
  SUBTITLE: 2,
  HEADING_1: 1,
  HEADING_2: 2,
  HEADING_3: 3,
  HEADING_4: 4,
  HEADING_5: 5,
  HEADING_6: 6,
};

const UNORDERED_GLYPH_TYPES = new Set(["GLYPH_TYPE_UNSPECIFIED", "NONE"]);

function escapeText(text: string): string {
  return text.replace(/[\\`*_[\]]/g, (char) => `\\${char}`);
}

function escapeLeadingMarker(text: string): string {
  if (/^[#>+-]/.test(text)) return `\\${text}`;
  return text.replace(/^(\d+)\./, "$1\\.");
}

function wrapStyle(core: string, style: TextStyle | undefined, styles: boolean): string {
  const bold = styles && style?.bold === true;
  const italic = styles && style?.italic === true;
  const styled =
    bold && italic ? `**_${core}_**` : bold ? `**${core}**` : italic ? `_${core}_` : core;
  const url = style?.link?.url;
  return url ? `[${styled}](${url})` : styled;
}

function renderRun(text: string, style: TextStyle | undefined, options: InlineOptions): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  const lead = match?.[1] ?? "";
  const core = match?.[2] ?? "";
  const trail = match?.[3] ?? "";
  if (core === "") return text;
  const escaped = escapeText(core);
  const body = options.escapeLeading ? escapeLeadingMarker(escaped) : escaped;
  return `${lead}${wrapStyle(body, style, options.styles)}${trail}`;
}

function renderImage(inlineObjectId: string | undefined, ctx: TabContext): string {
  const embedded =
    inlineObjectId === undefined
      ? undefined
      : ctx.inlineObjects[inlineObjectId]?.inlineObjectProperties?.embeddedObject;
  const label = embedded?.description ?? embedded?.title;
  return label ? `[image: ${escapeText(label)}]` : "[image]";
}

function runText(element: ParagraphElement): string {
  return (element.textRun?.content ?? "").replaceAll("\u000b", " ").replaceAll("\n", "");
}

function plainText(paragraph: Paragraph): string {
  return (paragraph.elements ?? []).map(runText).join("");
}

function hasInlineObject(paragraph: Paragraph): boolean {
  return (paragraph.elements ?? []).some((element) => element.inlineObjectElement !== undefined);
}

function hasHorizontalRule(paragraph: Paragraph): boolean {
  return (paragraph.elements ?? []).some((element) => element.horizontalRule !== undefined);
}

function renderInline(paragraph: Paragraph, ctx: TabContext, options: InlineOptions): string {
  let output = "";
  for (const element of paragraph.elements ?? []) {
    if (element.textRun) {
      const text = runText(element);
      output += renderRun(text, element.textRun.textStyle, {
        ...options,
        escapeLeading: options.escapeLeading && output.trim() === "",
      });
    } else if (element.inlineObjectElement) {
      output += renderImage(element.inlineObjectElement.inlineObjectId, ctx);
    }
  }
  return output;
}

function isOrderedList(paragraph: Paragraph, ctx: TabContext): boolean {
  const listId = paragraph.bullet?.listId;
  if (listId === undefined) return false;
  const level = paragraph.bullet?.nestingLevel ?? 0;
  const glyphType = ctx.lists[listId]?.listProperties?.nestingLevels?.[level]?.glyphType;
  return glyphType !== undefined && !UNORDERED_GLYPH_TYPES.has(glyphType);
}

function renderListItem(paragraph: Paragraph, ctx: TabContext): Block {
  const indent = "    ".repeat(paragraph.bullet?.nestingLevel ?? 0);
  const marker = isOrderedList(paragraph, ctx) ? "1. " : "- ";
  const text = renderInline(paragraph, ctx, { styles: true, escapeLeading: true }).trim();
  return { markdown: `${indent}${marker}${text}`, listItem: true };
}

function renderHeading(paragraph: Paragraph, level: number, ctx: TabContext): Block {
  const text = renderInline(paragraph, ctx, { styles: false, escapeLeading: false }).trim();
  return {
    markdown: `${"#".repeat(level)} ${text}`,
    listItem: false,
    heading: { level, text: plainText(paragraph).trim() },
  };
}

function renderParagraph(paragraph: Paragraph, ctx: TabContext): Block | null {
  const empty = plainText(paragraph).trim() === "" && !hasInlineObject(paragraph);
  if (empty) {
    return hasHorizontalRule(paragraph) ? { markdown: "---", listItem: false } : null;
  }
  if (paragraph.bullet) return renderListItem(paragraph, ctx);
  const level = HEADING_LEVELS[paragraph.paragraphStyle?.namedStyleType ?? ""];
  if (level !== undefined) return renderHeading(paragraph, level, ctx);
  const text = renderInline(paragraph, ctx, { styles: true, escapeLeading: true }).trim();
  return { markdown: text, listItem: false };
}

function renderCell(content: readonly StructuralElement[], ctx: TabContext): string {
  return content
    .flatMap((element) => (element.paragraph ? [element.paragraph] : []))
    .map((paragraph) => renderInline(paragraph, ctx, { styles: true, escapeLeading: false }).trim())
    .filter((text) => text !== "")
    .join(" ")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ");
}

function renderTable(table: Table, ctx: TabContext): Block | null {
  const rows = (table.tableRows ?? []).map((row) =>
    (row.tableCells ?? []).map((cell) => renderCell(cell.content ?? [], ctx)),
  );
  const [first, ...rest] = rows;
  if (first === undefined) return null;
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  const separator = line(first.map(() => "---"));
  return { markdown: [line(first), separator, ...rest.map(line)].join("\n"), listItem: false };
}

function renderElement(element: StructuralElement, ctx: TabContext): Block | null {
  if (element.paragraph) return renderParagraph(element.paragraph, ctx);
  if (element.table) return renderTable(element.table, ctx);
  return null;
}

function joinBlocks(blocks: readonly Block[]): {
  markdown: string;
  starts: { block: Block; start: number }[];
} {
  let markdown = "";
  const starts: { block: Block; start: number }[] = [];
  blocks.forEach((block, index) => {
    if (index > 0) {
      const previous = blocks[index - 1];
      markdown += previous?.listItem && block.listItem ? "\n" : "\n\n";
    }
    starts.push({ block, start: markdown.length });
    markdown += block.markdown;
  });
  return { markdown, starts };
}

function collectHeadings(
  starts: readonly { block: Block; start: number }[],
  length: number,
): RenderedHeading[] {
  const headings = starts.flatMap(({ block, start }) =>
    block.heading ? [{ level: block.heading.level, text: block.heading.text, start }] : [],
  );
  return headings.map((heading, index) => {
    const next = headings.slice(index + 1).find((later) => later.level <= heading.level);
    return { ...heading, end: next?.start ?? length };
  });
}

function renderTab(tab: DocsTab, path: string): RenderedTab {
  const documentTab = tab.documentTab;
  const ctx: TabContext = {
    lists: documentTab?.lists ?? {},
    inlineObjects: documentTab?.inlineObjects ?? {},
  };
  const blocks = (documentTab?.body?.content ?? []).flatMap((element) => {
    const block = renderElement(element, ctx);
    return block ? [block] : [];
  });
  const { markdown, starts } = joinBlocks(blocks);
  return {
    id: tab.tabProperties?.tabId ?? "",
    path,
    markdown,
    headings: collectHeadings(starts, markdown.length),
  };
}

function walkTabs(tabs: readonly DocsTab[], ancestors: readonly string[]): RenderedTab[] {
  return tabs.flatMap((tab) => {
    const titles = [...ancestors, tab.tabProperties?.title || "Untitled tab"];
    return [renderTab(tab, titles.join(" / ")), ...walkTabs(tab.childTabs ?? [], titles)];
  });
}

/** Renders every tab of a Google Doc, depth-first, as Markdown with its heading ranges. */
export function renderTabs(tabs: readonly DocsTab[]): RenderedTab[] {
  return walkTabs(tabs, []);
}

const demote = (markdown: string): string =>
  markdown
    .split("\n")
    .map((line) => (/^#{1,5} /.test(line) ? `#${line}` : line))
    .join("\n");

export function renderWholeDoc(tabs: readonly RenderedTab[]): string {
  const [only] = tabs;
  if (tabs.length === 1 && only) return only.markdown;
  return tabs
    .map((tab) =>
      tab.markdown === "" ? `# ${tab.path}` : `# ${tab.path}\n\n${demote(tab.markdown)}`,
    )
    .join("\n\n");
}
