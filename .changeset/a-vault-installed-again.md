---
"@oxidian/plugin": patch
---

When the phone app installs your vault again, into a folder where an earlier one was deleted, that phone now joins the vault as a new device and keeps what you chose to keep on it. Until now, Oxidian could go on with what it still knew of the deleted folder: your new choices were lost, and files you had chosen not to keep on the phone could be deleted for everyone in the vault.

In a vault folder with a join file in it, sync now starts once your server has said whether that file was used already. When the server can't be reached, sync waits and asks again by itself, and Settings → Oxidian → Sync says so.
