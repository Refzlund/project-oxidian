---
"@oxidian/protocol": patch
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

A vault the phone app downloads before Obsidian opens it is taken as already synced when Oxidian joins with that vault's join code: files changed, moved or deleted elsewhere meanwhile are updated, moved or deleted on the phone, rather than copied or uploaded again. To match the list the phone app writes, Oxidian keeps a fingerprint of the join code it joined with (never the code itself).
