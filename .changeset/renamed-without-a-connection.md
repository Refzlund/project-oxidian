---
"@oxidian/sync-client": patch
"@oxidian/plugin": patch
---

A folder renamed without a connection no longer comes back beside the renamed one. Its files could end up in both places for everyone: when somebody edited them elsewhere meanwhile, when the folder was large, or when it was most of what the device had. A note moved on its own without a connection, and edited elsewhere meanwhile, lost that edit. What you rename or move is now sent as just that once you're connected again, so each file is there once, with its history, its sharing and every edit.
