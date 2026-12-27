---
"@oxidian/plugin": patch
"@oxidian/drawing": patch
"@oxidian/notes": patch
"@oxidian/content": patch
---

Drawings: several people can change a drawing with Windows line endings at the same moment without losing a shape.

- Such a note was saved by another program on Windows. Two people who made their first change to it at once could lose a shape, seldom, and more often if the note had no texts yet or had line endings of both kinds.
- When a program saves an open drawing with Windows line endings, what somebody else changes at that moment stays.
- Everybody in the drawing needs this version for that. When two people make the very first change to such a note at once, one of the two changes may still not be shown.
