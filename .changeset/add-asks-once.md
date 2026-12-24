---
"@oxidian/cli": patch
"@oxidian/sync-client": patch
---

`oxidian add` with many paths asks the server for its list of files once, not once for each path, and `oxidian drop` no longer asks for it for each path either. A folder with a Git repository in it that was taken off a device comes back when it's kept again, without a restart. In a big vault, an agent's computer that joins no longer keeps everybody else waiting.
