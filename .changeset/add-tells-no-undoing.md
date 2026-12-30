---
'@oxidian/cli': patch
'@oxidian/sync-client': patch
---

`oxidian add` no longer asks for a file to be moved back or removed that others moved. When somebody renamed a file or a folder in the vault while `add` ran, it said that the vault didn't have the file at its new place yet, and to move it back or remove it there: whoever did that undid the rename, or deleted the file, for everyone. Now a file that is still within what was asked for isn't mentioned, and of any other it says where it is and that nothing needs doing. A file that others deleted meanwhile, or moved to where the workspace can't see it, is no longer called missing either, and `add` ends well (exit code 0) where it used to fail and ask to be run again. Of a file that was moved on this machine and that the vault doesn't have at its new place yet, it says that the next `oxidian flush` sends the move, or why the vault didn't take it. With `--json` these files are under `movedOrDeleted`, beside `missing`; `downloaded` has files by the names they have by now.
