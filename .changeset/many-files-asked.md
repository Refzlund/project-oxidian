---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
"@oxidian/content": patch
---

Programs that ask Oxidian whether files are on the server (docs/sync-status.md) hear it much sooner when they ask about many files.

- A question about one file no longer waits until a question about hundreds is through.
- Files that haven't changed since they were last read for a question aren't read again. The server is still asked about them each time.
- While files are still being read, the answer already tells what was found, and `checked` says how many files were looked at.
