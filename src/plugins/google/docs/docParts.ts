import type { RenderedHeading, RenderedTab } from "./docsMarkdown.js";

export const PAGE_CHARS = 50_000;
export const MAX_OUTLINE_HEADINGS = 300;
const MAX_LISTED_HEADINGS = 50;

export type PartResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** The `tab` query parameter of a Docs link (e.g. `...?tab=t.abc123`), or null. */
export function parseDocTab(doc: string): string | null {
  let url: URL;
  try {
    url = new URL(doc.trim());
  } catch {
    return null;
  }
  const tab = url.searchParams.get("tab");
  return tab ? tab : null;
}

export interface SelectedPart {
  tab: RenderedTab;
  section?: RenderedHeading;
  markdown: string;
}

const normalize = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, " ");

const tabLabel = (tab: RenderedTab): string => `${tab.path} (${tab.id})`;

const lastSegment = (path: string): string => {
  const parts = path.split(" / ");
  return parts[parts.length - 1] ?? path;
};

function findTab(tabs: readonly RenderedTab[], query: string): PartResult<RenderedTab> {
  const byId = tabs.find((tab) => tab.id === query);
  if (byId) return { ok: true, value: byId };
  const wanted = normalize(query);
  const matches = tabs.filter(
    (tab) => normalize(tab.path) === wanted || normalize(lastSegment(tab.path)) === wanted,
  );
  const [only] = matches;
  if (matches.length === 1 && only) return { ok: true, value: only };
  if (matches.length === 0) {
    return { ok: false, error: `No tab "${query}". Tabs: ${tabs.map(tabLabel).join(", ")}` };
  }
  return {
    ok: false,
    error: `Tab "${query}" matches several tabs: ${matches.map(tabLabel).join(", ")}. Pass the full path or the tab id.`,
  };
}

interface HeadingRef {
  tab: RenderedTab;
  heading: RenderedHeading;
}

const headingLabel = (ref: HeadingRef): string => `${ref.tab.path} › ${ref.heading.text}`;

function findSection(
  tabs: readonly RenderedTab[],
  query: string,
  selectedTab: RenderedTab | undefined,
): PartResult<HeadingRef> {
  const refs: HeadingRef[] = tabs.flatMap((tab) =>
    tab.headings.map((heading) => ({ tab, heading })),
  );
  const wanted = normalize(query);
  const exact = refs.filter((ref) => normalize(ref.heading.text) === wanted);
  const matches =
    exact.length > 0 ? exact : refs.filter((ref) => normalize(ref.heading.text).startsWith(wanted));
  const [only] = matches;
  if (matches.length === 1 && only) return { ok: true, value: only };
  if (matches.length === 0) {
    const listed = refs.slice(0, MAX_LISTED_HEADINGS);
    const error = selectedTab
      ? `No section "${query}" in tab "${selectedTab.path}". Headings: ${listed.map((ref) => ref.heading.text).join(", ")}`
      : `No section "${query}". Headings: ${listed.map(headingLabel).join(", ")}`;
    return { ok: false, error };
  }
  if (selectedTab) {
    const listed = matches.map((ref) => `${ref.heading.text} (offset ${ref.heading.start})`);
    return {
      ok: false,
      error: `Section "${query}" matches several headings in tab "${selectedTab.path}": ${listed.join(", ")}. Use a more exact heading, or read the tab from one of these offsets.`,
    };
  }
  return {
    ok: false,
    error: `Section "${query}" matches several headings: ${matches.map(headingLabel).join(", ")}. Add tab, or use a more exact heading.`,
  };
}

export function selectPart(
  tabs: readonly RenderedTab[],
  query: { tab?: string; section?: string },
): PartResult<SelectedPart> {
  if (query.tab === undefined && query.section === undefined) {
    return { ok: false, error: "Select a tab or a section." };
  }
  let selectedTab: RenderedTab | undefined;
  if (query.tab !== undefined) {
    const found = findTab(tabs, query.tab);
    if (!found.ok) return found;
    selectedTab = found.value;
  }
  if (query.section === undefined) {
    if (!selectedTab) return { ok: false, error: "Select a tab or a section." };
    return { ok: true, value: { tab: selectedTab, markdown: selectedTab.markdown } };
  }
  const found = findSection(selectedTab ? [selectedTab] : tabs, query.section, selectedTab);
  if (!found.ok) return found;
  const { tab, heading } = found.value;
  return {
    ok: true,
    value: { tab, section: heading, markdown: tab.markdown.slice(heading.start, heading.end) },
  };
}

export interface Page {
  markdown: string;
  offset: number;
  nextOffset?: number;
  totalChars: number;
}

export function pageOf(markdown: string, offset: number): PartResult<Page> {
  const totalChars = markdown.length;
  if (offset > totalChars || (offset === totalChars && totalChars > 0)) {
    return {
      ok: false,
      error: `Offset ${offset} is past the end of this part (${totalChars} characters).`,
    };
  }
  if (offset + PAGE_CHARS >= totalChars) {
    return { ok: true, value: { markdown: markdown.slice(offset), offset, totalChars } };
  }
  const limit = offset + PAGE_CHARS;
  const cut = markdown.lastIndexOf("\n", limit - 1);
  const end = cut > offset ? cut + 1 : limit;
  return {
    ok: true,
    value: { markdown: markdown.slice(offset, end), offset, nextOffset: end, totalChars },
  };
}

export interface OutlineHeading {
  level: number;
  text: string;
  chars: number;
}

export interface OutlineTab {
  tab: string;
  id: string;
  chars: number;
  headings: OutlineHeading[];
}

export function buildOutline(tabs: readonly RenderedTab[]): {
  outline: OutlineTab[];
  note?: string;
} {
  let listed = 0;
  let total = 0;
  const outline = tabs.map((tab): OutlineTab => {
    const headings: OutlineHeading[] = [];
    for (const heading of tab.headings) {
      total += 1;
      if (listed < MAX_OUTLINE_HEADINGS) {
        listed += 1;
        headings.push({
          level: heading.level,
          text: heading.text,
          chars: heading.end - heading.start,
        });
      }
    }
    return { tab: tab.path, id: tab.id, chars: tab.markdown.length, headings };
  });
  if (total > listed) {
    return {
      outline,
      note: `Outline lists the first ${MAX_OUTLINE_HEADINGS} of ${total} headings.`,
    };
  }
  return { outline };
}
