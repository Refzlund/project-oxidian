---
"@oxidian/plugin": patch
"@oxidian/protocol": patch
---

One cell no longer keeps a whole spreadsheet from being saved. A formula whose result was too large to be a date, such as a date times 86400, stopped the spreadsheet on that device: nothing typed after it was saved or reached anybody else, and nothing said so. Such a result now shows as a plain number. A formula that can't be worked out shows `#ERROR!`, and the rest of the spreadsheet goes on as usual. Everybody who shares spreadsheets should update: an older version still stops at such a cell, and can later write its old state over what the others typed.
