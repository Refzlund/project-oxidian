---
"@oxidian/sync-client": patch
"@oxidian/content": patch
"@oxidian/plugin": patch
---

When a spreadsheet or a drawing is open in its own tab and another program saves its file while you or somebody else works in it, everything stays: the cells that were typed, the shapes that were drawn, and what the program wrote. A few cells in a row used to go now and then, for everyone. It's the same without a sync server. Only where both change the same cell, one of the two is kept.

The file of a spreadsheet or a drawing is no longer empty for a moment as it's saved on a computer, so a program that reads it just then finds all of it.

One case is left. Cells that a program took out by saving an older text are put back some milliseconds later. When it changes the file again before that, they are gone for good: a script that fills a sheet in a quick loop can take out everything that was typed in that moment, not just a cell or two.
