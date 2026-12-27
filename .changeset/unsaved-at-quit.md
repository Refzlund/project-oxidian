---
"@oxidian/plugin": patch
---

When another program holds a note's file for a moment, so that Oxidian can't save your drawing or spreadsheet, quitting Obsidian right after no longer loses your changes.

- They're saved as Obsidian quits, if the file is free again by then. This covers a block after you pressed Done, and a drawing or spreadsheet whose tab you just closed.
- Quitting waits for a save that is still under way, also the last one of a tab you just closed.
- If the file was replaced by another one meanwhile, or a program keeps writing it, Oxidian tells you that your changes aren't in the note, and you can copy them.
