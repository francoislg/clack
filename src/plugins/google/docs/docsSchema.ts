import { z } from "zod";

/**
 * Permissive schemas for a Google Docs API `documents.get?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`
 * response. Every field is optional except `tabs`, and unknown keys are allowed
 * through, so element kinds the renderer does not handle never fail the parse.
 */

export const textStyleZod = z.object({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  link: z.object({ url: z.string().optional() }).optional(),
});

export type TextStyle = z.infer<typeof textStyleZod>;

export const paragraphElementZod = z.object({
  textRun: z
    .object({
      content: z.string().optional(),
      textStyle: textStyleZod.optional(),
    })
    .optional(),
  inlineObjectElement: z.object({ inlineObjectId: z.string().optional() }).optional(),
  horizontalRule: z.object({}).optional(),
});

export type ParagraphElement = z.infer<typeof paragraphElementZod>;

export interface Paragraph {
  elements?: ParagraphElement[];
  paragraphStyle?: { namedStyleType?: string };
  bullet?: { listId?: string; nestingLevel?: number };
}

export interface TableCell {
  content?: StructuralElement[];
}

export interface TableRow {
  tableCells?: TableCell[];
}

export interface Table {
  tableRows?: TableRow[];
}

export interface StructuralElement {
  paragraph?: Paragraph;
  table?: Table;
}

export const structuralElementZod: z.ZodType<StructuralElement> = z.lazy(() =>
  z.object({
    paragraph: z
      .object({
        elements: z.array(paragraphElementZod).optional(),
        paragraphStyle: z.object({ namedStyleType: z.string().optional() }).optional(),
        bullet: z
          .object({
            listId: z.string().optional(),
            nestingLevel: z.number().optional(),
          })
          .optional(),
      })
      .optional(),
    table: z
      .object({
        tableRows: z
          .array(
            z.object({
              tableCells: z
                .array(z.object({ content: z.array(structuralElementZod).optional() }))
                .optional(),
            }),
          )
          .optional(),
      })
      .optional(),
  }),
);

const listZod = z.object({
  listProperties: z
    .object({
      nestingLevels: z
        .array(
          z.object({
            glyphType: z.string().optional(),
            glyphSymbol: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

export type DocsList = z.infer<typeof listZod>;

const inlineObjectZod = z.object({
  inlineObjectProperties: z
    .object({
      embeddedObject: z
        .object({
          title: z.string().optional(),
          description: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

export type InlineObject = z.infer<typeof inlineObjectZod>;

export interface DocumentTab {
  body?: { content?: StructuralElement[] };
  lists?: Record<string, DocsList>;
  inlineObjects?: Record<string, InlineObject>;
}

export interface DocsTab {
  tabProperties?: { tabId?: string; title?: string };
  childTabs?: DocsTab[];
  documentTab?: DocumentTab;
}

export const docsTabZod: z.ZodType<DocsTab> = z.lazy(() =>
  z.object({
    tabProperties: z
      .object({
        tabId: z.string().optional(),
        title: z.string().optional(),
      })
      .optional(),
    childTabs: z.array(docsTabZod).optional(),
    documentTab: z
      .object({
        body: z.object({ content: z.array(structuralElementZod).optional() }).optional(),
        lists: z.record(z.string(), listZod).optional(),
        inlineObjects: z.record(z.string(), inlineObjectZod).optional(),
      })
      .optional(),
  }),
);

export const documentZod = z.object({
  tabs: z.array(docsTabZod),
});

export type DocsDocument = z.infer<typeof documentZod>;
