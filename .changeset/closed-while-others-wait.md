---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
"@oxidian/server": patch
---

A program that asks whether anybody else sees a folder gets its answer in a moment, also while Oxidian is busy.

- Until now anything that waited anywhere in the vault made that "unknown" for every folder: files on their way, or deletes that wait for your yes. After many new files that took minutes.
- Now it goes by the folder that is asked about, and by those above it. While a file in one of them is being moved or deleted, here or on another of your devices, it's still "unknown". So it is for a moment when anything in the vault is renamed just as the question is answered.
