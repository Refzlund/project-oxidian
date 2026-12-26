---
"@oxidian/plugin": patch
---

When a vault is installed again into a folder where an earlier one was deleted, that device now joins it as a new device and keeps what you chose to keep on it. Until now, Oxidian went on with what it still knew of the deleted folder, and your new choices were lost.

Oxidian only starts to sync in a folder that it knows is this device's own. When it can't tell, nothing is sent and nothing comes down. A notice says why, and so does Settings → Oxidian → Sync:

- The folder has a join link for somebody else, or one that no longer works. If the folder is the one you have been syncing, press "Go on as" with your name. To join as the other person, use the link in a new, empty folder.
- The phone app is still installing a vault there. Sync starts by itself once that is done. If the install stops, the "Go on as" button appears after an hour.
- Your server can't be reached to ask about the join link. Oxidian asks again by itself.

When joining is cut short after your join link was used, the next start now finishes it. Until now the link was lost, and you needed a new one.

When a join link no longer works, you can leave Obsidian open while you install the vault again: it joins when you come back to it.
