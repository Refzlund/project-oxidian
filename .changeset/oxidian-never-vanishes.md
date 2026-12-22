---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

Oxidian no longer disappears from a phone after an update. It happened when the phone had updated Oxidian by itself and another device's version arrived through sync: the phone's own files were set aside as conflict copies until the new ones were in, and if Obsidian was closed before then, Obsidian no longer found Oxidian and it never started again. Now a plugin's files stay in place until the whole new version replaces them, and closing Obsidian part-way through leaves a plugin that loads: the update is finished the next time Obsidian starts. The same goes for other plugins and for the list of plugins that are turned on.

- Your version of a plugin that gave way to the vault's is kept in `.oxidian/unsaved/`, not beside the plugin, and isn't sent to your other devices. Each one is kept under its own name with the date in it, up to the last five of a file, also when you save one while the new ones are going in. Of Oxidian itself, only the last one is kept.
- Sync never removes Oxidian's own files from a device, whatever happened to them on another one.
- A plugin's update goes in as soon as its files have arrived, not after everything else has synced. If one of them can't be written, the plugin goes back to its old version whole, whatever the failed write left there, and it is tried again.
- Over mobile data, a plugin's large and small files wait for Wi-Fi together. Since 0.7.0 the small ones could go ahead, which left half an update on the phone or in the vault. The hourly limit now counts them together too.
- On a phone, only Oxidian's own update is sent to the vault. If Oxidian's files are put back by the phone app, or copied there by hand, the vault's version replaces them, so an older copy never spreads to your other devices. The first time a phone starts with this version there is no telling how it got there, so then the higher version number wins. That also lets phones without a computer in the vault update to this version.
- A file that sync was replacing when Obsidian was closed, or that another program kept open on Windows, is no longer taken for a file you deleted. It is put back, and stays on your other devices.
- What Obsidian saves into a picture, canvas or other file in the very moment sync replaces it is no longer lost. If it lands just as the new version goes in, it becomes the newest version, and the other one is in the file's version history. Another program's save can still be lost if it lands between sync's last look at the file and the new one taking its place.
- Files sync is still writing (ending in `.oxidian-part` or `.oxidian-old`) are never uploaded, and ones that were left behind are cleared once their file is in its place.
- "Check for updates" checks that each file was written whole before Oxidian reloads, puts the old version back if one wasn't, and says so if the reload fails.
- When the vault's version of Oxidian doesn't work with your sync server, a device can still update itself to one that does. So can a device where sync can't start.
- Leftover conflict copies of Oxidian's code in its own folder are moved to `.oxidian/unsaved/`.
