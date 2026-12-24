---
'@oxidian/plugin': patch
'@oxidian/sync-client': patch
---

What another program writes into a file that is open in a tab goes to others the same way as when the file isn't open. This holds for notes, tables, drawings and the annotations of a PDF.

- An ordinary edit, a formatter or `git checkout` reaches others at once, together with what you are typing.
- When a program puts one of your Private notes over an open one of yours, the open one goes to your deleted files and the tab shows the Private one. What you type from then on goes into that one. If the open one is somebody else's, or was written in a moment before, it stays where it is, and yours gets a name beside it.
- A note in two panes that you save by hand while you type has each word once.
