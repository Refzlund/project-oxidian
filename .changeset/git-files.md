---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

Sync leaves every Git repository in your vault to Git: now also a worktree or a submodule, whose `.git` is a file and not a folder, and one you clone or make while Obsidian is running, as soon as its `.git` is there.

This update deletes nothing. A folder that was synced already stops syncing on the device that has the repository. Other devices, also those of people you share the folder with, keep the copies they have, and go on syncing them with each other. If somebody renames the folder there, or moves files out of it, those come to the device with the repository too, beside it. To remove the copies, first update every device that has the repository, then delete the folder on a device that doesn't have it. The repository itself stays, also on a device that was off meanwhile.

If somebody stops sharing the folder with you, its files leave your device as they always did, also from a repository. The ones you changed there stay.

When a synced folder becomes a repository, Oxidian no longer asks whether to delete its files everywhere.
