---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

"Don't keep on this device" now only removes a file as it was when Oxidian last looked at it, a moment before. What another program saves in it just then, or before you open Obsidian again after it closed on the way, goes to the vault first. Only then does the file leave your device.

If an earlier version of Oxidian was removing files as Obsidian closed, they are now compared with the vault before they go, and never come back for everybody. One that holds something the vault doesn't have is kept in `.oxidian/unsaved/` on your device, and you are told. A file that another program has open no longer keeps sync from starting.

Files of a large folder leave your device sooner on a slow disk.
