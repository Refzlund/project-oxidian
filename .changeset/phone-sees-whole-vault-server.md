---
"@oxidian/server": patch
---

A paired phone's key may now read any file its person may, not only the folders chosen when it was paired. Sharing rules still decide: a note that is private, or hidden from that person by a rule, stays out of the phone's answers, its live updates and its note search. The phone still downloads only what its own subscriptions ask for. Its edits follow the person's rights too: it can tick to-dos and change properties in any note they may edit, and make notes and handwriting anywhere they may make notes from Obsidian. Note search (`notes/find`) now covers every note the person may see, page by page (`next`), with no 200-note limit; it can also look up one note by `id`, and list other kinds of file with `kinds`. Older Obsidian versions that still send folders when pairing a phone keep working: the folders are ignored. The call that changed a phone's folders is gone.
