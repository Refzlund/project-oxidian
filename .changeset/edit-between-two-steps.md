---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

When another program saves a file by taking it away and writing a new one, an edit that somebody else made of it no longer lands in between, where the program wrote over it. It waits until the new file is there, and both are kept. If no new file comes within ten seconds, the old one is back with that edit.
