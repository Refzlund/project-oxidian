---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

A note that isn't open in a tab, or a canvas being merged, that another program or plugin saves in the very moment sync writes someone else's change into it is no longer written over. What it saved is merged with the change, or kept as a conflict copy, and Oxidian says so. Once the note or canvas is on this device, Obsidian's own saves, and those of plugins that write through Obsidian, can't land in between any more. Another program's still can, and is then lost, in the few milliseconds Obsidian itself takes to read the file and write it. So can a note made here in the very moment a new one of the same name arrives, whoever makes it. And this is not about closing a tab: what is saved into a note right after you close its tab, before sync has written the note, can still be lost, by Obsidian as well as by a plugin or another program.
