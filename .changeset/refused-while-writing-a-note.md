---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

When the disk refuses part-way through writing someone else's change into a note (there is no room, or another program has the file open), what your file then lacks is no longer taken for your own edit and sent to everyone, nor kept as an empty conflict copy. The note is finished as soon as the disk lets it.
