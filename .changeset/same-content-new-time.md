---
'@oxidian/sync-client': patch
'@oxidian/cli': patch
'@oxidian/plugin': patch
---

Files that something wrote again just as they were (a folder copied over itself, a backup put back, a tool that writes all its files anew) are read and compared with the server once. Until now that was done again every time sync looked through the vault, for good: with many such files the `oxidian` program was busy for minutes at a time, and every `oxidian flush` waited for it. Notes were never affected. Also, a file that is written twice within the same moment, while the server takes long to answer, no longer keeps its second version on that computer alone.
