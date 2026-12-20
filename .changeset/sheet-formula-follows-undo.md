---
"@oxidian/plugin": patch
---

In a spreadsheet two people edit at once, a formula one of them typed that reads another row now keeps reading the same cells when the other undoes or redoes a sort or Remove duplicates. Where it can't (a range whose rows the undo scatters or reorders, or a cell the undo takes away), the undo or redo isn't made, and a notice names the formula and says to change or clear it, then try again.
