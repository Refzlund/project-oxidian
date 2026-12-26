---
'@oxidian/app': patch
---

When the app installs your vault, it marks the folder as new before it writes anything else there, so an Obsidian that is opened meanwhile never takes it for an earlier vault in the same place.
