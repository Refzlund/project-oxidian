---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

What you write in a note that you may only read, or paste into one that gets too large, is no longer lost when the connection drops at that very moment. The words stay in the note until you are connected again. Then they are kept in `.oxidian/unsaved/`, and you are told. The same goes when you choose "Don't keep on this device" for the note at that moment: it leaves once your words are kept.
