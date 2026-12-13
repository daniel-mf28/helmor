---
"helmor": patch
---

Local models now keep large command output and file reads from flooding their small context window: oversized results are cut to a preview, with the full output saved to a file the model can read on demand.
