---
"@oxidian/server": patch
"@oxidian/sync-client": patch
"@oxidian/protocol": patch
"@oxidian/plugin": patch
---

Files that another program moves, copies or replaces stay what they are, and one move that fails no longer stops the rest of sync.

- A copy of a file with a setting of its own waits until you share it when something else is put in that file's place, up to an hour before the copy arrives. The same goes for a file you wrote in without a connection and that a program moved to the name of another one. A note, a table or a canvas that was only written on is the same file still, and a copy of it goes up as before.
- Of other files, such as workbooks, documents and PDFs, sync can't tell whether they were only written on. So a copy of one with a setting of its own waits as soon as the first one was changed. It waits alone: whatever else is in the copy's folder goes up as before.
- New files that have nothing of such a file go up as before. But programs begin each new file with the same content: within an hour after you filled in a new workbook with a setting of its own, another empty one waits until you share it too.
- A program may put a file somewhere that has the name, the size and the time of another one. Sync now compares what is in them before it takes them for the same file, so everybody gets the text that is really there. A renamed folder isn't read through for that. Only some of its files are, unless one of them turns out to be another file, or many of them have the same size and time, as out of an archive.
- When the server fails over the move of one file again and again, you're told once, and that file waits. So does what needs its old or its new name, such as a new file there, or the folder it came from when that has another name too: sync names those files as well. Everything else goes up, and these go as soon as the server takes the move, with their history.
