---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

Programs that ask whether files are on the server (docs/sync-status.md): a note that another program has locked no longer makes the other files in the question look as if the server were out of reach. And in a vault on a network drive each file is read anew for every question, as Windows tells of changes made on other computers only seconds later.
