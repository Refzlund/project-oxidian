---
"@oxidian/plugin": patch
---

In a spreadsheet, a cell made bold in one place and typed over in another now keeps both in some cases: the new text, in bold. The same goes for italic, strikethrough and highlight, and for taking them off. Until now one of the two was always lost.

- This is for a spreadsheet whose note was changed elsewhere, by another program or on another device, before what you did in it was saved.
- Where rows or columns may have been moved, inserted or sorted meanwhile, or another cell of the same row or column was changed as well, Oxidian doesn't put the two together, so that nothing lands in the wrong cell. It keeps your version of the cell, as before.
- Two changes that were both saved before they met still end up as one of the two: made on two devices while one was offline, or by two people at the very same moment. And a spreadsheet block edited in a note's text (not an embedded spreadsheet) still isn't saved when that block was changed elsewhere.
