---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

Files in a folder that is a Git repository on one of your devices, and deleted on another meanwhile, stay on the first one as they are when the folder is no repository any more. They go to your other devices again once you change them. Before, a note deleted that way couldn't be saved any more.

Taken out of the repository's folder, such a file is a new one of yours and syncs at once. Before, one that somebody had moved elsewhere in the vault went to the trash. A file you changed there and that isn't shared with you any more is still set aside in `.oxidian/unsaved`, with a notice, wherever you move it.
