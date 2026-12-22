---
"@oxidian/plugin": patch
---

A spreadsheet formula that turned into `#REF!` because you deleted a row or column it reads now comes back when you undo that, even if somebody has made its cell bold since; before, it stayed `#REF!`.

If they make the cell bold, or change it, at the same moment as you undo, the formula can still stay `#REF!` on both devices. Nobody is told, and after the next change by anybody the formula is gone for good, so type it again. That could already happen.
