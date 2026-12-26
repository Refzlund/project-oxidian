---
"@oxidian/server": patch
"@oxidian/sync-client": patch
"@oxidian/protocol": patch
---

When an AI on a machine of its own changes a file and renames it in the same step, your vault no longer ends up with neither of the two. If its access has your Private files, the new file goes to your vault right away, and waits there until you share it wherever others would see it. If not, it goes right away when everyone who will see it there sees the old one too. Otherwise it waits on that machine as before, but now the old file stays in your vault until it's settled: `oxidian status` and `oxidian flush` say so, with the command that does it. The program on those machines has to be the new one for this.
