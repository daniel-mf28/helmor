---
"helmor": minor
---

Local models now free their memory when idle, come back quickly, and stay out of the way of your chats:
- Unload when idle (Never / 2 / 5 / 10 / 30 minutes, default 5): the model's memory is released after it sits unused and reloads on the next message; a running local chat is never unloaded or restarted mid-turn.
- Optional "keep chat state on disk" setting (off by default): a chat's model state is saved when Local LLM is turned off, Helmor quits, the model is about to unload or another chat takes over, so reopening a long local chat takes seconds instead of minutes. Capped at 4 GB, never leaves less than 10 GB free, and removed when the chat is closed, archived or deleted.
- Local chats show "Reading the conversation…" progress while the model reads a long chat, and ⌘L turns Local LLM on or off (focus chat input moved to ⌘⌥L).
- Local LLM settings save reliably: the custom model path is checked before it is saved, the context size no longer reverts, each toggle saves on its own, and failed saves are shown instead of ignored.
- The status now tells loading, sleeping, ready and error apart, shows the context the running model actually allocated, and the memory estimate no longer treats the model file as locked memory.
- A new local chat or a switch between local chats re-reads far less of the prompt, and background title requests no longer push a local chat out of the model.
