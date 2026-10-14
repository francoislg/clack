## RENAMED Requirements

- FROM: `### Requirement: Casual Posts Engage Their Thread With High Attention`
- TO: `### Requirement: Casual Posts Engage Their Thread By Origin`

## MODIFIED Requirements

### Requirement: Casual Posts Engage Their Thread By Origin

The casual-talk chatter prompt SHALL instruct Claude to set `attention_level` explicitly on EVERY `deliver_to` entry — never omitted — chosen by a destination decision rule rather than a constant:

- **Opening a fresh top-level thread** (no `thread_ts` on the entry): `attention_level: "high"` — replies to the plugin's own post deserve real-time answers, and a fire-and-forget opener is always wrong for casual chatter.
- **Joining an existing thread** (`thread_ts` present): choose `"off"` (a pure parting comment expecting no follow-up) or `"low"` (willing to answer people who address the bot directly) — never higher. The instruction SHALL state that the server clamps joined-thread seeds to `"low"` regardless, so requesting a higher level is a wasted instruction, and that `"low"` still answers direct address and clear follow-ups.

When the plugin does not supply an attention level on a delivery, the default `"off"` SHALL apply (no engagement) — attention is plugin-provided per delivery, not a structural config default.

#### Scenario: Casual opener thread engagement

- **WHEN** the casual-talk run delivers a fresh top-level opener via `deliver_to` (no `thread_ts`)
- **THEN** the entry carries `attention_level: "high"`
- **AND** the destination thread is seeded as an engaged session at `"high"` (per `submit-response-deliver-to` + `engaged-thread-registration`)

#### Scenario: Casual thread join engages at most low

- **WHEN** the casual-talk run delivers a reply into an existing human thread via `deliver_to` (`thread_ts` present)
- **THEN** the entry carries `attention_level: "off"` or `"low"` per the prompt's decision rule
- **AND** the seeded session (when non-`"off"`) has `attentionLevel: "low"`

#### Scenario: A human reply to a casual thread is answered

- **GIVEN** a casual-talk post engaged its thread (high on its own opener, low on a join)
- **WHEN** a human replies in that thread
- **THEN** the thread auto-respond path resolves the seeded session and Clack may respond (subject to the attention-rung pre-analysis gate — at `"low"`, direct address and clear follow-ups respond; side chatter does not)

### Requirement: Engagement Topic (`casual-talk:engagement`)

The plugin SHALL register an on-demand server named `engagement` (`sdk.registerMcpServer("engagement", { autoload: false, description })`) with NO tools bound, and SHALL bind the engagement instructions to it via the handle's `addTopicInstruction("user", ...)` — making `casual-talk:engagement` an attachable instructions-only catalog entry whose content is static (non-config-derived) guidance.

#### Scenario: Engagement content covers triage, reacting, and posting

- **WHEN** the engagement topic content is registered
- **THEN** it carries the channel triage mechanics (`fetch_channel_messages` overview semantics, freshness-by-last-reply, human-leaf/no-pile-on guard, join signals)
- **AND** the reacting guidance (reactable bar, `find_emoji`, existing-reaction preference, volume judgment)
- **AND** the posting and termination mechanics (single `deliver_to` entry, the mandatory-explicit `attention_level` decision rule — opened → `"high"`, joined → `"off"`/`"low"` and never higher — and mandatory `default_delivery_mode: "invisible"`, destination picking, react-only vs post termination)

#### Scenario: Persona constraints stay in the persona topic

- **WHEN** the engagement topic content is registered
- **THEN** it does not restate the persona constraints, which live in the pre-attached `casual-talk` persona topic (loaded on every fire)
- **AND** it carries only the reaction-scoped extension of the persona's never-reveal rule

#### Scenario: Config-derived content stays in the prompt

- **WHEN** the engagement topic and the cron prompt are assembled
- **THEN** config-derived content (channels, fallback topics, die, skip variant) does not appear in the topic
- **AND** it stays in the reconcile-time prompt so config hot-reload keeps working

#### Scenario: Skip strictness lives in the prompt variant

- **WHEN** the engagement topic and the cron prompt are assembled
- **THEN** the topic carries the GENERIC termination mechanics (react-only → `skip_response`; post → single `deliver_to`)
- **AND** the skip-STRICTNESS decision rule (how reluctant to skip a hit, which depends on whether fallback topics are configured) lives ONLY in the prompt's config-dependent variant, and the topic defers to it by reference

#### Scenario: Admins override the engagement content

- **WHEN** an admin places override content at the standard plugin-topic override path (`data/configuration/user/topics/casual-talk:engagement/`)
- **THEN** that content overrides the shipped engagement content

#### Scenario: Attach resolves instructions-only

- **GIVEN** the plugin is loaded
- **WHEN** Claude calls `attach_integration("casual-talk:engagement")`
- **THEN** the attach succeeds with the `instructions_only` outcome (no MCP server config, no tools)
- **AND** the tool result contains the engagement instructions (triage, reacting incl. lore index + observe-and-distill, posting/termination — persona constraints stay in the pre-attached persona topic)

#### Scenario: Topic content is static

- **WHEN** the engagement topic content is registered at plugin load
- **THEN** it contains no channel IDs, no fallback-topic lists, and no die value
- **AND** a config edit (channels/topics/rate) requires no soft restart for the topic to stay correct

#### Scenario: Termination contract lives in one place

- **WHEN** the engagement content and the cron prompt are both assembled
- **THEN** the full termination mechanics (react-only → `skip_response`; post → single `deliver_to`, no `skip_response`; the `attention_level` decision rule and `default_delivery_mode` mandate) appear ONLY in the engagement topic
- **AND** the cron prompt references the loaded instructions rather than restating them

#### Scenario: Lore index read once per run

- **WHEN** the engagement topic content is registered
- **THEN** it instructs Claude to call `find_emoji` with `lore_only: true` once per run before reacting
- **AND** to choose reactions by semantic match against the lore index

#### Scenario: Lore index query and fallback

- **WHEN** the engagement topic content is registered
- **THEN** the lore index call it instructs is `find_emoji` with `query: "*"` and `lore_only: true`
- **AND** it directs Claude to fall back to name search / standard emojis when nothing in the lore index fits

#### Scenario: Lore steps are best-effort

- **WHEN** the engagement topic content is registered
- **THEN** it states that a failed or empty lore lookup/capture does not abort the run
- **AND** directs Claude to fall back to name search or a standard emoji
- **AND** to proceed to its normal react-or-post termination

#### Scenario: Observe-and-distill writes observed lore

- **WHEN** the engagement topic content is registered
- **THEN** it instructs Claude to record uncaptured custom-emoji usage via `describe_emoji` with `source: "observed"`, a paraphrased example, and the message permalink
- **AND** to surface (not overwrite) contradictions with `taught` lore

#### Scenario: Observe-and-distill trigger and anonymity

- **WHEN** a custom emoji seen during channel triage shows a clear usage pattern the lore store does not capture — or contradicts
- **THEN** the engagement content directs Claude to call `describe_emoji` with `source: "observed"`
- **AND** the example is paraphrased — never a verbatim quote, never naming the reactor
