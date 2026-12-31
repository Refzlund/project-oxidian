---
'@oxidian/server': patch
'@oxidian/sync-client': patch
'@oxidian/cli': patch
---

A workspace's new machine is ready much sooner in a vault with a long history, and many of them joining at once hold up everybody else less. In an empty folder, `oxidian` used to read all that ever happened in the vault before it did anything else: with 20,000 changes, over a slow line, that took 18 seconds. Now it begins with the vault as it is, which takes 2 seconds there (7 for a workspace that may see Private files, as the server then looks through the changes for it). It learns of whatever happens from then on, as before. With `--use-existing`, or when there are files in the folder by then, it still reads everything. The server has to be updated too.
