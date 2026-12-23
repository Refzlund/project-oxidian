---
"@oxidian/plugin": patch
"@oxidian/server": patch
"@oxidian/cli": patch
"@oxidian/protocol": patch
"@oxidian/paths": patch
---

AI access and hidden folders:

- The folders `.hg`, `.svn` and `.jj` can't be given to an access, as `.git` can't.
- Hidden folders kept exactly as written are so for as long as the access lasts. Once it's ended or has run out, new notes there can be edited together again. The setting says that it's for everyone in the vault.
- Move a folder with a hidden one you chose by its place, and what the access knows of it goes by the folders it has.
- A file made in a hidden folder can't be opened from an access's page, as Obsidian doesn't show such folders. It says so now, rather than that the file isn't on this device.
- New files go to the vault from a folder such as `.vscode/.x` also when you typed it in other capitals than it has.
- A calendar folder that only looks like a lane's shows its events again a minute after the server couldn't be asked about it.
