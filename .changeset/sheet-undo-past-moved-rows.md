---
"@oxidian/plugin": patch
---

After somebody else has sorted, moved, inserted or deleted rows or columns on a sheet, you can't undo what you did on that sheet before that, even in another row, nor anything you did before it. Oxidian says so and leaves the spreadsheet as it is. The same goes after "Remove duplicates", and for redo. New records typed below everything on the sheet, a total row included, usually don't count. What you do after their change can be undone as usual. Before, such an undo could put values beside the wrong rows, or do nothing without a word; sometimes it went well, and Oxidian now holds those back too.

Some cases are still missed. For example, somebody deletes the last record in a list, or types over it one cell after another, while you don't both have the spreadsheet open. Your undo can then put your old value beside their new record, and nobody is told. That could already happen.

Known limits are listed under "Known limits when several people edit a spreadsheet".
