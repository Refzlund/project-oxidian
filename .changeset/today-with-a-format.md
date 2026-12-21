---
"@oxidian/plugin": minor
---

`TODAY` and `NOW` take a date format: `{{=TODAY("DD-MM-YYYY")}}` writes 21-12-2026 in a note, a drawing, a PDF's text box or a spreadsheet, and `NOW("D MMMM YYYY, HH:mm")` works the same way. The formats are the ones daily notes use, with words in [brackets]. A spreadsheet's own `TEXT(TODAY(), "dd-mm-yyyy")` still works, and exporting to Excel keeps such a date up to date there.
