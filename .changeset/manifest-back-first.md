---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

When an update of a plugin couldn't be put in place and its old files are put back, the file that went missing comes back first. Before, Obsidian closed at that moment could leave a plugin, Oxidian too, without its manifest.json, and no longer list it.
