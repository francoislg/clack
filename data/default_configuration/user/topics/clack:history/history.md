## Session and Memory History

Tools for looking back at Clack's own past work.

- **Changes:** `find_sessions` lists resumable change sessions — check it before proposing a new change. `find_changes` lists changes in progress right now. `resolve_review_thread` resolves a PR review thread (`PRRT_…` id) once its feedback is addressed.
- **Conversations:** `find_session_transcript` fetches a session's full transcript by id, after `find_recent_interactions` surfaces it. `get_conversation_stats` gives playful usage statistics — counts and superlatives only, never conversation content.
- **Memory archive:** `archive` turns a resolved memory entry into a lean note (use it instead of `forget` when the outcome is worth keeping). `get_archived` looks up an archived entry by its exact id — check it before treating a re-discovered item as new work. `prune_archive` drops archived records past retention; call it as the last step of the daily memory review.
