---
"@oxidian/plugin": patch
---

When two people edit a spreadsheet at once and you insert, delete, move or sort rows or columns, undoing that and then an older change no longer loses a value the other person had typed, or puts it back where it stood before your change.

If they've put a value in a row or column you inserted, undoing the insertion would take that value away, so Oxidian doesn't make that undo, and a notice names the value. The same goes for redoing a deletion, and for undoing or redoing "Remove duplicates". Before, the value could be lost without a word. A comment or formatting alone usually doesn't stop the undo, and goes with the row or column. If it does, try again a moment later.

Known limits are listed under "Known limits when several people edit a spreadsheet".
