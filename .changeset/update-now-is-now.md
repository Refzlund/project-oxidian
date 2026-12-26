---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

"Update now" in Settings → Oxidian → Updates no longer waits for sync to be done with everything. It works in the middle of a vault's first sync, and when another version that was on its way from your vault doesn't arrive. The older version in your vault isn't put back over it. While it works, the page says what it's doing, and if the update couldn't be installed, why.

The page also says how an update gets to your device and what it waits for, also after a restart, and whether sync runs on this device at all. Where it doesn't, because the device was removed from the vault, say, the update isn't announced as coming through sync any more: with automatic updates on, the device then installs it by itself.

Settings → Oxidian → Sync now says when a device was removed from the vault, when the server doesn't let it in, or when sync couldn't start, and what you can do. Until now it said that it was retrying, or starting.
