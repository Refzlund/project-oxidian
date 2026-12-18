---
"@oxidian/server": patch
---

Someone who may only read a note can no longer show the others a preview of a change, or a pointer drag, in it. The server now drops what a read-only person has in hand from the presence it passes on, and keeps their name, place and cursor. Devices running the new drawing previews need this server release for that protection; until it's deployed, the plugin still draws a reader's embed, picture or PDF preview only as an empty box.
