---
"helmor": patch
---

Reduce memory use when switching among many sessions.

- Release eligible Codex processes after 15 minutes of inactivity and resume the conversation on the next message.
- Keep fewer inactive conversations and hidden terminal views in memory, and release finished script output when a workspace is archived or deleted.
