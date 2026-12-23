---
"@oxidian/plugin": patch
"@oxidian/protocol": patch
---

A formula whose result was too large to be a date, such as a date times 86400, could stop the spreadsheet on a device: nothing typed there after it was saved or reached anybody else, and nothing said so. Such a result now shows as a plain number. If working out a formula fails altogether, its cell shows `#ERROR!`, and that formula no longer stops the spreadsheet. Everybody who shares spreadsheets should update: an older version still stops at such a cell, and can later write its old state over what the others typed.
