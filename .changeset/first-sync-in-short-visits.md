---
"@oxidian/sync-client": patch
"@oxidian/server": patch
---

A vault's first sync on a phone goes on where it stopped, however briefly Obsidian is open each time. Until now it kept its place only after every 500 changes in the vault. When Obsidian was closed before that, the next start began the same 500 again: the rest of the vault never came, an update of Oxidian neither, and what was written on that phone wasn't sent.

A server with this version helps phones with an older Oxidian too: on their first sync they keep their place after every 50 changes.
