---
"@oxidian/sync-client": patch
"@oxidian/protocol": patch
"@oxidian/plugin": patch
---

Creating, deleting or moving a file shows on your other devices within a second or two, as note edits already do, in more of the cases where it used to take up to a minute: a device whose connection dropped reconnects as soon as the network returns or Obsidian comes back to the front, and reads the server's changes every 10 seconds until it has; a change from another device is applied between files during a long sync instead of after all of them; and a file kept "On demand" that is deleted or moved goes to the server at once rather than at the next rescan. Files now sync several at a time (four on a computer, two on a phone), and new files go up in batches of up to 200, including many files made at once in the vault (a paste, a sync tool), which takes far fewer requests. A file just downloaded is no longer asked about again on the next sync.
