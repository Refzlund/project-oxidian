---
"@oxidian/protocol": patch
"@oxidian/server": patch
"@oxidian/sync-client": patch
---

`oxidian add` asks the server only for the list of the folders it names, no longer for that of every file in the vault. In a vault of 28,000 files the full list kept the server busy for nearly a second and was 8 MB to fetch, and everybody else waited meanwhile; the list of a folder of 150 files takes about ten milliseconds and 50 kB. When what an AI access may see changes, each of its computers now asks for the folders it keeps, where all of them asked for everything at the same moment. Only when a file is no longer where it was does one ask for the full list, before it takes the file for gone. In Obsidian, a folder that a device keeps again and a folder that is renamed on a device with only a part of the vault are asked for alone too. Nobody sees more than before. An access with Private files that was given no private file yet may get a file that somebody has just made up to half a minute later, as every other access does. Both the server and the program or plugin have to be updated for it; until then everything works as before.
