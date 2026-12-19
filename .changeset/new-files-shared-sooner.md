---
"@oxidian/server": patch
"@oxidian/protocol": patch
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

New files reach the people you share them with in about a second instead of 30 seconds: notes made with their text (a paste, a template, a PDF's companion note, a drawing, a new spreadsheet) and attachments such as a pasted picture. A note you make empty is still held while you type its name and first words, so there's time to add `Private: true`, even when Oxidian reads it only after you've started typing, and renaming it or moving it to another folder starts the wait again; closing its tab shares it at once (switching it to Reading view, or to another note in the same tab, doesn't), and you can set how long it's held in the sharing settings ("Hold my new notes from others while I type their name": 30 seconds, 5 seconds or off). A pasted picture still waits for the embed in its note, so a picture pasted into a private note is never shown.

This needs the server update that comes with this release; until your server has it, new files are held for 30 seconds as before. Devices still on an older Oxidian keep the 30-second hold for the files they make.
