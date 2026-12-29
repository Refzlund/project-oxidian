---
"@oxidian/plugin": patch
"@oxidian/server": patch
"@oxidian/drawing": patch
"@oxidian/metadata": patch
---

A line in a drawing that Oxidian can't read stays in the note as it is, also when its data is nested far too deep: whatever else was drawn beside such a line couldn't be saved. If it is the line with the drawing's own settings, those that can be read still count. The same goes for handwriting from the phone. What a drawing shows is read alike in the plugin and on the server.

A copy nested that deep isn't pasted into a drawing as shapes any more.
