---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
"@oxidian/server": patch
---

A vault folder that was set up anew where an earlier one was deleted is no longer taken for the earlier one, also when its join link was used or has expired, when Obsidian was closed in the middle of joining, or when it stayed open while the folder was replaced. Until now, files that were missing in it could be deleted for everyone in the vault, and when the new vault was another person's, private notes of one could reach the other.

A vault folder that lost Oxidian's own file with its id may have lost notes the same way. Those come down again now. Until now they could be deleted for everyone. When Oxidian finds that the id is gone while Obsidian is open, it sends nothing until it has given the folder a new one and started over in it. It waits with that for as long as files in the folder still come or go, so a folder that is just being deleted isn't deleted for others too.

When sync starts over in a folder and Obsidian is closed in the middle of that, the next start goes on with it. Until now, what hadn't been brought down yet could be deleted for everyone, and changes to a note that hadn't been sent could be lost.
