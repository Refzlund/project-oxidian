---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

In a spreadsheet that several people have open, everyone sees what someone types in a cell as they type it, letter by letter, over the cell and in the formula bar. Until now a cell showed only after Enter.

- What is typed isn't in the note until it is entered. Escape takes it away for everyone at once. Closing the note enters it, as before. When the connection breaks off in the middle, it goes by itself: after about two seconds, or up to twelve when nothing more was typed for a while.
- When rows or columns are moved, inserted or sorted meanwhile, the text stays with its own row. Where Oxidian can't be certain which row that is, it hides the text for a moment.
- Two people can type in the same cell. Each keeps their own text, and what is entered last stands.
- Someone with an older version of Oxidian goes on as before: they see who is typing where, and the text once it is entered.
