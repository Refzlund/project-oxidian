---
"@oxidian/server": patch
---

The server reads far less from its database in a vault with many files: around each request, and every half a minute as somebody types, it looked at every file, to find the few that something is due for.
