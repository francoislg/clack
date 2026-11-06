import type { CardBlock, ContainerBlock, KnownBlock } from "@slack/types";
import { CONTAINER_MAX_CHILDREN, toRichTextWithEmoji } from "../../../../plugins-sdk/sdk.js";
import type { QuestionLayout } from "../../core/configTypes.js";
import { triviaLogger as logger } from "../../core/pluginLogger.js";
import type { TriviaQuestion } from "../../core/types.js";

/**
 * Question message layout, applied at render time. Stored `postedBlocks` stay in card form;
 * `renderQuestionMessage` turns them into the layout the question was stamped with.
 */

export interface QuestionMessageExtras {
  /** Blocks that belong to the question (rendered inside the container in container layout). */
  inside?: readonly KnownBlock[];
  /** Blocks rendered after the question in every layout. */
  below?: readonly KnownBlock[];
}

type ContainerChild = ContainerBlock["child_blocks"][number];

const CONTAINER_CHILD_TYPES: ReadonlySet<string> = new Set<ContainerChild["type"]>([
  "actions",
  "context",
  "divider",
  "file",
  "header",
  "image",
  "input",
  "rich_text",
  "section",
  "table",
  "video",
]);

function isContainerChild(block: KnownBlock): block is ContainerChild {
  return CONTAINER_CHILD_TYPES.has(block.type);
}

function isCardBlock(block: KnownBlock): block is CardBlock {
  return block.type === "card";
}

type RenderedQuestion = Pick<TriviaQuestion, "id" | "questionLayout" | "media">;

/**
 * Points every image block that references a Slack file at the question's `media.url`, keeping
 * its `alt_text`, `title` and `block_id`. A Slack file uploaded without a channel doesn't render
 * for channel members, so a card stored with one shows its upstream image instead.
 */
function withUpstreamImages(
  question: RenderedQuestion,
  blocks: readonly KnownBlock[],
): readonly KnownBlock[] {
  const url = question.media?.url;
  if (url === undefined) return blocks;
  return blocks.map((block) =>
    block.type === "image" && "slack_file" in block
      ? {
          type: "image",
          image_url: url,
          alt_text: block.alt_text,
          ...(block.title ? { title: block.title } : {}),
          ...(block.block_id ? { block_id: block.block_id } : {}),
        }
      : block,
  );
}

export function renderQuestionMessage(
  question: RenderedQuestion,
  base: readonly KnownBlock[],
  extras: QuestionMessageExtras = {},
): KnownBlock[] {
  return layOutQuestionMessage(question, base, extras).blocks;
}

/** Renders the question message and reports the layout it produced (`"card"` on every fallback). */
export function layOutQuestionMessage(
  question: RenderedQuestion,
  storedBase: readonly KnownBlock[],
  extras: QuestionMessageExtras = {},
): { blocks: KnownBlock[]; layout: QuestionLayout } {
  const base = withUpstreamImages(question, storedBase);
  const inside = extras.inside ?? [];
  const below = extras.below ?? [];
  const cardLayout = () => ({
    blocks: [...base, ...inside, ...below],
    layout: "card" as const,
  });
  if (question.questionLayout !== "container") return cardLayout();

  const fallBack = (reason: string) => {
    logger.warn(
      `[trivia] question ${question.id}: rendering card layout instead of container (${reason})`,
    );
    return cardLayout();
  };

  const cardIndex = base.findIndex(isCardBlock);
  const card = base[cardIndex];
  if (card === undefined || !isCardBlock(card)) return fallBack("no card block");
  if (!card.title) return fallBack("card has no title");

  const candidates: KnownBlock[] = [
    ...(card.body ? [{ type: "section" as const, text: card.body }] : []),
    ...base.slice(cardIndex + 1),
    ...inside,
  ];
  if (candidates.length === 0) return fallBack("container would have no child blocks");
  if (candidates.length > CONTAINER_MAX_CHILDREN) {
    return fallBack(
      `${candidates.length} child blocks exceed the container limit of ${CONTAINER_MAX_CHILDREN}`,
    );
  }
  const children: ContainerChild[] = [];
  for (const block of candidates) {
    if (!isContainerChild(block)) return fallBack(`a container cannot hold a ${block.type} block`);
    children.push(block);
  }

  const container: ContainerBlock = {
    type: "container",
    child_blocks: children,
    rich_text_title: toRichTextWithEmoji(card.title.text),
    ...(card.subtitle ? { subtitle: card.subtitle } : {}),
  };
  return { blocks: [...base.slice(0, cardIndex), container, ...below], layout: "container" };
}
