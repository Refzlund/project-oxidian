---
'@oxidian/sync-client': patch
'@oxidian/cli': patch
'@oxidian/plugin': patch
---

Where others write all the time, the `oxidian` program answers `flush` again, and Oxidian goes through a large vault as quickly as in a quiet one. While it went through its files it read what was new in the vault before every single one of them, also before those it had nothing to send of; with a server that takes its time that made minutes of seconds, and everything else waited behind it. Now it reads what is new before each file that it sends something of, and goes over the others at once, also over those that something still writes to and that have to wait for that. New files that go up together have one such read for every twenty of them, and one before they are there for others. If what is new can't be read, no new, moved or deleted file is sent until it can, nor a changed one that isn't a note, and each of them says why. They go as soon as it's read. What you write in notes that the vault has still goes, as it's joined with what others wrote there.

`flush` no longer waits until there is nothing at all left to do, which never came. It waits for its own look at the files, and then for as long as `--wait` says, or a few seconds. If something is still on its way then, because files here are written to all the time, it says that it isn't done, and names the files that it knows of. It says that it's done only when its own look went over every file, nothing else is waiting here, and the server has answered for each of them.
