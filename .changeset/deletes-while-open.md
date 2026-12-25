---
"@oxidian/server": patch
"@oxidian/sync-client": patch
"@oxidian/protocol": patch
"@oxidian/plugin": patch
---

When many files vanish while Obsidian is open, Oxidian now asks before it deletes them for everyone, as it already did after a restart: more than half of your files (20 or more), all files of a small vault, or a folder of five or more files that another program emptied, whatever else it wrote meanwhile. The question says how many files are gone and from which folder, and has both answers as buttons: "Bring them back" and "Delete for everyone". Until you choose, none of these files is deleted on your server, and everything else keeps syncing. One that is made anew before you choose is the same file with a new text. Your answer is for the files that the question names. If more vanish after it, you're asked about those too.

What another program deletes now goes from your other devices ten seconds after it deleted its last file, not at once. So Oxidian also asks when a folder disappears file by file, and doesn't when a program writes a folder anew right away. Files that a program makes and takes away again while it works hold up nothing else, and no file waits longer than ten minutes. What you delete in Obsidian goes right away as before, or two to three seconds later when it's five files or more, with and without a connection. One limit: files that are deleted in Obsidian one after the other, by a plugin say, look like single deletes of your own at first, so up to four of them can be gone before the question comes. And files that go with a longer pause in between, more than ten seconds for another program, more than two in Obsidian, count as single deletes. You find those under "Recently deleted".

A program that saves by replacing the file no longer deletes it, also when it keeps the version before under another name, and also while Obsidian is closed: what is new at its name is the same file with a new text, and keeps its history and its own setting. When Obsidian is open, that holds for ten seconds from the moment the file last went, however often it was saved before (on a phone, where Obsidian can't tell who deleted a file, only for about a third of a second). If others don't see the file, the version before waits in most cases until you share it, in another folder too. When the file is gone and a program gives its name to another file of your vault instead, that one stays itself, with its own history and its own setting.

An older copy of a folder that lies beside it no longer counts as the folder being moved, also when most of its files haven't changed since: Oxidian asks about the missing files, on every start too.

Update your server together with the plugin. With an older one, what another program deletes in a lane goes at once, without a question.
