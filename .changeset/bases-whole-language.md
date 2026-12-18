---
"@oxidian/server": patch
---

The server now applies a calendar view's filter the way Obsidian 1.15.1 does, for the whole Bases language: every function and method, `*`, `/` and `%`, list items such as `x[0]`, regular expressions, and dates with time zones and daylight saving. Links are compared by the file they lead to, so a filter like `For != link("Malte Arthur Refslund", "Arthur")` works on the phone. A link only ever leads to a file the person may see. When the phone says which base a view comes from, the base's formulas work in its filter and `this` means that base. A few things still can't be applied, such as `image()`, `icon()`, `html()`, `random()`, `file.ctime`, `file.backlinks`, a note's modified time and size, and the links of a note that Obsidian may read differently. A filter that would take the server too long is stopped part way. In all these cases the phone names what it couldn't apply in its warning line and shows more notes rather than fewer.
