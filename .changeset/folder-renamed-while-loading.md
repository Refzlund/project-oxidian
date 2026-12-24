---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

Files that came down into a folder just as it was renamed, as can happen during a device's first sync, are no longer deleted on every device and made anew under the old name. They go along to the new name as the files they are, with their history. Files that haven't come down yet by then stay under the old name, unharmed. A file or folder renamed just before Obsidian is closed, while sync was still busy with something else, stays the one it was too. A large file whose folder is renamed while it is written is fetched again, whole.
