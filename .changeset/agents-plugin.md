---
"@oxidian/plugin": minor
---

AI agents: under Settings → Sync → Agents, give an agent its own folders and copy the instruction that lets it in. See what it made since you last looked, where it's working now and which computers it uses; change it, give it a new key or end it. Look at the changes it proposes in a lane, then merge or discard them. A folder's menu can keep its files exactly as written (never merged or edited live), and free a folder an agent has taken. Shutting a device out offers to end the agents added on it. Needs a server that knows agents; an older one says so.

Sync never writes a file through another name of a hidden folder (such as `OBSIDI~1` on Windows).

Fixed: an edit made just before Obsidian closed, on a network that lets no live connection through, was taken for sent when it wasn't. A second change the server refuses no longer replaces the copy kept of the first in `.oxidian/unsaved/`. Turning a synced folder into a Git repository is no longer taken for deleting its files. A note you may only read, once words had been deleted from it, never came to a new device of yours; it does now.
