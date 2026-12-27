---
"@oxidian/server": patch
"@oxidian/notes": patch
"@oxidian/protocol": patch
---

When two people mark the same PDF for the first time, at the same moment or while one of them is offline, everybody's marks now end up in one annotations note. Until now each of them got a note of their own and didn't see the other's marks. The first annotations note of a PDF also reaches the others at once, without the second that a new note waits, and a mark that somebody deleted meanwhile stays deleted.

That is so when everybody may change the later one. Otherwise they stay two, as do two that belong to different versions of the PDF. Oxidian may still say that it made a conflict copy, an older one or when the PDF was moved meanwhile: that copy goes away by itself, and its marks are in the note. It stays when it has another version of a mark than the first note.

Very many marks drawn on a PDF while offline (about a megabyte of them) now all go in when the connection is back, with the PDF still open once Oxidian itself is updated too. Until now the server refused them, and they were only in a file in `.oxidian/unsaved`.
