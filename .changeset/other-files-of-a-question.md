---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

Programs that ask whether files are on the server (docs/sync-status.md):

- A note that another program has locked no longer makes the other files in the question look as if the server were out of reach.
- An answer that was left from before is taken away before a new question of the same name is answered.
- In a vault on a Windows network drive each file is read anew for every question, as Windows tells of changes made on other computers only seconds later.
