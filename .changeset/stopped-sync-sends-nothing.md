---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

An edit made while offline is no longer kept twice, once in the note and once in a conflict copy, when the vault's folder starts over right after Oxidian stops (closing Obsidian, unpairing, an update). Stopping now also ends the timers that send note edits, so nothing is sent or saved after Oxidian has stopped.
