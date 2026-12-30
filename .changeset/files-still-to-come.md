---
'@oxidian/sync-client': patch
'@oxidian/cli': patch
'@oxidian/plugin': patch
---

When a folder is kept on a device again and the server fails while its files come down, Oxidian says so until they are here: "Sync incomplete: 20 files haven't come down yet" in Obsidian, "Not here yet: 20 files" in the answer of `oxidian status`. Until now both said that everything was in sync, though files were missing. As before, they are tried again by themselves, every minute.
