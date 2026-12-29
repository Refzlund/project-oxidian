---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

Programs that ask Oxidian many small things at once (docs/sync-status.md) wait less for one another. Questions about up to ten small files each now share a request to the server, and so do questions about folders that ask the same: who sees them, or whether an AI gets them. Each had a request of its own before, some seconds apart when there were many. Of folders, only so many go together that each is looked at as closely as before. A question about files that also asks who sees them still has its own.
