---
"@oxidian/cli": patch
"@oxidian/server": patch
"@oxidian/sync-client": patch
"@oxidian/protocol": patch
---

`oxidian status --json` says as `closedToOthers` whether every folder that an access with Private files may write in is closed to everybody else. The server is asked each time, and it holds for that moment: you may open a folder at any time. It's left out when that isn't known, as with an older server.
