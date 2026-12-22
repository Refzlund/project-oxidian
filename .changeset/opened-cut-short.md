---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

A file that is kept on demand is no longer deleted for everyone when Obsidian is closed or crashes just as you open it, and a note opened that way no longer loses its properties or gets its text twice. The same goes for an old version being put back over a file on demand. And a note that sync was writing someone else's change into when Obsidian closed is finished at the next start; until now an empty conflict copy could go to everyone.
