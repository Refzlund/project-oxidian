---
"@oxidian/server": patch
"@oxidian/protocol": patch
"@oxidian/sync-client": patch
"@oxidian/cli": patch
---

A folder can hold exact files, never merged or edited live; an agent's machine can claim a folder so no other agent writes there; and lanes keep an agent's changes to a folder apart until they're merged, file by file, or discarded. A lane's copy is never more open than its original, to anyone invited or any agent made later too, and nothing is merged over or discarded that nobody looked at.
