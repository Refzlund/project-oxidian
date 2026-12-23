---
"@oxidian/server": minor
---

AI agents can work in your vault, held by the server to the folders you give them.

- **Only its folders.** What's outside them isn't there for an agent: no file, name, text or person, over any request or live message. In its folders it never gets notes you marked Private, nor a file you keep from somebody who would see a new file in the same folder. When you make a note Private, or rename or take back a folder, its computers follow at their next contact, within seconds while they're connected; a file you open up again reaches them once you've left it alone for half a minute, as it does other people. A file it moves where others could see it stays closed to other people, to your other agents and to people you invite later, until you share it. So does a picture it puts in a note others can read, apart from a few rare cases with new pictures, which a later update closes.
- **It joins with one key,** from any computer, until you end it, give it a new key or it runs out. The server hands out the program it needs (`/agent/oxidian.mjs`). An agent that can't run programs uses the vault as an MCP server, or the same seven tools with plain requests.
- **It's stopped** after 100 deletes or 6,000 requests in an hour, and all agents together after 40,000 requests in a day, or about 2,900 notes added or changed, which leaves people at least half of what Cloudflare's free plan gives. Its log says when that happened and what it was refused.
- **You hear of it:** your other devices tell you when an agent is added, and at its cursor it always has the name you gave it.
- **Exact files:** a folder can hold files that are never merged or edited live, notes included.
- **Claims:** an agent can take a folder, so no other agent writes there meanwhile. People always can.
- **Lanes** keep an agent's changes to a folder apart until they're merged, file by file, or discarded.
- **Nothing you wrote is lost:** your last text stays in a note's history when an agent writes over it, and nothing an agent does pushes earlier texts or deleted notes of yours out.

Also: a file someone moves out of your sight no longer tells your devices its new name. A file whose name some computer would open as a hidden folder (`OBSIDI~1` is `.obsidian` on Windows) no longer syncs. Requests with a body without an end are cut off.
