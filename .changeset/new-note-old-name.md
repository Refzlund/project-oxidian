---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

Renaming a note while there is no connection (or a slow one) and then making a new one with its old name, as "New note" does with "Untitled", no longer mixes the two up. The renamed note was shown empty to everybody else, or with what was typed into the new one, for as long as the new one was open, and opening it on the same device then lost its text there too. The same goes for a folder that is renamed while another one gets its old name.
