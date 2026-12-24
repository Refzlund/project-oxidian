---
"@oxidian/server": minor
"@oxidian/cli": minor
"@oxidian/protocol": minor
"@oxidian/sync-client": minor
---

An AI access can be given everything you see in its folders, your Private files too: private is private from other people, not from your own AI. Hidden folders you didn't choose for it and files that hold logins stay out. An access you have already stays as it is until you turn this on for it.

- Once such an access was given a file that somebody else can't see, a new file it makes where others could read it stays with you until you share it with "Share now". That goes on when you take the Private files from it again. Nothing waits in a folder that is Private as a whole: all of it is Private from the start.
- When you share a note that waited, the pictures the same AI made for it go along. Any other picture in it that somebody can't see stays with you, and is listed for you to share.
- A conflict copy of a file that somebody can't see, or that waits for you, stays with you as well, and is listed.
- When it renames a folder that is Private as a whole, the folder is Private at its new name too. You can take that off like any other mark.
- What it writes into a file others can read already, they read.
- `oxidian join` and `oxidian status` say when an access doesn't get your Private files, and with `--json` whether it does (`includePrivate`).

"Share now" on a file that no note shows opens it at once. Files in a folder you marked Private are no longer listed as held back.
