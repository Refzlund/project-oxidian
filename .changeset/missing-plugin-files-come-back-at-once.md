---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

When one of Oxidian's own files goes missing on a device while Obsidian is open, sync puts it back in place as soon as it notices, usually within about a minute. Since 0.16.5 it could take up to a minute longer, and if Obsidian was closed in that time, Oxidian didn't start again. Files that went missing together are put back together, and a plugin's update no longer goes in without the one of its files that was saved here at that very moment.
