---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

Three ways sync could lose or misjudge a change are fixed. An edit made just before Obsidian closed, on a network that lets no live connection through, was taken for sent when it wasn't. A second change the server refuses no longer replaces the copy kept of the first (`.oxidian/unsaved/`): it's kept beside it, numbered. And turning a synced folder into a Git repository is no longer taken for deleting its files, which paused deletes and asked about them.
