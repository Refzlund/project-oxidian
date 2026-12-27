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
- When both had written words in it, only one person's words are shown. The other person is told so.
- Whoever opens the drawing while words are hidden in it is told as well. So is whoever changes the shape in a way that takes those words out of the note.
- The notice shows the hidden words, and you can copy them. Now and then it comes twice. It doesn't come if you wrote the words and then closed and opened the drawing again before the other person's change reached you.
- When one deletes a shape while another changes it, it stays, as it was changed.
- This is for drawings opened as a note of their own. Everybody in the drawing needs this version. It's rarer as soon as one of them has it. (In a note with Windows line endings it can still happen, seldom.)
