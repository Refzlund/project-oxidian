# @oxidian/protocol

## 0.7.13

### Patch Changes

- f30e8e5: `oxidian add` asks the server only for the list of the folders it names, no longer for that of every file in the vault. In a vault of 28,000 files the full list kept the server busy for nearly a second and was 8 MB to fetch, and everybody else waited meanwhile; the list of a folder of 150 files takes about ten milliseconds and 50 kB. When what an AI access may see changes, each of its computers now asks for the folders it keeps, where all of them asked for everything at the same moment. Only when a file is no longer where it was does one ask for the full list, before it takes the file for gone. In Obsidian, a folder that a device keeps again and a folder that is renamed on a device with only a part of the vault are asked for alone too. Nobody sees more than before. An access with Private files that was given no private file yet may get a file that somebody has just made up to half a minute later, as every other access does. Both the server and the program or plugin have to be updated for it; until then everything works as before.

## 0.7.12

### Patch Changes

- b6c25cf: `oxidian add` on a machine that joined a vault, and a device that keeps a folder again, now get many notes and small files with one request, up to 200 notes or 32 files, where each took a request of its own. Where each answer takes a quarter of a second, a folder of 400 small files comes down in about 2 seconds instead of 100. On a slow line fewer come at once, so that a phone that is open for a few seconds only gets on with it each time. An older server that doesn't know the question for many notes gives them one by one, as before.
- 8e3c9fe: A device or a computer an AI works on that has many notes to fetch for the first time can ask the server for up to 200 of them at once, instead of for each one by itself.

## 0.7.11

### Patch Changes

- b41bbfd: A new picture waits until it's clear which note it belongs to. Until then you find it in Settings → Oxidian → Sync → "Held back from others", where you can also share it yourself.

## 0.7.10

### Patch Changes

- ed6088f: A file that a device moves out of a Private folder before it has caught up with your other devices waits under "Held back from others" until you share it.

## 0.7.9

### Patch Changes

- 22b478f: When two people mark the same PDF for the first time, at the same moment or while one of them is offline, everybody's marks now end up in one annotations note. Until now each of them got a note of their own and didn't see the other's marks. The first annotations note of a PDF also reaches the others at once, without the second that a new note waits, and a mark that somebody deleted meanwhile stays deleted.
  
  That is so when everybody may change the later one. Otherwise they stay two, as do two that belong to different versions of the PDF. Oxidian may still say that it made a conflict copy, an older one or when the PDF was moved meanwhile: that copy goes away by itself, and its marks are in the note. It stays when it has another version of a mark than the first note.
  
  Very many marks drawn on a PDF while offline (about a megabyte of them) now all go in when the connection is back, with the PDF still open once Oxidian itself is updated too. Until now the server refused them, and they were only in a file in `.oxidian/unsaved`.

## 0.7.8

### Patch Changes

- df92d3d: A filter may be 500,000 characters long: thousands of files or folders. Until now one written as one text could be 4000, and one of groups had no end. The filters of all your sharing rules together may be 1,000,000. A longer one is refused when it's saved.
- cb47659: What you draw, type or select in a PDF is shown live to those who have its annotations note, and your pointer to everybody who has the PDF. While you have something in hand, your pointer goes with it, to those who have the note. Before the PDF has a note, that is whoever would get a new one of yours there. When the note doesn't sync, the others see only your pointer, and only while you have nothing in hand.

## 0.7.7

### Patch Changes

- bf6ab25: A Windows setup program you downloaded earlier no longer closes while you scroll through what the device keeps. It now lists your folders there, without the single files.
- e9d9893: A note that changes while the phone app is just fetching no longer goes without the reminder that a calendar's rule gives it: Obsidian rings it when the phone may not have the change yet. An app that isn't up to date doesn't say when it fetched: after a note or its calendar changes, Obsidian may ring such a reminder too, until the phone has reported again at least five minutes later.
- 9947a52: From this release on, the Windows setup program says on its first page when it is too old for the vault's server, and asks you to download it again from the page your link opens. You can still go on with it, and this doesn't use up your link.

## 0.7.6

### Patch Changes

- 603275e: The phone app rings the reminders that a calendar's rules give, too, such as "1 day before at 09:00" for every birthday. It rings those of the calendar it shows, and of the calendars that one brings in. Until now only Obsidian rang them, while it was open.
  
  "Only when my phone isn't reminding me" now covers these reminders as well. The phone says which calendars' rules it rings, and Obsidian keeps quiet for those alone. Where the phone can't be sure that it has all of a calendar's reminders, both ring, so that none is lost: with an older server or an older Obsidian plugin, when the calendar's filter goes by today's date, a link or another note, when the filter or a rule goes by a formula, or when the calendar's Limit leaves notes out. A note that isn't synced, or that changed after the phone last fetched, rings in Obsidian too.

## 0.7.5

### Patch Changes

- ae99d48: The list of changes a device asks for says of each file where it is now.

## 0.7.4

### Patch Changes

- 48f6d6b: `oxidian status --json` says as `closedToOthers` whether every folder that an access with Private files may write in is closed to everybody else. The server is asked each time, and it holds for that moment: you may open a folder at any time. It's left out when that isn't known, as with an older server.
- 48f6d6b: When an AI on a machine of its own changes a file and renames it in the same step, your vault no longer ends up with neither of the two. If its access has your Private files, the new file goes to your vault right away, and waits there until you share it wherever others would see it. If not, it goes right away when everyone who will see it there sees the old one too. Otherwise it waits on that machine as before, but now the old file stays in your vault until it's settled: `oxidian status` and `oxidian flush` say so, with the command that does it. The program on those machines has to be the new one for this.

## 0.7.3

### Patch Changes

- b9315a7: When many files vanish while Obsidian is open, Oxidian now asks before it deletes them for everyone, as it already did after a restart: more than half of your files (20 or more), all files of a small vault, or a folder of five or more files that another program emptied, whatever else it wrote meanwhile. The question says how many files are gone and from which folder, and has both answers as buttons: "Bring them back" and "Delete for everyone". Until you choose, none of these files is deleted on your server, and everything else keeps syncing. One that is made anew before you choose is the same file with a new text. Your answer is for the files that the question names. If more vanish after it, you're asked about those too.
  
  What another program deletes now goes from your other devices ten seconds after it deleted its last file, not at once. So Oxidian also asks when a folder disappears file by file, and doesn't when a program writes a folder anew right away. Files that a program makes and takes away again while it works hold up nothing else, and no file waits longer than ten minutes. What you delete in Obsidian goes right away as before, or two to three seconds later when it's five files or more, with and without a connection. One limit: files that are deleted in Obsidian one after the other, by a plugin say, look like single deletes of your own at first, so up to four of them can be gone before the question comes. And files that go with a longer pause in between, more than ten seconds for another program, more than two in Obsidian, count as single deletes. You find those under "Recently deleted".
  
  A program that saves by replacing the file no longer deletes it, also when it keeps the version before under another name, and also while Obsidian is closed: what is new at its name is the same file with a new text, and keeps its history and its own setting. When Obsidian is open, that holds for ten seconds from the moment the file last went, however often it was saved before (on a phone, where Obsidian can't tell who deleted a file, only for about a third of a second). If others don't see the file, the version before waits in most cases until you share it, in another folder too. When the file is gone and a program gives its name to another file of your vault instead, that one stays itself, with its own history and its own setting.
  
  An older copy of a folder that lies beside it no longer counts as the folder being moved, also when most of its files haven't changed since: Oxidian asks about the missing files, on every start too.
  
  Update your server together with the plugin. With an older one, what another program deletes in a lane goes at once, without a question.

## 0.7.2

### Patch Changes

- 9fb4b89: Files that another program moves, copies or replaces stay what they are, and one move that fails no longer stops the rest of sync.
  
  - A copy of a file with a setting of its own waits until you share it when something else is put in that file's place, up to an hour before the copy arrives. The same goes for a file you wrote in without a connection and that a program moved to the name of another one. A note, a table or a canvas that was only written on is the same file still, and a copy of it goes up as before.
  - Of other files, such as workbooks, documents and PDFs, sync can't tell whether they were only written on. So a copy of one with a setting of its own waits as soon as the first one was changed. It waits alone: whatever else is in the copy's folder goes up as before.
  - New files that have nothing of such a file go up as before. But programs begin each new file with the same content: within an hour after you filled in a new workbook with a setting of its own, another empty one waits until you share it too.
  - A program may put a file somewhere that has the name, the size and the time of another one. Sync now compares what is in them before it takes them for the same file, so everybody gets the text that is really there. A renamed folder isn't read through for that. Only some of its files are, unless one of them turns out to be another file, or many of them have the same size and time, as out of an archive.
  - When the server fails over the move of one file again and again, you're told once, and that file waits. So does what needs its old or its new name, such as a new file there, or the folder it came from when that has another name too: sync names those files as well. Everything else goes up, and these go as soon as the server takes the move, with their history.

## 0.7.1

### Patch Changes

- 4713d0b: What you write in a note, a table or a drawing without a connection stays when somebody deletes it meanwhile, or when you do on another device.
  
  - It stays on your device with what you wrote, and comes back for everybody who had it. One line tells you so. That goes for what you typed in an open tab and hadn't saved yet as well, and for what another program wrote in it.
  - If your words had reached the server before the delete, the delete goes through as ever, also for a note that was open in a tab as Obsidian closed.
  - What comes back is a new note. The old one is among its owner's deleted files.
  - What comes back is as closed as it was: whoever couldn't see it before it was deleted doesn't see it now, until its owner shares it.
  - Update the server too. With an older one, a note or file that was deleted elsewhere doesn't come back by itself: what your device had of it, with your words, goes to `.oxidian/unsaved/` in your vault's folder, and a notice tells you where.
  - If somebody closes their note to you while you write in it without a connection, what you wrote is kept in `.oxidian/unsaved/` too, for you alone.
  - A file or folder that you gave another name without a connection counts as changed: deleted meanwhile, it stays by its new name, and closed to you, it goes to `.oxidian/unsaved/`.

## 0.7.0

### Minor Changes

- 914ad68: Oxidian asks you once on each device about folders you marked Private that have nothing in them any more. If most of what was in one is in another folder now, it names that folder, and one press makes it Private. Only you are asked, and nothing changes unless you press.

## 0.6.0

### Minor Changes

- 068e652: A folder or file that gets another name or place while Obsidian is closed is still the same one for everybody in the vault: it keeps its history, and who can see it.
  
  - That goes for a folder in it or around it, for two that swapped names, for files that were edited, deleted or added meanwhile, and for files that are only downloaded when you open them.
  - When another program moves something while Obsidian is open, who can see it stays as it was too.
  - Where it can't be told for certain whether a new or moved file is one of your Private ones, it stays Private until you share it with "Share now". All your other files go to everybody as ever.
  - A Private file that you put over an open one of yours stays Private, and the open one is among your deleted files. If somebody else wrote in the open one meanwhile, or it's theirs, that one stays, and yours goes beside it.
  - This holds for devices with an older Oxidian as well. New files from those reach others half a minute later, where anything is Private.

## 0.5.0

### Minor Changes

- 384d2c5: An AI access can be given everything you see in its folders, your Private files too: private is private from other people, not from your own AI. Hidden folders you didn't choose for it and files that hold logins stay out. An access you have already stays as it is until you turn this on for it.
  
  - Once such an access was given a file that somebody else can't see, a new file it makes where others could read it stays with you until you share it with "Share now". That goes on when you take the Private files from it again. Nothing waits in a folder that is Private as a whole: all of it is Private from the start.
  - When you share a note that waited, the pictures the same AI made for it go along. Any other picture in it that somebody can't see stays with you, and is listed for you to share.
  - A conflict copy of a file that somebody can't see, or that waits for you, stays with you as well, and is listed.
  - When it renames a folder that is Private as a whole, the folder is Private at its new name too. You can take that off like any other mark.
  - What it writes into a file others can read already, they read.
  - `oxidian join` and `oxidian status` say when an access doesn't get your Private files, and with `--json` whether it does (`includePrivate`).
  
  "Share now" on a file that no note shows opens it at once. Files in a folder you marked Private are no longer listed as held back.

## 0.4.1

### Patch Changes

- b96acf8: AI access and hidden folders:
  
  - The folders `.hg`, `.svn` and `.jj` can't be given to an access, as `.git` can't.
  - Hidden folders kept exactly as written are so for as long as the access lasts. Once it's ended or has run out, new notes there can be edited together again. The setting says that it's for everyone in the vault.
  - Move a folder with a hidden one you chose by its place, and what the access knows of it goes by the folders it has.
  - A file made in a hidden folder can't be opened from an access's page, as Obsidian doesn't show such folders. It says so now, rather than that the file isn't on this device.
  - New files go to the vault from a folder such as `.vscode/.x` also when you typed it in other capitals than it has.
  - A calendar folder that only looks like a lane's shows its events again a minute after the server couldn't be asked about it.

## 0.4.0

### Minor Changes

- c23ce24: Other programs on your computer, such as a backup or a build, can now ask Oxidian whether files have reached your server, and have it look for new ones at once, hidden folders included. Your server is asked each time and compares the files themselves, so "it's there" is its own word. They ask with a small file in the vault's `.oxidian` folder, which never syncs, and the answer is just as local: it says nothing about your server, your key or who else is in the vault. Before it writes something personal, a program can also ask whether anybody else would see it there: the answer is yes, no or not sure, and "no" is only said of a folder that is closed as a whole. Nothing is written there until a program asks. Needs this version of the server too; an older one says so. For programmers, docs/sync-status.md in Oxidian's repository says how. Not on phones.

## 0.3.0

### Minor Changes

- ed7e330: AI access: you can let an access use hidden folders you choose, such as `.scratch`. Folders whose name starts with a dot stay closed until you add one in the access's settings, by its name (every folder of that name inside the access's folders) or by its place. Chats may then do there what they may do in the folder around it, with everything in it except login files known by their name (`.env`, `*.pem`…) and the settings of Obsidian and Git. Other programs run what is in some of these folders, such as `.claude` and `.vscode`, by themselves: add those only for chats you'd let run commands on your computer, and on those of people you share the folder with. One at the very top of the vault can't be given. You can have the files there kept exactly as they were written, and a lane can be put in one. It needs this version of your server and of the program the agent runs; older ones go on as they were.

### Patch Changes

- ed7e330: Calendar: events in a folder of your own whose name happens to look like a lane's, such as `Lanes/Bowling club`, show in Obsidian and remind you again. The calendar now asks your server which folders are lanes, and goes by their names only until it has answered.

## 0.2.0

### Minor Changes

- 004fec4: AI access: one access for as many chats and computers as you like. A new one has no end unless you choose one; those you have keep theirs. It has no limit on requests, computers or chats: you see how many requests it made today. (Its deletes still stop after 100 in an hour, until that hour has passed or you allow more, and at most 100 lanes can be open.) The server keeps which chat changed which file, as far as that can be known, and which chat opened a lane. Lanes now lie in the folder they change, in "Lanes", so those of all chats are together; what an access may not see in that folder, it doesn't see in its lanes either. The server now always chooses a lane's folder itself: a `folder` sent when opening a lane is ignored, and the answer says where the lane lies. The instruction for agents names Bun first, and Node where there is no Bun.

## 0.1.4

### Patch Changes

- 8fa5439: AI agents: `oxidian`, the program an agent runs. It lists what is in the vault, downloads only the folders it's asked for, keeps them in step as ordinary files, and says for certain when everything it made is on the server. Logins, half-written files and build output stay out of the vault, and deleting many files at once has to be confirmed. The engine can leave files alone, hold back what may not go up, and keep a folder's files exact.

## 0.1.3

### Patch Changes

- d696201: Setting up a new device downloads a vault faster. Attachments come down up to 32 at a time in one request instead of one request each, and note texts come 500 at a time instead of 100, so a vault with thousands of small files needs far fewer round trips. The Windows setup program can also offer a choice per file, not only per folder: when you join, the server lists the files you're allowed to see (up to 20,000; past that you choose by folder as before).
- d696201: A ready vault's join file may carry up to 5,000 choices of what this device keeps (it was 500), so choices for single files, not just folders, are all kept.
- d696201: Limits for mobile data on your phone, in Oxidian's Sync settings under "Mobile data" (the Oxidian app has the same settings and shares them). For at home and for when travelling abroad, choose the largest file that syncs over mobile data (from Never to Always), the most it may use in an hour, and how many new files at once wait for Wi-Fi, so a pile of new pictures doesn't use up your data. Notes always sync, and a file you open or restore always comes. Files that wait show as "waiting for Wi-Fi" and go by themselves once you're on Wi-Fi again, or once the hour has room. A new file that waits shows as a placeholder you can still open.

## 0.1.2

### Patch Changes

- aa55014: A vault the phone app downloads before Obsidian opens it is taken as already synced when Oxidian joins with that vault's join code: files changed, moved or deleted elsewhere meanwhile are updated, moved or deleted on the phone, rather than copied or uploaded again. To match the list the phone app writes, Oxidian keeps a fingerprint of the join code it joined with (never the code itself).
- aa55014: Your phone can now set up a vault for you. A paired phone can make join links: a link for one of your own devices, a link for a new person if you're an admin, or a link that pairs another phone. Each link needs your phone's screen lock or fingerprint, which the server checks with a key your phone registers once. Your other devices are told whenever your phone makes a link for a device or a person. With a device link it just made, the phone can download your vault into a folder before Obsidian opens it, seeing only what you can see; the link stays unused until that vault's Obsidian joins with it.
- aa55014: When one of your phones makes a join link, or sets up link confirmation long after it was paired, your other devices say so, with how to unpair that phone if it wasn't you. A notice Oxidian doesn't know yet (from a newer server) no longer reads as if your recovery link had been used.

## 0.1.1

### Patch Changes

- 8350d5e: Creating, deleting or moving a file shows on your other devices within a second or two, as note edits already do, in more of the cases where it used to take up to a minute: a device whose connection dropped reconnects as soon as the network returns or Obsidian comes back to the front, and reads the server's changes every 10 seconds until it has; a change from another device is applied between files during a long sync instead of after all of them; and a file kept "On demand" that is deleted or moved goes to the server at once rather than at the next rescan. Files now sync several at a time (four on a computer, two on a phone), and new files go up in batches of up to 200, including many files made at once in the vault (a paste, a sync tool), which takes far fewer requests. A file just downloaded is no longer asked about again on the next sync.
- 828a1e0: New files reach the people you share them with in about a second instead of 30 seconds: notes made with their text (a paste, a template, a PDF's companion note, a drawing, a new spreadsheet) and attachments such as a pasted picture. A note you make empty is still held while you type its name and first words, so there's time to add `Private: true`, even when Oxidian reads it only after you've started typing, and renaming it or moving it to another folder starts the wait again; closing its tab shares it at once (switching it to Reading view, or to another note in the same tab, doesn't), and you can set how long it's held in the sharing settings ("Hold my new notes from others while I type their name": 30 seconds, 5 seconds or off). A pasted picture still waits for the embed in its note, so a picture pasted into a private note is never shown.
  
  This needs the server update that comes with this release; until your server has it, new files are held for 30 seconds as before. Devices still on an older Oxidian keep the 30-second hold for the files they make.
- 907fb04: A file that isn't a note can have a live presence of its own: an awareness with no document, which the server passes on to everyone with the file open who may read it. PDFs use it, so people see each other's pointers in a PDF whether or not it has a companion note yet. The file keeps syncing as a file meanwhile. An older server ignores the request, and nothing else is held up by it.
