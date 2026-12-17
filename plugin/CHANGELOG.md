# @oxidian/plugin

## 0.4.1

### Patch Changes

- 7945fb5: Calendar: the layout button stays in one place when you switch layouts, so a second click lands on it again.

## 0.4.0

### Minor Changes

- 8fc803a: A calendar in a base is now one view, **Calendar**, that switches between Day, Week, Month and Schedule from a button in its toolbar, keeping the date on screen. "Opens on" in the view's options sets the layout a new tab shows (Month by default), and each tab remembers the layout it was left on, across restarts. The old Month, Week and day, and Schedule views in every base are turned into Calendar views that open on the layout they were, keeping their names and options. Update Oxidian on every device together: an older Oxidian shows the new view as an unknown type.

## 0.3.1

### Patch Changes

- c85b389: A click on a `[[link]]` in a spreadsheet cell opens it again. Ctrl/Cmd-click, Ctrl/Cmd+Alt-click and a middle click open it in a new tab, a split or a window, as Obsidian does in notes.

## 0.3.0

### Minor Changes

- dcd56b3: A spreadsheet cell's maths is drawn as maths while it is typed, in the cell and in the formula bar, also beside text and in `=` formulas, and stays drawn when the caret leaves it.
