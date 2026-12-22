---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

A file that is kept on demand is no longer deleted or emptied for everyone when Obsidian is closed or crashes while its space is being freed, or when the disk refuses part-way (the file is open in another program, or there is no room). At the next start the file is on demand again, or still whole, and it opens as usual. The same goes for a new file arriving on demand, for the properties of one changing on another device, and for one being deleted there. If you put something else in the file's place meanwhile, that is the new version; what you wrote into a note is kept as a conflict copy, and Oxidian says so. A file that an earlier Oxidian left like this is put right at the first start, or as soon as Oxidian can look at it, if that hasn't been sent as a deletion yet and Oxidian can tell it from one you emptied yourself. A file on demand that you deleted with Obsidian closed just before the update can come back at that start, once, if a download of it was cut short earlier.
