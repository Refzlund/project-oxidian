---
"@oxidian/plugin": patch
---

When the phone app installs your vault again, into a folder where an earlier one was deleted, that phone now joins the vault as a new device and keeps what you chose to keep on it. Until now, Oxidian went on with what it still knew of the deleted folder, and your new choices were lost.

In a folder with a join file that it doesn't know yet, Oxidian first asks your server whether the join link was used already. When the server can't be reached, sync waits and tries again by itself, and Settings → Oxidian → Sync says so.
