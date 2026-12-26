---
"@oxidian/plugin": patch
---

Programs on this computer that often ask Oxidian whether files are synced no longer wait longer and longer for it: at most some three seconds for each question to the server, and ten for a look at the whole vault. Who asks without a rest still waits longer.

An answer says `looked: true` once all is said but for what else on this computer waits, so nobody needs to wait for that. And the last answer says for each file whether others see it at that moment. See `docs/sync-status.md`.
