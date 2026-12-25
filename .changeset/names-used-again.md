---
"@oxidian/server": patch
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

Working offline, you can delete a file and give its name to another one, by a rename or with a new file. Once you're connected again, each is what you left: the deleted file is gone, and the other one is a file of its own, with its own text and its own history. Until now it could be taken for the deleted file, and the delete never happened. This also holds when you close Obsidian before you're connected, for folders, for files kept on demand, and for longer chains of renames.

- If somebody else changed the deleted file meanwhile, it isn't deleted: it comes back under its name. A file you renamed to that name gets a free one beside it, "Plan 2.md" for example. A new file you made there becomes a conflict copy.
- A file that you take out of the trash again is the file it was, with what you wrote into it before you deleted it.
- A program that saves a file by taking it away and putting it back at once still changes the same file.
- A file that another program moved meanwhile is still the same one, also when something else got its old name.
- Which new files wait until you share them goes by the same rule with and without a connection.
- Not covered: files you deleted offline before this update, where a new file has the name and no rename that still waits tells of it. Those are taken for the old file one last time.
