---
"@oxidian/protocol": minor
"@oxidian/sync-client": minor
"@oxidian/server": minor
"@oxidian/plugin": minor
---

Other programs on your computer, such as a backup or a build, can now ask Oxidian whether files have reached your server, and have it look for new ones at once, hidden folders included. Your server is asked each time and compares the files themselves, so "it's there" is its own word. They ask with a small file in the vault's `.oxidian` folder, which never syncs, and the answer is just as local: it says nothing about your server, your key or who else is in the vault. Before it writes something personal, a program can also ask whether anybody else would see it there: the answer is yes, no or not sure, and "no" is only said of a folder that is closed as a whole. Nothing is written there until a program asks. Needs this version of the server too; an older one says so. For programmers, docs/sync-status.md in Oxidian's repository says how. Not on phones.
