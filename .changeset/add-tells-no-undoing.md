---
'@oxidian/cli': patch
'@oxidian/sync-client': patch
---

`oxidian add` no longer asks for a file to be moved back or removed that others moved. When somebody renamed a file or a folder in the vault while `add` ran, it said that the vault didn't have the file at its new place yet, and to move it back or remove it there: whoever did that undid the rename, or deleted the file, for everyone. Now `add` looks again at what changed while it ran, and a file that is within what was asked for isn't mentioned. Of any other it says where it is, and of a folder whose files others all moved to one place, that this place has to be added for what comes there later. With `--json` these are under `movedOrDeleted`, beside `missing`; `downloaded` has files by the names they have by now.

`add` ends with exit code 0 only when all that the vault has by then below what was asked for is on this machine, less what this machine leaves out. A file that others deleted meanwhile is no failure any more. One that they moved to where this machine keeps nothing, before it came down, still is, with where it is. So is something asked for that the workspace can't see any more.

Of a file that was moved on this machine and that the vault didn't take, `add`, `flush` and `status` name the place where the vault has it now. They said "Move it back", which undid a rename that others had made since.
