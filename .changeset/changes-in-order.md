---
"@oxidian/server": patch
---

When a change to a note reaches the server without the one it builds on, the server now asks the device for both. That happens after a paste that was too large, say, when you typed on before it was turned down. Until now it could keep such a change to itself: the other devices, spreadsheets and drawings too, then went on without it, and a new device could fail to get the note.
