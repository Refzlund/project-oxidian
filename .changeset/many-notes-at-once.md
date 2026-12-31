---
"@oxidian/protocol": patch
"@oxidian/sync-client": patch
"@oxidian/cli": patch
---

`oxidian add` on a machine that joined a vault, and a device that keeps a folder again, now get many notes and small files with one request, up to 200 notes or 32 files, where each took a request of its own. Where each answer takes a quarter of a second, a folder of 400 small files comes down in about 2 seconds instead of 100. On a slow line fewer come at once, so that a phone that is open for a few seconds only gets on with it each time. An older server that doesn't know the question for many notes gives them one by one, as before.
