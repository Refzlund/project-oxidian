---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

When you may no longer change a note, what you wrote in it is kept in `.oxidian/unsaved/` before the note goes back to everyone's version. So it is also there when Obsidian closes at that moment, or before sync has got to it, when the disk is full for a while, when you rename the note just then, or when another program saves it once more.
