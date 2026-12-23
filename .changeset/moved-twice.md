---
"@oxidian/sync-client": patch
"@oxidian/cli": patch
---

The program an agent runs: a file that was deleted in the vault, and that the agent moved twice in the same moment, is recognised at its last place too. It was held back there as a new file until somebody looked at it.
