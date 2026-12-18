---
"@oxidian/protocol": patch
"@oxidian/sync-client": patch
"@oxidian/server": patch
---

A file that isn't a note can have a live presence of its own: an awareness with no document, which the server passes on to everyone with the file open who may read it. PDFs use it, so people see each other's pointers in a PDF whether or not it has a companion note yet. The file keeps syncing as a file meanwhile. An older server ignores the request, and nothing else is held up by it.
