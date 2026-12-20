---
"@oxidian/server": minor
"@oxidian/protocol": patch
---

Your phone can now set up a vault for you. A paired phone can make join links: a link for one of your own devices, a link for a new person if you're an admin, or a link that pairs another phone. Each link needs your phone's screen lock or fingerprint, which the server checks with a key your phone registers once. Your other devices are told whenever your phone makes a link for a device or a person. With a device link it just made, the phone can download your vault into a folder before Obsidian opens it, seeing only what you can see; the link stays unused until that vault's Obsidian joins with it.
