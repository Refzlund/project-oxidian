---
"@oxidian/plugin": patch
---

In a spreadsheet two people edit at once, an undo or redo of something you did before the other person inserted, deleted, moved or sorted rows or columns is no longer made when their change moved anything, and a notice says why; before, it could put values beside the wrong rows, or do nothing without a word. Your undo history stays, also when they resize a column, hide a row or add a tab, which cleared it before; only a tab they rename or delete, cells they merge, or a named range they rename or delete still ends it, and now a notice says so.
