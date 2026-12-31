---
'@oxidian/sync-client': patch
'@oxidian/cli': patch
---

Where others write all the time, the `oxidian` program answers `flush` again. While it went through its files it read what was new in the vault before every single one of them, also before those it had nothing to send of; with a server that takes its time that made minutes of seconds, and everything else waited behind it. Now it reads what is new before each file that it sends something of, and goes over the others at once, also over those that something still writes to and that have to wait for that. New files that go up together have one such read for every twenty of them, and one before they are there for others. And `flush` no longer waits until there is nothing new to read, which never came: it's done when its own look at the files is, and the server has answered for each of them.
