---
"@oxidian/server": patch
---

Lists of files are quicker on the server, most of all those of an AI access: the list of everything it may see, `oxidian ls`, also with `--deep`, and each page of the vault's log. For every single file in such a list the server asked its database several questions, and as it does one thing at a time, everybody else in the vault waited meanwhile. It now asks once for some hundred files. A list of 6,000 files takes about 100 questions instead of 28,000. Who sees what stays exactly as it was.
