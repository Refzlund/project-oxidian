---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
"@oxidian/server": patch
---

A vault folder that was set up anew where an earlier one was deleted is no longer taken for the earlier one, also when its join link was used or has expired, when Obsidian was closed in the middle of joining, or when the earlier vault last synced with a very old version of Oxidian. The files that are missing in it come down again. Until now they could be deleted for everyone in the vault.

When sync starts over in a folder and Obsidian is closed in the middle of that, the next start goes on with it. Until now, what hadn't been brought down yet could be deleted for everyone, and changes to a note that hadn't been sent could be lost.
