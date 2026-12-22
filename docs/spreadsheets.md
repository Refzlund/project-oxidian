# Several people in one spreadsheet

Several people can work in a spreadsheet at the same time. Some things can still go wrong when they do. This page lists what we know of, and what to do about it.

**Four habits avoid most of it:**

1. If one of you has worked offline, and either of you has inserted, deleted, moved or sorted rows or columns meanwhile, check that what you typed stands in the right rows. Look, too, whether a value is missing in the columns where many rows hold the same one, such as 0 or "Yes": values nobody had touched can disappear there. Leave the spreadsheet and Obsidian open until you're connected again, though that doesn't always help in a spreadsheet that's been in use for some time. After opening a spreadsheet, or once your connection is back, wait a few seconds before you type. When others are working in it, leave it open for a few seconds after you've typed.
2. While somebody else is working in a spreadsheet, change rows and columns only in the opened sheet itself. That means not in an embed, and not in the note's text.
3. Let one person at a time sort, insert, move or delete rows and columns, and wait until the others have the change.
4. If a value is missing or looks wrong, type it again.

**Looking for something that's gone?** Right-click the spreadsheet's note and choose *Version history*, or run the command *Show this file's history*. It's there for the note's owner, in a vault that syncs with Oxidian. It keeps earlier texts for 30 days, usually the text from before each stretch of editing, so a value that was typed and lost within a few minutes may not be in it. *Show* lets you look up the value and type it again. *Restore* brings back the whole note, for everybody.

"While you don't both have it open" below means that the other person's change reaches you through sync, not in the open spreadsheet.

"Before you know of each other" below means that one device doesn't know yet that the other one has the spreadsheet open, such as offline or just after opening it, or that a connection hangs for several seconds.

## Working offline

**What you typed offline ends up beside other records.** You change a spreadsheet while you're offline, and somebody else inserts, deletes, moves or sorts rows or columns meanwhile. The same goes for a laptop that has just woken up, or a phone where you've just come back to Obsidian, until it's connected again. If you've closed the spreadsheet or Obsidian before you're connected again, one value in a small table is enough. On a phone the system may close Obsidian by itself. What you typed can also take the place of another record's own value. Formulas can then read other cells, too. Nobody is told.

It can also happen with both left open:

- if the spreadsheet has been in use for some time: then, too, one value is enough;
- if you've pasted or filled more than 200 cells at once;
- if you've typed more than 200 values one by one: then the ones you typed first end up in the wrong place;
- if somebody else has sorted more than 1,000 rows;
- if somebody else has changed rows about ten times while you weren't connected. If the spreadsheet is open on a third device as well, about four times is enough. Each person's changes are counted separately, and inserting twenty rows in one go counts as one.

After that many changes of rows, text you typed over another value can also be missing. A notice then quotes it, such as "B9 was changed elsewhere at the same moment, so your text wasn't saved: 250". The cell it names may not be the one you typed in. On any sheet but the first in the spreadsheet, you may not be told.

The same can happen when one of you has only just opened the spreadsheet or has just been connected again: one of you types within the first few seconds while the other changes rows. That's above all so if whoever typed closes the spreadsheet again at once; if it's been in use for some time, also when it's left open.

*What to do:* after opening a spreadsheet, or once your connection is back, wait a few seconds before you type. When others are working in it, leave it open for a few seconds after you've typed. After working offline, check that what you typed stands in the right rows. If it doesn't, type or paste it again in the right row. Where it stood, type back the value that belongs there, or clear the cell if there was none. The version history may have the old value. If a notice quotes it, copy it from there, and check yourself which cell it belongs in. If it's missing, type it again.

**What you typed offline is gone, and the old value is back.** You type over a value while you're offline. Meanwhile somebody else changes rows several times, so that your row leaves its place and comes back to it. It's rare, and you may not be told.

*What to do:* once you're connected again, check that what you typed is still there, and type it again if it isn't.

## Undoing

**Your undo puts an old value in the wrong place.** Nobody is told. This can happen while you don't both have the spreadsheet open:

- when somebody deletes the last row or column, types over the last record one cell after another, or inserts a row right above it and changes it straight away: your old value can end up beside a new record, or the rows in another order;
- when two rows that are alike, except that a cell is empty in one of them, change places;
- when somebody sorts one column of a table by itself;
- in a table of about three rows, after a change to the rows.

It can also happen when somebody empties a whole row, or deletes it at the end of the list while you don't both have it open. Your old value then stands alone on the empty row, beside whatever is typed there later.

*What to do:* after somebody else has changed rows, type the old value back instead of undoing. If an undo has already put a value in the wrong place, take it out by hand.

**What you deleted doesn't come back whole.** You undo a deletion or "Remove duplicates" while somebody else changes rows or columns, before you know of each other, or you both delete the same row and both undo it. What you brought back can be gone for good, or only part of it, such as a formula in a row that did come back. A formula somebody else has typed since can end up reading another cell. Nobody is told.

*What to do:* after such an undo, look at the rows you brought back and at the formulas beside them, and type again what's missing. The version history may have it.

**A formula stays `#REF!`.** You undo a deletion, and before you know of each other, somebody changes a cell that it had turned into `#REF!`, or inserts a column. Nobody is told.

*What to do:* type the formula again. The version history may have it.

**A cell ends up empty after two undos.** Somebody clears a cell, you type in it, and you both undo. The one who cleared it is told that their undo left the cell as it is.

*What to do:* type the value again.

**Your undo isn't made.** A notice says why. It happens:

- after somebody else has sorted, moved, inserted or deleted rows or columns on the sheet: you can't undo what you did on that sheet before that, even in another row, nor anything you did before it. The same goes after "Remove duplicates". New records typed below everything on the sheet usually don't count, unless you make a large change of your own at the same moment, such as sorting a few hundred rows. An inserted row does count if there is anything below it: a total, a chart, a row with a height of its own, or a named range that goes on further down;
- after somebody else has changed something besides the cells, such as a column's width, a sheet's colour, a named range or merged cells, or has added, renamed or deleted a sheet: you can't undo what you did before that. After some of these changes, the notice comes as soon as the change does, not when you undo;
- when it would take away a value somebody has put there;
- for a sort or "Remove duplicates" of your own, when something has been typed since in a column right beside the table;
- now and then although it would do no harm: when somebody has changed every cell of a row at once, in a one-column list with few different words, when you inserted a row or column and somebody typed in the one right behind it before they had yours, such as offline or just after opening the note, or for an undo of a cut when somebody has emptied or moved everything in a row or column;
- now and then when somebody has only just commented on a cell or formatted it: then try again a moment later.

As long as an undo isn't made, the ones before it can't be made either. Nothing in the spreadsheet is lost by that. What you do after their change can be undone as usual.

*What to do:* change it back by hand. The version history may have the old value. If somebody has only just inserted, moved or sorted rows and you both have the spreadsheet open, they can undo that, and yours can then usually be made again. That doesn't help after they've deleted rows or removed duplicates, nor for a filter, a chart, merged cells, a named range, or the size, hiding or freezing of rows and columns of your own.

**Your undo history ends in a long table.** In a table of more than about a hundred rows, changes made while you weren't connected can end the undo history on both sides. You're told: "your earlier changes can't be undone any more: a change that touched many cells of this spreadsheet was combined with another one."

After such a merge, the note's text can hold leftover rows that begin with `|` in the middle of the lines that begin with `{`. In a sheet with more than 5,000 cells in use, they're lines such as `D71: 250` instead. Oxidian ignores them and doesn't show them.

*What to do:* change cells back by hand. You can delete the leftover rows: choose *Open as Markdown* in the note's menu, and take out only the rows with `|` that stand above the closing ` ``` ` line. The table below that line belongs there, so leave it.

## Sorting, moving and cutting

**One row stands twice.** Two people insert, delete or move rows, or both undo deleting the same row, before they know of each other.

*What to do:* compare the two first, then delete one.

**A cell you changed or cleared holds its old content again,** such as a formula. You change or clear it, and you and somebody else both change rows before you know of each other. You're told that your text wasn't saved, but nobody is told if you had cleared the cell. The same can happen to a formula you typed after somebody had sorted, when you change or clear it just as they undo the sort.

*What to do:* look at the cell again once you have each other's changes, and type or clear it again.

**A value you typed over a formula ends up beside another record.** You delete a column with formulas and undo that, and type over one of them while somebody else undoes a sort. The formula is then back where you typed. A notice may say that your value wasn't saved, though it's there.

*What to do:* look for your value in the rows nearby, and move it.

**Notes end up beside other rows.** When you undo a sort, notes in a column past an empty one stay where they are.

*What to do:* keep notes in the column right beside the table, and include them if you select the range yourself.

**A formula reads other cells in a very large spreadsheet.** You type it while somebody changes rows, in a spreadsheet so large that it syncs in parts.

*What to do:* wait until the change is done before you type formulas, and check the ones you typed meanwhile.

**A formula reads empty cells after the undo of a cut.** Somebody else's formula reads the cells where you had pasted, and you undo the cut. Nobody is told.

*What to do:* before you undo a cut, look whether a formula reads the pasted cells. If it already happened, correct the formula.

**Undoing a cut loses the value, or leaves it twice.** This happens if somebody else has changed one of the cut's two cells since:
- If they coloured, commented on or typed in the empty cell you had cut the value from, your undo removes the value from the sheet, for everybody.
- If they coloured or commented on the cell you had pasted it into, the value is back in its first cell and stays in the other one, too.
- If they cut it on to another cell, it's back in its first cell and stays in theirs, too. Nobody is told.

In the first two cases, you're told only that your undo left that cell as it is. A redo of the cut does the same the other way round. If rows have moved since, the undo or redo isn't made, and you're told why.

*What to do:* before you undo or redo a cut, look whether somebody has changed one of its two cells. If the value is gone, or stands twice after they coloured or commented on a cell, press redo straight away, or undo if it was a redo. The value is then where it was before. If they had cut it on, decide which of the two stays, and clear the other.

**A cut value is nowhere.** You cut a value, somebody types over it where you pasted it, and you undo the cut and redo it.

*What to do:* undo again, and the value is back.

**A total leaves out a row you've moved.** You move a row, and it lands first or last in the range a formula covers, such as `=SUM(B2:B4)`. That row is then no longer counted. The same goes for named ranges. It happens when you're alone in the spreadsheet, too, and nobody is told.

*What to do:* let a total begin at the title row and end at an empty row below the last record, such as `=SUM(B1:B5)` for records in rows 2 to 4. Then you can move the records in any way. A title that's a number would be added, and `COUNTA` counts any title: for those, leave an empty row above the records and begin there.

**Merged cells come apart or get smaller.** You move a row into, out of or within cells that are merged over several rows. The same goes for columns, with cells merged over several columns. It happens when you're alone in the spreadsheet, too. No text is lost: it stays with the row it was stored in, usually the first of the merged ones.

*What to do:* undo the move, and the merge is back. Moving the row back doesn't restore it. If you want to move merged cells, move all their rows together.

## Two people in one cell, or typing at the same moment

**Your typing ends.** Text you're typing while somebody else moves rows often stays with its record. Where Oxidian can't tell which one that is, the typing ends and a notice quotes it. It can still end up in another row or column, or be lost, without a word, if somebody's change and your text cross, such as offline or just after one of you has opened the spreadsheet. If somebody deletes the row or column you're typing in at that moment, what you typed goes with it, and you're not always told. The version history may not have it. The last column is an exception: if it held nothing but its title, your text stays beside its record, in a column without a title.

*What to do:* copy the text from the notice and enter it again in the right row. Ask before you delete a row or column somebody may be working in.

**What you typed in an emptied row isn't saved.** Somebody uses "Remove duplicates", you type in a row it emptied, and they undo it at the same moment. A notice quotes your text.

*What to do:* copy the text from the notice and enter it again in an empty row.

**What you typed is gone after a change made elsewhere in the note.** Somebody changes rows through an embed or the note's text while you type in the open spreadsheet, though you're both connected. What you typed can be gone, and with it a cell nobody had touched. Your cell then shows its old value again. Nobody is told that something is missing. You may only read that "your earlier changes can't be undone any more: this spreadsheet was changed elsewhere in a part this version of Oxidian can't read." The other person reads nothing.

*What to do:* type both values into their cells again. You can still read them in the note: choose *Open as Markdown* in its menu, and look among the lines that begin with `{` for one that starts in the middle of another. For example:

```
{"sheet":"s1","cell":"A{"sheet":"s1","cell":"B6","input":"250"}
4","input":"Anna"}
```

Here `250` is what you typed, and `Anna` stood in the other cell. The spreadsheet doesn't bring them back by itself. While somebody else is working in a spreadsheet, change rows and columns only in the opened sheet itself.

**A row you added through an embed is missing.** You add it while somebody else is typing in the open spreadsheet. A notice tells you that sync kept both versions of the note; the other person isn't told.

*What to do:* look for a conflict copy beside the note, named like `Budget (conflict Anna 2026-12-22 0839).md`. Your row is in it. Add only that row again, in the opened sheet itself. Don't put the copy in place of the note, because what the other person typed just before is missing from it.

**Only one of two changes is kept.** Two people change the same cell at the same moment. The other person isn't always told, and on any sheet but the first in the spreadsheet, usually nobody is. A colour, a number format, bold or a comment counts as a change too: what you typed can be gone even if the other person only coloured the cell. If you clear or cut a cell just as somebody colours it, its old content can come back.

*What to do:* agree who works in which cells. Look at the cell again after a moment. Type the value again if it isn't yours, or clear the cell again if its old content is back.

**A cell shows a mix of two values,** such as 2540 from 25 and 40. Two people change the same cell at the same moment or while offline, both in an embedded sheet, in a spreadsheet block in a note or in the file itself. A value can also end up in the wrong cell. Nobody is told.

*What to do:* type the value again. When several of you work in one spreadsheet, all open it in a tab of its own. Use a spreadsheet note for that, not a block in a note.

**A cell ends up empty.** Two people change it at the same moment or while offline. If one of them cleared it, the cell after it can end up empty too. Nobody is told.

*What to do:* type the value again. The version history may have a value that had stood there for a while.

**A value or formula nobody touched disappears.** One person types while another inserts, deletes, moves or sorts rows, or inserts, deletes or moves columns, before they know of each other. It happens where several rows hold the same value, such as 0 or "Yes", or the same formula filled down: you replace it in one row, somebody's change moves another row to that spot, and what stood in that row goes too. This happens above all when one of you is offline, no matter which of you types and which changes rows, and any change of rows can do it. Nobody is told.

*What to do:* after changing rows or columns while somebody else is typing, and after one of you has worked offline, look at the columns where many rows hold the same value or a formula filled down. Type a missing value again, or fill the formula down again. The version history may have it.

**A formula reads another cell than you meant.** You type it while somebody else sorts, uses "Remove duplicates" or undoes either. It can also turn into `#REF!`. That happens, too, when somebody deletes a row your formula reads and undoes that just as you type it. The same can happen to a formula you type after they've sorted or used "Remove duplicates", once they undo that: it can then read other rows.

A sort or "Remove duplicates" can also do this to a formula that was there before, even when you're alone in the spreadsheet. It moves the formula as if you had copied it: the formula goes on reading its own row, but a cell it read in another row is then another one. A formula beside the table goes on reading the same place, where another record may stand now. Nobody is told.

*What to do:* after somebody else has sorted, removed duplicates or deleted rows, or undone that, look at the formulas you've typed since, and correct the ones that read other cells. For a fixed cell outside the table, write `$` in the formula, such as `$H$1`.

**A value ends up beside another record when three people act at once,** two of them changing rows or columns while the third types.

*What to do:* look whether your value stands in the right row, and move it if it doesn't.

**A value disappears when three people act at once.** Somebody changes rows or columns, a second person types before their device has it, and a third changes some cell at that moment. The second person's text stands in the wrong cell for a moment, on top of another value. It then moves to its right place, but the value it covered can be gone for everybody: its cell is empty, or holds the second person's text as well. Nobody is told.

*What to do:* if you see a value turn into somebody else's text, don't change anything until it has turned back. If the cell stays empty or keeps the other text, type the value again. The version history may have it.

## Files and other programs

**What a program writes is lost, or what you typed.** A program, an AI agent or another editor writes the spreadsheet's file while the sheet is open in Oxidian. It can happen to one person alone, too. Nobody is told what is lost:

- if it writes just before the sheet is saved, about two seconds after the last key, everything it wrote can be lost;
- if it has read the file before you typed something, and writes it afterwards, your cell can go back to its old value, whatever the program changed;
- if it changes rows or writes the whole file anew, what you've just typed can be gone, and with it a cell nobody had touched. After a change of rows it can also stand beside another record, in place of that record's own value;
- if it changes the very cell you're typing in, one of the two values can be lost, or both.

*What to do:* close the spreadsheet on every device before a program or an AI agent changes its file, and open it again when it's done. If the spreadsheet has to stay open, wait a few seconds after the last entry before you start the program, and let nobody type in it, on any device, until the program is done and you see its change in the spreadsheet.

If a value you typed is gone, type it again. The version history usually doesn't have it, as it keeps a version only about every ten minutes while a note is being edited. It may have an older value that another one has replaced. After a change of rows, or of the whole file, a lost value can sometimes still be read in the note, as described above for a change through an embed. If the program's change is missing, look for a conflict copy beside the note, or let the program make the change again.

**What you typed is lost after a failed save.** The disk refuses a save, for instance because a virus scanner holds the file, and a program then writes the file. Nobody is told.

*What to do:* if Obsidian says that it couldn't save, look at the values you typed last, and type them again if they're gone.
