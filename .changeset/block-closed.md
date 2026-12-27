---
"@oxidian/plugin": patch
---

What you change in a drawing or spreadsheet block in a note is now saved when you close the note without pressing Done.

- Before, everything since you pressed Edit could be lost without a word. It happened when anything else in the note had changed in the last two seconds or so, by you or by somebody else.
- It's also saved when Obsidian quits, and when the note was renamed or moved while you were editing. A text or a cell you were still typing is saved with it.
- If the note was deleted meanwhile, or its file can't be written, Oxidian tells you that your changes aren't in it, and you can copy them.
- When Obsidian quits, your last changes in an embedded drawing or spreadsheet, and in a PDF, are saved too.

Two things aren't covered yet. If somebody else changes the same block while you're editing it, changes can still be lost. And if your phone ends Obsidian in the background, what you did since Edit is lost, so press Done before you switch to another app.
