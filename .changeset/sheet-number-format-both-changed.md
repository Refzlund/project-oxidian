---
"@oxidian/plugin": patch
---

A percentage or date typed in a spreadsheet no longer turns into a plain number (50% into 0.5) when one person removes the cell's number format and another changes its decimals at the same moment. A cell this has already happened to shows 50%, or the date, again, also in charts and in CSV and Excel exports.
