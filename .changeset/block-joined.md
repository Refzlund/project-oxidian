---
"@oxidian/plugin": patch
---

When somebody else, or another program, changes the same drawing or spreadsheet block in a note while you're editing it, both changes are now kept.

- Before, the two were joined as plain text. That could put a value into the wrong cell, move the wrong shape, or lose one of the two.
- If you both changed the same shape or cell, the version that is in the note already stays, and the rest of yours is added. Oxidian tells you, and you can copy yours. It now does so for an embedded drawing or spreadsheet too.
- If somebody renames a tab, a formula you're typing meanwhile follows, also if they give two tabs each other's name. If you both rename one tab, or give two tabs the same name, their names stay and Oxidian tells you. If you both add a tab of the same name, yours is called "New (2)".
- If somebody deletes the tab you're typing in, it stays deleted. If you delete a tab that somebody else is typing in, it stays, with all that's on it. Oxidian tells you both times, and you can copy yours.
- If somebody deletes a tab and gives its name to another, or clears a cell that you only make bold, that stays so. A formula always reads the tab that was meant.
- If somebody takes off a filter, or takes out a chart, while you change it, it stays gone, and Oxidian tells you.
- If rows, columns or cells were moved meanwhile, or it looks that way, the two aren't joined. The note keeps the other version. Oxidian tells you, and you can copy yours. Rows that all read the same, such as counts of 0, can be filled in by both of you. This also holds for an embedded spreadsheet, which then shows the other version and goes on from there.
- Where a later try can't help either, Done tells you at once and lets you copy yours, instead of asking you to press it again.
- If you go on drawing in an embedded drawing while it's being saved, what others changed in it just before stays too.
- If you move a drawing or spreadsheet to a note of its own, or turn a spreadsheet into a table, what others changed in it just before comes along.
- If moving a drawing or spreadsheet to a note of its own fails, or turning a spreadsheet into a table does, it stays in the note with what you changed in it.
