---
"@oxidian/cli": patch
---

`oxidian join` in a folder that is joined already answers at once while an `oxidian add` still brings files there: it waited until all of them were here, minutes for a large folder, and then started the background process anew. That process now simply goes on, unless something about the folder changes: a new key, other rights, another version of the program, another proxy to reach the server by, or an option that says so.
