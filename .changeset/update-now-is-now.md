---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

"Update now" in Settings → Oxidian → Updates no longer waits for sync to be done with everything. It works in the middle of a vault's first sync, also when the same update is already waiting there to be installed by itself. It works while your server gives no answer, and when another version that was on its way from your vault doesn't arrive. The older version in your vault isn't put back over it, even if this device hadn't heard of that one yet. While it works, the page says what it's doing, what you can do if it doesn't go on, and if the update couldn't be installed, why.

When an older Oxidian on a phone updated itself in the middle of the vault's first sync, the new version now stays too. Until now, the older one from your vault was put back over it.

An automatic update that waits for the first sync to end is no longer downloaded again each time Obsidian is opened.

The page also says how an update gets to your device and what it waits for, also after a restart, and whether sync runs on this device at all. Where it doesn't, because the device was removed from the vault, say, the update isn't announced as coming through sync any more: with automatic updates on, the device then installs it by itself.

Settings → Oxidian → Sync now says when a device was removed from the vault, when the server doesn't let it in, or when sync couldn't start, and what you can do. Until now it said that it was retrying, or starting.
