---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
"@oxidian/notes": patch
"@oxidian/server": patch
---

Drawings: a shape that several people change at the same moment no longer disappears for all of them.

- Two people who moved, resized or typed in the same shape at once could see it vanish a moment later, though nobody had deleted it. Now one of the two changes is shown, the same one for everybody.
- When both had written words in it, whoever wrote the words that aren't shown is told, and can copy them.
- When one deletes a shape while another changes it, it stays, as it was changed.
- Everybody in the drawing needs this version for it to be sure. It's rarer as soon as one of them has it.
