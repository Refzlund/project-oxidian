---
'@oxidian/paths': patch
'@oxidian/cli': patch
---

The `oxidian` program needs a fraction of the processor time for a look through a folder with some thousand files. Whether a file is left out (`.oxidianignore`, what is left out by itself, a project's build output) is found once for each folder, not again for every file below it. What is left out is the same as before.
