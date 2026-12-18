---
"@oxidian/plugin": patch
---

Oxidian now leaves a small note in each vault folder it syncs (`.oxidian/paired.json`, which never syncs) saying which server, vault and person it syncs it as, and removes it when the device unpairs or is removed. The phone app reads notes from a vault on the same phone only while that note names its own vault and person.
