---
"@oxidian/plugin": patch
"@oxidian/server": patch
"@oxidian/protocol": patch
"@oxidian/sync-client": patch
---

What you write in a note, a table or a drawing without a connection stays when somebody deletes it meanwhile, or when you do on another device.

- It stays on your device with what you wrote, and comes back for everybody who had it. One line tells you so. That goes for what you typed in an open tab and hadn't saved yet as well, and for what another program wrote in it.
- If your words had reached the server before the delete, the delete goes through as ever, also for a note that was open in a tab as Obsidian closed.
- What comes back is a new note. The old one is among its owner's deleted files.
- What comes back is as closed as it was: whoever couldn't see it before it was deleted doesn't see it now, until its owner shares it.
- Update the server too. With an older one, a note or file that was deleted elsewhere doesn't come back by itself: what your device had of it, with your words, goes to `.oxidian/unsaved/` in your vault's folder, and a notice tells you where.
- If somebody closes their note to you while you write in it without a connection, what you wrote is kept in `.oxidian/unsaved/` too, for you alone.
- A file or folder that you gave another name without a connection counts as changed: deleted meanwhile, it stays by its new name, and closed to you, it goes to `.oxidian/unsaved/`.
