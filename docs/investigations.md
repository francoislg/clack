# Split investigations

The root `CLAUDE.md` holds the summary; this file holds the detail.

## Split investigations

Optional feature gated by `config.investigations = { enabled, emoji }` (fail-fast zod, `emoji` default `"mag"` / 🔍, fully inert when disabled). A **split investigation** is a conversation re-home primitive that spins a question or discussion off a thread or DM into a dedicated **main surface** (an admin-configured investigations channel, or a DM with the requester) while following one or more origin threads read-only. Clack writes only to the main surface; followed threads are inputs, never outputs, except a one-time bootstrap breadcrumb.

The investigations channel is persisted in `data/state/investigations.json` (graceful zod), NOT in config — the same split as auto-respond, allowing admins to pick the channel from the Home Tab.

Three entry points funnel through `bootstrapInvestigation` (create main surface → follow origin → immediate first round over full origin history → breadcrumb): (1) the investigate emoji reaction on any message, (2) the `start_investigation` tool ("investigate on the side"), and (3) DM/channel relocation via `startInvestigationFrom`.

Two follow modes per origin thread: **`followAndInteract`** (each new side-thread message runs a subject-keyed pre-analysis classifier; a `respond` verdict drives a round) and **`follow`** (piggyback: `pendingCount` accrues, surfaced next round). Event-driven with no polling — a message-event tee matches the open-investigations index by `(channel, threadTs)` and is non-destructive (auto-respond/mentions unaffected). A per-thread `lastInjectedTs` cursor + drain-on-every-round makes downtime lossless; a boot reconciliation pass (`onDelayedBoot`) re-fires pending `followAndInteract` threads.

Session state: `SessionContext.followedThreads[]` is the source of truth for cursors/pending; the state file holds a routing projection. Role-gated tools (all roles, enabled-gated): `start_investigation`, `follow_thread`, `unfollow_thread`, `list_followed_threads`, `close_investigation`. Home Tab has an admin-gated **Investigations** section for channel picker and open investigation list with Close buttons.

**Enabling requires re-uploading the manifest** — the conditional bot events `message.channels`/`message.groups` are added only when enabled; no scope is added. Clack never joins a channel on its own: when it isn't a member of the origin channel (DMs and group DMs count as members), the bootstrap refuses and the requester is told to invite it — the 🔍 reaction via an ephemeral, `start_investigation` and `follow_thread` via their tool result. Code lives in `src/investigations/` (types, state, drain, deliveryContext, engine) with thin Slack adapters.
