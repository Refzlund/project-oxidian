---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

A picture, PDF, canvas or other file you save while another device's version of it is coming down is no longer written over. Changes to different cards of a canvas are put together. Otherwise both versions are kept, one of them as a conflict copy, and Oxidian says so on the device that saved. A file saved again and again during a download gets one conflict copy, and the download isn't started over. Renaming the file meanwhile no longer leaves two of it, unless sync was just about to look through the whole vault. Restoring an old version while the file is being saved puts the old version beside it. A save that lands in the few milliseconds in which the new file replaces the old one can still be lost, whichever program makes it, Obsidian included.
