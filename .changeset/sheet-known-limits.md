---
"@oxidian/plugin": patch
---

Known limits when several people edit a spreadsheet. Most of them could already happen. In these cases something can be lost or end up in the wrong place, and nobody is told, or not always:

- You change a spreadsheet while you're offline, or within the first few seconds after opening it or getting your connection back, and somebody else inserts, deletes, moves or sorts rows or columns meanwhile. What you typed can end up beside other records, and nobody is told, above all if you close the spreadsheet before you're connected again. Leaving it open doesn't reliably help either, for example in one that's been in use for some time. That could already happen. Wait a few seconds after opening a spreadsheet or reconnecting before you type, and after working offline check that what you typed stands in the right rows.
- You undo while you don't both have the spreadsheet open, after somebody has deleted the last record or column, typed over the last record one cell after another, sorted one column of a table by itself, or changed the rows of a very small table. Or two rows that are alike, except that a cell is empty in one of them, have changed places. Your old value can end up in the wrong row.
- You empty a cell, somebody empties its row or deletes it at the end of the list, and you undo. Your old value stands alone on the empty row.
- You undo a deletion or "Remove duplicates" while somebody else changes rows or columns. What you brought back can be gone, wholly or in part, and a formula somebody else has typed since can read another cell.
- Two people change rows, or both undo deleting the same one, at the same moment. One row can stand twice; compare the two before you delete one.
- You change or clear a cell, and you and somebody else both change rows at the same moment. Its old content can stand there again, such as a formula. If you had cleared the cell, nobody is told. The same can happen to a formula you typed after somebody had sorted, when you change or clear it just as they undo the sort.
- Somebody changes a cell that your deletion had turned into `#REF!`, just as you undo the deletion. The formula can be gone for good.
- You delete a column with formulas and undo that, and type over one of them while somebody else undoes a sort. Your value can end up beside another record, and a notice may say that it wasn't saved. This is new.
- You undo a sort. Notes past an empty column stay where they are, beside other rows.
- You undo a cut. A formula that reads the cells where you had pasted then reads empty cells.
- You type a formula while somebody else sorts, uses "Remove duplicates" or undoes either. It can read other cells or turn into `#REF!`, and nobody is told. That could already happen. It can also turn into `#REF!` when somebody deletes a row it reads and undoes that just as you type it. In a spreadsheet so large that it syncs in parts, it can read other cells after any change of rows.
- You type a formula after somebody has sorted or used "Remove duplicates", and they undo that. It can then read other rows, and nobody is told. That could already happen.
- Two people change the same cell. Only one change is kept, or the cell, or one beside it, ends up empty. In embedded sheets, spreadsheet blocks and the file itself, it can also show a mix, such as 2540 from 25 and 40, or a value can end up in the wrong cell.
- Somebody changes rows through an embed or the note's text while you type in the open spreadsheet. What you typed can be gone, and with it a cell nobody had touched. That could already happen. While somebody else is working in a spreadsheet, change rows and columns only in the opened sheet itself.
- One person types while another changes or sorts rows, or changes columns. A value or formula nobody touched can disappear, where several rows hold the same value, such as 0 or "Yes", or the same formula filled down.
- Three people act at the same moment, two of them changing rows or columns. A value typed by the third can end beside another record.
- A program or an AI agent writes the file while the sheet is open, even if you're alone in it. What it wrote can be lost, or what you typed meanwhile, and with that a cell nobody had touched. What you typed can also end up beside another record, in place of that record's own value. That could already happen. Close the spreadsheet on every device before a program changes its file.

An undo can also be refused after somebody else has changed rows, columns or something besides the cells, such as a column's width; a notice says so. Now and then that also happens to an undo that would have been right, for example of a row you inserted while somebody who didn't have it yet typed in the row below. Then the undos before it can't be made either. This is new; nothing in the spreadsheet is lost by it.

What to do in each case, and the other limits, are on the page [Several people in one spreadsheet](https://github.com/Refzlund/project-oxidian/blob/HEAD/docs/spreadsheets.md) (`docs/spreadsheets.md` in Oxidian's repository).
