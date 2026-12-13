---
"helmor": patch
---

Local models now keep large command output and file reads from flooding their context window: long command output is cut to a preview with the full text saved to a file, and file reads are capped to fit the model's memory.
