---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

When files are missing on your device and Oxidian asks about them, you can now choose "Bring them back" in its settings: they come down again from your server. Without a connection they come as soon as there is one. The other choice is still to delete them everywhere. A file that can't be written on your device, because the disk is full say, is named in the sync status, and comes once it can be.

The notice that asks about missing files goes away by itself once they are back or you have answered, and comes again only when more are missing. Files in a folder that can't be looked at no longer count as in sync.
