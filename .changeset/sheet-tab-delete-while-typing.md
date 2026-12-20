---
"@oxidian/plugin": patch
---

In a spreadsheet, deleting the tab you're typing in from its own menu now ends the edit and tells you what you'd typed wasn't saved; before, pressing Enter lost it without a word. The notice for a tab deleted while typing no longer says it was deleted "elsewhere". Inserting or deleting rows or columns from a cell's menu while typing now keeps what you're typing with its cell, and deleting the row or column you're typing in ends the edit and tells you what wasn't saved; before, Enter could write it into the wrong cell. When the tab shown is deleted, or you add or duplicate a tab, while typing, the selection goes back to the cell you're typing in, or to the range around it you'd selected for Ctrl+Enter, so Ctrl+Enter no longer writes over A1. Pressing Undo or Redo on the toolbar while typing now only cancels what you're typing, as Escape does; press it again to undo or redo.
