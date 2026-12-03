# Source structure

A directory map of `src/`. The root `CLAUDE.md` holds the summary; this file holds the detail.

## Source Structure

```
src/
├── index.ts              # Entry point and startup sequence
├── config.ts             # Config loading, validation, paths
├── claude/               # Claude Agent SDK integration
│   └── promptBuilder.ts  # System prompt assembly and template variable interpolation
├── mcp.ts                # MCP server config, GitHub MCP auto-config
├── sessions.ts           # Session lifecycle and persistence
├── repositories.ts       # Git clone/pull/sync
├── worktrees.ts          # Git worktree management
├── github.ts             # GitHub App auth, Octokit
├── roles.ts              # User role system
├── permissions.ts        # Permission checks
├── repoAccess.ts         # Per-repo access control
├── instructions.ts       # Instruction file loading
├── configurationFiles.ts # Configuration file management
├── userPreferences.ts    # User preference storage
├── logger.ts             # Logging
├── slack/                # Slack-specific layer
│   ├── app.ts            # Bolt app setup, handler registration
│   ├── blocks.ts         # Block Kit builders
│   ├── dmResponse.ts     # DM-first reaction response handling
│   ├── homeTab.ts        # Home Tab rendering
│   ├── messagesApi.ts    # Slack messages API helpers
│   ├── state.ts          # Session state management
│   ├── userCache.ts      # Individual user info cache
│   ├── usersCache.ts     # Workspace user list cache (find_user tool)
│   └── handlers/         # One file per Slack action/event
├── tools/                # Internal MCP tool server for Claude
│   ├── server.ts         # Tool assembly and gating
│   ├── types.ts          # Tool type definitions
│   ├── context.ts        # Tool context builders
│   ├── query/            # Read-only tools (list_repositories, find_sessions, etc.)
│   ├── actions/          # Intent-staging tools (propose_change, etc.)
│   ├── presentation/     # submit_response
│   └── worker/           # Changes Workflow tools (git_push, ensure_pr, etc.)
├── plugins/              # Plugin directories ONLY (trivia, idler, casual-talk, …) + CLAUDE.md hard rules
├── plugins-sdk/          # Plugin-facing SDK — top-level files are the ONLY thing plugins may import
│   ├── sdk.ts            # Façade: ClackSdk types + every pure helper (import-time light)
│   ├── testHelpers.ts    # Test-only surface (parseToolResult, createClackSdk, …)
│   ├── toolResults.ts    # Leaf: textResult/errorResult envelopes (core delegates here)
│   ├── zodResult.ts      # Leaf: Result<T> + zodErrorToResult
│   ├── imageSearchResult.ts # Leaf: image-search plugin contract
│   └── internal/         # SDK implementation (factory, cron, messaging, users, memory) — never plugin-importable
├── plugins-core/         # Core-facing plugin loader (registry.ts, state.ts) + pluginBoundary.guard.test.ts
├── codeChannels/         # Slack code channels: registry, open/run/archive, views, front route, action listener
├── changes/              # Changes Workflow orchestration
│   ├── workflow.ts       # Change lifecycle
│   ├── execution.ts      # Worker-mode Claude execution
│   ├── detection.ts      # Change request detection
│   ├── monitor.ts        # Background PR status monitor + idle-release sweep
│   ├── pr.ts             # PR template resolution
│   ├── persistence.ts    # Change session persistence
│   ├── restore.ts        # Session restoration after restart
│   ├── askClaudeWorktree.ts # Claude invocation in worktree
│   └── types.ts          # Change types
├── workers/              # Worker-pool implementation (used by changes/)
│   ├── types.ts          # WorkerPool interface, Worker record, queue entry
│   ├── index.ts          # Factory, singleton accessor, boot init + helpers
│   ├── disposablePool.ts # Per-branch disposable model (default)
│   ├── reusablePool.ts   # Long-lived worker-N folders with queueing
│   ├── persistence.ts    # workers.json + sidecar I/O + disk reconciliation
│   ├── branchSwitch.ts   # git checkout + dirty-quarantine on switch
│   ├── quarantine.ts     # Dirty-file detection, sidecar I/O, ignore globs
│   ├── setupVersion.ts   # Hash of worktree_setup_instructions.md
│   ├── errors.ts         # PoolExhausted, DirtyWorkerQuarantined, etc.
│   └── quarantineNotifier.ts # Owner DM on quarantine
├── queue/                # Shared wait queue (worker and tester-slot waits)
│   ├── waitQueue.ts      # Keyed FIFO with cancellable entries
│   └── dropQueued.ts     # Shutdown: cancel every queued entry and edit its notice
└── migrations/           # Data migration system
    ├── boot.ts           # Blocking migration runner
    ├── engine.ts         # Claude-powered migration engine
    └── 001-*.ts … 005-*  # Individual migrations
```
