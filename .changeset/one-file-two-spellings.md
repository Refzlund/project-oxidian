---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
"@oxidian/server": patch
---

A note no longer goes back to an older text when its folder has other capitals in the vault than on the disk.

- On Windows, macOS and Android, `Plans` and `plans` are one folder. Where the vault knew it by one name and the disk by the other, Oxidian could take a note in it for a new one after a program had written it. The newest text then ended up in a conflict copy, and the older one was put back.
- A note that got new capitals in its name and was written into while Obsidian was closed no longer gives a conflict copy either.
- Two computers whose folders differ in capitals alone no longer tell each other to rename them again and again. Each keeps its own.
- A program that asks whether such a file is on the server now gets the right answer. It used to stay "waiting".
