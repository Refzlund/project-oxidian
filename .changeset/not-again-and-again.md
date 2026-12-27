---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

If the server should ever turn down the same open note over and over, Oxidian now pauses between its tries, a little longer each time. Opening the note yourself, or getting your connection back, never waits for that.
