---
"@oxidian/plugin": patch
---

In a spreadsheet two people edit at once, when one of them undoes or redoes a sort or Remove duplicates, a formula the other typed after it that reads another row now keeps reading the same cells. Where the formula can't be rewritten to keep reading them as it does now (a range the undo or redo scatters or reorders, a cell it takes away, or a named range over cells it moves), the undo or redo isn't made, and a notice names the formula. Nor is an undo or redo of Remove duplicates made when it would take away a value put in one of its cells after the change; a notice names the value.
