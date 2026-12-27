---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
"@oxidian/notes": patch
"@oxidian/drawing": patch
"@oxidian/content": patch
"@oxidian/server": patch
---

Drawings: a shape that several people change at the same moment no longer disappears for all of them.

- Two people who moved, resized or typed in the same shape at once could see it vanish a moment later, though nobody had deleted it. Now one of the two changes is shown, the same one for everybody.
- When both had written words in it, you are told of the words that aren't shown, and can copy them: once: if you wrote them, when you open the drawing, or when a change of yours takes them out of the note.
- When one deletes a shape while another changes it, it stays, as it was changed.
- This is for drawings opened as a note of their own. Everybody in the drawing needs this version. It's rarer as soon as one of them has it. (In a note with Windows line endings it can still happen, seldom.)
