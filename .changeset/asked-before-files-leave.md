---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

Oxidian now always asks before "Don't keep on this device" removes files. While sync was still loading, or still going through your files for the first time on a new device, it could remove them without asking. When it may not know of all files there yet, the question says so. Holding down Enter no longer answers a question by itself either.
