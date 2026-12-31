---
"@oxidian/sync-client": patch
"@oxidian/cli": patch
---

`oxidian add` fetches a folder of many small files up to eight times as fast: it fetches eight files at a time, where it waited for each one's answer before it asked for the next. In Obsidian, a folder that a device keeps again comes back several files at a time as well, up to four times as fast on a computer and twice on a phone. A file that takes a while on the line there is still comes by itself, so that also a device that is open for a moment only gets on with it each time. When the connection breaks off, or the server's request limit is reached, nothing more is asked for until the next try, which fetches just the files that are still missing. Files that only the server fails over, or that something on the way to it holds back, keep none of the others from coming, however many they are. A new file at the place of one that others have just moved away is no longer written over the one that is still here.
