---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

When the device has no room left for what Oxidian keeps of a note, sync no longer stands still until you restart Obsidian, and no longer takes it for kept. Such a note says "Sync incomplete" with the reason, the other notes go on syncing, and Oxidian tries again by itself until there is room. Before, changes to that note could be undone or end up twice after a restart, without a word. If there is no room for anything until you close Obsidian, a line you typed in an open note can still end up twice.
