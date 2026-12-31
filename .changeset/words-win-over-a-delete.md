---
'@oxidian/server': patch
'@oxidian/sync-client': patch
'@oxidian/plugin': patch
'@oxidian/cli': patch
---

A note is no longer deleted along with words that whoever deletes it never saw. When somebody wrote in a note, and it was deleted on another device or by an `oxidian` program in the seconds before that was told there, the note went for everybody, and what had just been written was only left in the trash and in the note's kept versions, with nobody told. Now the server compares: with words in the note that the deleting device doesn't have, the note stays, comes back there with them, and can be deleted again by whoever still means it. The same goes for a note that is deleted while it is still being opened. What was read on the screen goes with the first delete, and what only took words out doesn't keep a note. `oxidian flush` names, once, each file that is here again as somebody changed it before it was deleted, and where it is now: it said "done". The `delete` tool of an access takes `expect`, the version it read, as `write` does. Without it, and from a phone's widget or a device that isn't updated yet, a delete is refused once where somebody has just written in the note.
