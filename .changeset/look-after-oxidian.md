---
"@oxidian/app": minor
---

The app looks after Oxidian in the vault on your phone. When Oxidian's files there go missing or are damaged, Obsidian can't start it and Oxidian can't mend itself, so the app now puts it back: from the last good copy it keeps, or from the latest release. It tells you when it did, and never brings back an Oxidian you uninstalled. It doesn't install an older release that could lose its files again: the start screen then says that it waits for a newer one. For a vault the app may not write to (one installed with app 0.2, say), the start screen shows "Oxidian is missing from your vault" with Repair, which asks for the folder once.
