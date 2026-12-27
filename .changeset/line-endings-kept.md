---
"@oxidian/plugin": patch
---

A spreadsheet note whose lines end the Windows way keeps its line endings when you change the sheet. A note gets such endings from some programs on Windows; Oxidian's own notes don't have them. Until now the first change wrote the whole sheet with other line endings. When two people made their first change at the same moment, in different cells, what one of them had typed could disappear for everybody without a word.

- A note with both kinds of line endings keeps both: only the lines that change are written.
- When another program wrote all of a note's line endings anew while you had unsaved changes, what you both changed around the sheet or drawing, such as properties, is now merged as in any other note.
- As long as somebody still has an earlier version of Oxidian, their first change in such a note writes the whole sheet anew as before, and can still cost what somebody else types at that very moment.
