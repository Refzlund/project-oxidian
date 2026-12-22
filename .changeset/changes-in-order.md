---
"@oxidian/server": patch
---

When a change to a note reaches the server without the one it builds on, because that one could not be stored, say, the server now asks the device for both. Until now it could keep such a change to itself: the other devices, spreadsheets and drawings too, then went on without it, and a new device could fail to get the note. Words typed just after a paste that was too large no longer do this to a note either.
