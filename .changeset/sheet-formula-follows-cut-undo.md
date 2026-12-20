---
"@oxidian/plugin": patch
---

In a spreadsheet two people edit at once, when one of them undoes or redoes a cut and paste after a formula the other typed has reached them, the formula keeps reading the cells it read; where it can't (a range over only some of the cut cells, or a cell the undo or redo pastes over), or where the undo or redo would take away a value the other typed since or paste over a cell the other commented since, the undo or redo isn't made, and a notice names the formula, the value or the cell.
