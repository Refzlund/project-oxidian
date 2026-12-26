---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
"@oxidian/server": patch
---

A vault folder that was set up anew where an earlier one was deleted is no longer taken for the earlier one, also when its join link was used or has expired, or when Obsidian was closed in the middle of joining. Until now, files that were missing in it could be deleted for everyone in the vault, and when the new vault was another person's, private notes of one could reach the other.

A vault folder that lost Oxidian's own file with its id may have lost notes the same way. Those come down again now. Until now they could be deleted for everyone.

When sync starts over in a folder and Obsidian is closed in the middle of that, the next start goes on with it. Until now, what hadn't been brought down yet could be deleted for everyone, and changes to a note that hadn't been sent could be lost.
