---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

A note, or a canvas being merged, that another program or plugin saves in the very moment sync writes someone else's change into it is no longer written over. What it saved is merged with the change, or kept as a conflict copy, and Oxidian says so. Obsidian's own saves, and those of plugins that write through Obsidian, can't land in between any more. Another program's still can, in the few milliseconds Obsidian itself takes to read the file and write it.
