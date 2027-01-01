---
"@oxidian/server": patch
---

While a vault on Cloudflare has more requests than it can work off, or starts anew after an update of the server, devices and the `oxidian` program are now told that the server failed for the moment. They were told that their request was malformed. Devices now soon stop and ask again a while later, where they went on through every file, which made the wait longer for everybody. A command of `oxidian` ends, as before, but no longer says that the request was malformed.
