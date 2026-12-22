---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

What another program or plugin saves into a note around the moment you close its tab is no longer written over. It is merged with the note, or kept as a conflict copy, and Oxidian says so. The saves Obsidian itself made from that tab are still taken for yours. This goes for notes, spreadsheets and drawings. It doesn't go for the note that holds a PDF's marks: what another program saves into that as you close the PDF can still be written over. What someone else changed in those marks stays now, also when you close the PDF while sync is busy.
