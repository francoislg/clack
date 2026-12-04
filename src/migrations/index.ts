import type { Migration } from "./types.js";
import { migration as m1 } from "./001-supports-changes-to-access.js";
import { migration as m2 } from "./002-instruction-updates.js";
import { migration as m3 } from "./003-auto-execute-instructions.js";
import { migration as m4 } from "./004-github-mcp-instructions.js";
import { migration as m5 } from "./005-pr-review-instructions.js";
import { migration as m6 } from "./006-remove-ephemeral-config.js";
import { migration as m7 } from "./007-send-to-thread-content-instructions.js";
import { migration as m8 } from "./008-cascade-config-split.js";
import { migration as m9 } from "./009-add-auto-respond-config.js";
import { migration as m10 } from "./010-rename-send-to-thread-to-post-to.js";
import { migration as m11 } from "./011-add-allow-scheduled-messages.js";
import { migration as m12 } from "./012-add-thread-auto-respond-max-age.js";
import { migration as m13 } from "./013-rename-plugins-to-skill-plugins.js";
import { migration as m14 } from "./014-cron-job-block-kit-prompts.js";
import { migration as m15 } from "./015-add-stop-reaction.js";
import { migration as m16 } from "./016-topic-subfolders.js";
import { migration as m17 } from "./017-split-topic-files.js";
import { migration as m18 } from "./018-lazy-skill-references.js";
import { migration as m19 } from "./019-trivia-games-migration.js";
import { migration as m20 } from "./020-system-actor-on-plugin-crons.js";
import { migration as m21 } from "./021-trivia-answers-format-rename.js";
import { migration as m22 } from "./022-trivia-config-to-plugin.js";
import { migration as m23 } from "./023-cron-config-namespace.js";
import { migration as m24 } from "./024-trivia-users-to-registry.js";
import { migration as m25 } from "./025-idler-ledger-to-memory.js";
import { migration as m26 } from "./026-cron-jobs-response-rendering-topic.js";
import { migration as m27 } from "./027-tool-loading-buckets.js";
import { migration as m28 } from "./028-topic-folder-plus-separator.js";

// Register migrations here in version order.
export const migrations: Migration[] = [
  m1,
  m2,
  m3,
  m4,
  m5,
  m6,
  m7,
  m8,
  m9,
  m10,
  m11,
  m12,
  m13,
  m14,
  m15,
  m16,
  m17,
  m18,
  m19,
  m20,
  m21,
  m22,
  m23,
  m24,
  m25,
  m26,
  m27,
  m28,
];
