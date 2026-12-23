---
"@oxidian/server": minor
"@oxidian/cli": minor
"@oxidian/sync-client": patch
---

The `oxidian` program: when many files are missing in a folder it keeps, it deletes none of them in the vault until that's said to be meant. That can be said for single files now: `oxidian flush --allow-delete <file>…` deletes the ones you name and no others, also when one more has gone missing since. `oxidian status` names the files that are missing, where it only gave their number. `--allow-deletes` still deletes all of them.
