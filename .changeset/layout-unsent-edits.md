---
"@oxidian/sync-client": patch
"@oxidian/content": patch
"@oxidian/notes": patch
"@oxidian/server": patch
---

Edits a device hadn't sent yet when a large note's segments were split, joined or rebuilt by another device or the server are moved onto the new segments instead of being lost without a word. Edits to neighbouring lines no longer make a conflict copy; only both devices changing the same line does. A spreadsheet's cells and a drawing's shapes are moved whole lines at a time, prose letter by letter. The server keeps each replaced segment readable for 30 days so a device can merge against it.
