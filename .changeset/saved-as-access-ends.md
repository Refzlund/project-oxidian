---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

If your access to a note ends just as you save it, what you wrote is kept on your device, in `.oxidian/unsaved/`, and Oxidian tells you where. Until now it could be lost when the save hadn't reached the server yet. Tables and other files were kept already.
