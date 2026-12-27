---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

A file that stays on your device for a while after you chose "Don't keep on this device", because a note or another program has it open, is no longer deleted for everybody when you then delete it yourself. Only your device lets go of it. It also goes by itself once the other program has closed it. Oxidian tries that every few minutes at first, later once an hour, and right away when you open Obsidian. You are told how many files can't be removed yet, and some of their names.

A file that you move to another folder in Obsidian still moves for everybody. One that you deleted before you chose is still deleted for everybody. So is one that you delete after you chose to keep the folder on your device again. And so is a note that was open when you chose, if you rename its folder without a connection, close the note and then delete it. A file that an earlier version of Oxidian left on your device may not count as one that was to leave: for that one, choose to keep the folder on your device, and then not to, once more.

A choice for a large folder is now carried out to the end when Obsidian closes on the way. Before, a folder that you wanted on your device again could stay empty.
