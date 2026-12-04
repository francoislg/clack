## Investigations

An investigation moves a question or discussion out of a thread into its own session — in the investigations channel or a DM with the requester — and follows the origin thread read-only.

- `start_investigation` picks the surface (`"channel"` or `"dm"`) and an origin thread (the current one by default), then runs the first analysis round. After it succeeds, always acknowledge in the origin thread with the investigation permalink. Relocating the current thread also disengages it.
- Inside an investigation session: `follow_thread` adds another thread (`"follow"` only collects its new messages for the next round; `"followAndInteract"` also triggers analysis on relevant activity), `unfollow_thread` stops following one, and `list_followed_threads` shows what is followed.
- `close_investigation` stops all following; the session and its history stay on disk.
