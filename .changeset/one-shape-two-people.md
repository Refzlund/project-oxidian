---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
"@oxidian/notes": patch
"@oxidian/server": patch
---

Drawings: a shape that several people change at the same moment no longer disappears for all of them.

- Two people who moved, resized or typed in the same shape at once could see it vanish a moment later, though nobody had deleted it. Now one of the two changes is shown, the same one for everybody.
- When both had written words in it, you are told of the words that aren't shown, and can copy them: if you wrote them, or when you change that shape next, which takes them out of the note.
- When one deletes a shape while another changes it, it stays, as it was changed.
- In a drawing's note with Windows line endings, two people's changes at the same moment no longer hide those of one of them.
- This is for drawings opened as a note of their own. Everybody in the drawing needs this version for it to be sure. It's rarer as soon as one of them has it.
