---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

When a program adds a line to a log or another plain text file that this device keeps on demand and hasn't downloaded, that line no longer replaces the whole file for everybody. The line is moved to `.oxidian/unsaved` on this device, a notice says where, and the whole file is downloaded. On Windows this can wait until the program closes the file. When a program saves the whole file with a change in it, the change syncs as before. Canvases, SVG pictures and HTML pages also work as before; a JSON, XML or CSS file that is saved with something quite different in it is kept aside too.
