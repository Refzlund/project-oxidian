# @oxidian/server

## 0.11.30

### Patch Changes

- f30e8e5: `oxidian add` asks the server only for the list of the folders it names, no longer for that of every file in the vault. In a vault of 28,000 files the full list kept the server busy for nearly a second and was 8 MB to fetch, and everybody else waited meanwhile; the list of a folder of 150 files takes about ten milliseconds and 50 kB. When what an AI access may see changes, each of its computers now asks for the folders it keeps, where all of them asked for everything at the same moment. Only when a file is no longer where it was does one ask for the full list, before it takes the file for gone. In Obsidian, a folder that a device keeps again and a folder that is renamed on a device with only a part of the vault are asked for alone too. Nobody sees more than before. An access with Private files that was given no private file yet may get a file that somebody has just made up to half a minute later, as every other access does. Both the server and the program or plugin have to be updated for it; until then everything works as before.
- Updated dependencies [f30e8e5]
  - @oxidian/protocol@0.7.13
  - @oxidian/sync-client@0.6.28
  - @oxidian/access@0.1.25
  - @oxidian/cli@0.5.30
  - @oxidian/content@0.1.24
  - @oxidian/filters@0.1.24
  - @oxidian/metadata@0.1.24
  - @oxidian/notes@0.1.24
  - @oxidian/paths@0.1.25
  - @oxidian/drawing@0.2.21
  - @oxidian/calendar@0.1.24

## 0.11.29

### Patch Changes

- 49c38af: While a vault on Cloudflare has more requests than it can work off, or starts anew after an update of the server, devices and the `oxidian` program are now told that the server failed for the moment. They were told that their request was malformed. Devices now soon stop and ask again a while later, where they went on through every file, which made the wait longer for everybody. A command of `oxidian` ends, as before, but no longer says that the request was malformed.
- 35fc17c: Lists of files are quicker on the server, most of all those of an AI access: the list of everything it may see, `oxidian ls`, also with `--deep`, and each page of the vault's log. For every single file in such a list the server asked its database several questions, and as it does one thing at a time, everybody else in the vault waited meanwhile. It now asks once for some hundred files. A list of 6,000 files takes about 100 questions instead of 28,000. Who sees what stays exactly as it was.

## 0.11.28

### Patch Changes

- e516e08: When a person and a workspace make a file of the same name before either hears of the other, the vault keeps both, and gives one of them its owner's name, as in "Plan (Ada).md". The workspace's machine wasn't told of that name: it kept its own file as a conflict copy, or didn't have it at all, and nothing brought the two together again. Now it is told, and has both by the names they have for its person.
- d9b22c5: A note is no longer deleted along with words that whoever deletes it never saw. When somebody wrote in a note, and it was deleted on another device or by an `oxidian` program in the seconds before that was told there, the note went for everybody, and what had just been written was only left in the trash and in the note's kept versions, with nobody told. Now the server compares: with words in the note that the deleting device doesn't have, the note stays, comes back there with them, and can be deleted again by whoever still means it. The same goes for a note that is deleted while it is still being opened. What was read on the screen goes with the first delete, and what only took words out doesn't keep a note. `oxidian flush` names, once, each file that is here again as somebody changed it before it was deleted, and where it is now: it said "done". The `delete` tool of an access takes `expect`, the version it read, as `write` does. Without it, and from a phone's widget or a device that isn't updated yet, a delete is refused once where somebody has just written in the note.
- Updated dependencies [cb16940]
- Updated dependencies [d9b22c5]
  - @oxidian/cli@0.5.29
  - @oxidian/sync-client@0.6.27

## 0.11.27

### Patch Changes

- 8e3c9fe: A device or a computer an AI works on that has many notes to fetch for the first time can ask the server for up to 200 of them at once, instead of for each one by itself.
- Updated dependencies [b6c25cf]
- Updated dependencies [8e3c9fe]
- Updated dependencies [5a5251b]
  - @oxidian/protocol@0.7.12
  - @oxidian/sync-client@0.6.26
  - @oxidian/cli@0.5.28
  - @oxidian/access@0.1.24
  - @oxidian/content@0.1.23
  - @oxidian/filters@0.1.23
  - @oxidian/metadata@0.1.23
  - @oxidian/notes@0.1.23
  - @oxidian/paths@0.1.24
  - @oxidian/drawing@0.2.20
  - @oxidian/calendar@0.1.23

## 0.11.26

### Patch Changes

- Updated dependencies [8149de6]
  - @oxidian/sync-client@0.6.25
  - @oxidian/cli@0.5.27

## 0.11.25

### Patch Changes

- dc0be14: A workspace's new machine is ready much sooner in a vault with a long history, and many of them joining at once hold up everybody else less. In an empty folder, `oxidian` used to read all that ever happened in the vault before it did anything else: with 20,000 changes, over a slow line, that took 18 seconds. Now it begins with the vault as it is, which takes 2 seconds there (7 for a workspace that may see Private files, as the server then looks through the changes for it). It learns of whatever happens from then on, as before. With `--use-existing`, or when there are files in the folder by then, it still reads everything. The server has to be updated too.
- Updated dependencies [dc0be14]
  - @oxidian/sync-client@0.6.24
  - @oxidian/cli@0.5.26

## 0.11.24

### Patch Changes

- Updated dependencies [8a1f5eb]
  - @oxidian/paths@0.1.23
  - @oxidian/cli@0.5.25
  - @oxidian/access@0.1.23
  - @oxidian/sync-client@0.6.23

## 0.11.23

### Patch Changes

- Updated dependencies [5b2c352]
- Updated dependencies [4a3ce62]
  - @oxidian/sync-client@0.6.22
  - @oxidian/cli@0.5.24

## 0.11.22

### Patch Changes

- Updated dependencies [4242376]
  - @oxidian/cli@0.5.23
  - @oxidian/sync-client@0.6.21

## 0.11.21

### Patch Changes

- 9380b2a: A line in a drawing that Oxidian can't read stays in the note as it is, also when its data is nested far too deep: whatever else was drawn beside such a line couldn't be saved. If it is the line with the drawing's own settings, those that can be read still count. The same goes for handwriting from the phone. What a drawing shows is read alike in the plugin and on the server.
  
  A copy nested that deep isn't pasted into a drawing as shapes any more.
- b41bbfd: A new picture waits until it's clear which note it belongs to. Until then you find it in Settings → Oxidian → Sync → "Held back from others", where you can also share it yourself.
- 394805b: A file that is moved or made in a folder just after its Private mark was taken off now also reaches the AI accesses of the other people who see it, once the half minute's wait is over. When a folder's Private mark is taken off, other people's accesses also get the pictures its notes show and what lies in lanes for it.
- f6d1e1a: A shape, a cell or a mark on a PDF no longer disappears for everybody when it's changed in two places at the same moment: where the drawing, spreadsheet or PDF is open, and by another program that saves the file, an earlier version that is restored, an agent, or handwriting on a phone. The same goes for a drawing or spreadsheet that you edit where another note shows it, or in its own note opened as Markdown. One of the two changes is shown, the same one for all of you. The other isn't, even if it was about something else of that shape, and you may not be told.
  
  A drawing in a note with Windows line endings no longer reads as empty when two people change it at the same moment, one of them before sync has opened the note.
  
  Update Oxidian on all devices, and the server: with an older version on one side, a shape can still disappear that way. So it can when somebody types in the lines of the drawing or spreadsheet itself, in the note opened as Markdown.
- 3d541bd: A file of yours that everybody else can already read doesn't wait under "Held back from others" when you move it while Oxidian isn't running, or on a device that hasn't caught up yet. They have it in its new place as after any other move, and so does whoever you invite next. Files that wait there already stay until you share them.
- b2531b1: The server refuses a request of Oxidian's apps whose data is nested deeper than they ever send it, before it does anything with it. A filter can still have hundreds of groups in one another.
- 05532fc: While a note's properties can't be read, your sharing rules go by its folder, its name, and the tags and links in its text. If one of your rules needs the properties, others may not get the note until its properties can be read, and you're told of it. Somebody who has the note keeps it while you type in its properties, until you save your rules or move the note. If the properties are too large to read (such as over 64 KB), that goes for rules on tags and links too. With a link or a tag of more than 4,096 characters, such rules take the note from others at once.
- ca9e277: A line in a spreadsheet whose data is nested far too deep stays in the note as it is, like any other line that Oxidian can't read. One such line kept everything else in the spreadsheet from being saved, and what was typed from reaching the others. A spreadsheet of a newer version is still only read, also if it's the line that says so. What a spreadsheet shows is read alike in the plugin and on the server.
- 9c0cc19: When the wait of several files ends at the same moment, they are shared in one go: the others, and their views, are told once, of what they have when all of it is done.
- 9eaa155: A calendar view or widget on the phone that goes by links, such as `Group == link("Family")`, now also changes when the note a link leads to is made, renamed, moved or deleted. Until now it stayed as it was until one of its own notes changed. It mostly takes up to a minute. Where a filter asks for a great many different notes, it can take ten minutes, or up to an hour if they aren't named in the notes it goes through. Views that were there before this update follow once the server has gone through them again, one every few seconds, which can take some minutes the first time.
  
  A place given as a link, such as `Location: [[Work]]`, is also found as soon as the note Work is there, or gets that name as an alias. One whose name has a capital such as Å is now found too.
- Updated dependencies [9380b2a]
- Updated dependencies [b8b734c]
- Updated dependencies [b41bbfd]
- Updated dependencies [e71a1b0]
- Updated dependencies [815c23d]
- Updated dependencies [f6d1e1a]
- Updated dependencies [0dbc59f]
- Updated dependencies [b2531b1]
- Updated dependencies [ca9e277]
  - @oxidian/drawing@0.2.19
  - @oxidian/metadata@0.1.22
  - @oxidian/sync-client@0.6.20
  - @oxidian/protocol@0.7.11
  - @oxidian/notes@0.1.22
  - @oxidian/access@0.1.22
  - @oxidian/calendar@0.1.22
  - @oxidian/cli@0.5.22
  - @oxidian/content@0.1.22
  - @oxidian/filters@0.1.22
  - @oxidian/paths@0.1.22

## 0.11.20

### Patch Changes

- Updated dependencies [305ab77]
  - @oxidian/sync-client@0.6.19
  - @oxidian/cli@0.5.21

## 0.11.19

### Patch Changes

- ed6088f: A file that a device moves out of a Private folder before it has caught up with your other devices waits under "Held back from others" until you share it.
- Updated dependencies [ed6088f]
  - @oxidian/protocol@0.7.10
  - @oxidian/sync-client@0.6.18
  - @oxidian/access@0.1.21
  - @oxidian/cli@0.5.20
  - @oxidian/content@0.1.21
  - @oxidian/filters@0.1.21
  - @oxidian/metadata@0.1.21
  - @oxidian/notes@0.1.21
  - @oxidian/paths@0.1.21
  - @oxidian/drawing@0.2.18
  - @oxidian/calendar@0.1.21

## 0.11.18

### Patch Changes

- Updated dependencies [c9533de]
- Updated dependencies [2c9e91b]
  - @oxidian/sync-client@0.6.17
  - @oxidian/cli@0.5.19

## 0.11.17

### Patch Changes

- 22b478f: When two people mark the same PDF for the first time, at the same moment or while one of them is offline, everybody's marks now end up in one annotations note. Until now each of them got a note of their own and didn't see the other's marks. The first annotations note of a PDF also reaches the others at once, without the second that a new note waits, and a mark that somebody deleted meanwhile stays deleted.
  
  That is so when everybody may change the later one. Otherwise they stay two, as do two that belong to different versions of the PDF. Oxidian may still say that it made a conflict copy, an older one or when the PDF was moved meanwhile: that copy goes away by itself, and its marks are in the note. It stays when it has another version of a mark than the first note.
  
  Very many marks drawn on a PDF while offline (about a megabyte of them) now all go in when the connection is back, with the PDF still open once Oxidian itself is updated too. Until now the server refused them, and they were only in a file in `.oxidian/unsaved`.
- Updated dependencies [09518ec]
- Updated dependencies [7ea3a64]
- Updated dependencies [22b478f]
  - @oxidian/sync-client@0.6.16
  - @oxidian/content@0.1.20
  - @oxidian/notes@0.1.20
  - @oxidian/protocol@0.7.9
  - @oxidian/cli@0.5.18
  - @oxidian/drawing@0.2.17
  - @oxidian/access@0.1.20
  - @oxidian/filters@0.1.20
  - @oxidian/metadata@0.1.20
  - @oxidian/paths@0.1.20
  - @oxidian/calendar@0.1.20

## 0.11.16

### Patch Changes

- df92d3d: A filter may be 500,000 characters long: thousands of files or folders. Until now one written as one text could be 4000, and one of groups had no end. The filters of all your sharing rules together may be 1,000,000. A longer one is refused when it's saved.
- df92d3d: A sharing rule saved earlier that is longer or more deeply nested than Oxidian now reads keeps its text. The rules in Oxidian's settings say which one it is, why, and that it counts as hiding all your files from those it's for until you change or delete it: no new ones reach them, and those they have go when they move or their properties change. Your own files stay on all your devices. A calendar view on the phone whose saved filter is over the limit says that the server refused it, instead of showing nothing.
- 5ad3176: When you take the Private mark off folders that Oxidian lists under a new name, its question now also mentions Private marks inside them.
- cb47659: What you draw, type or select in a PDF is shown live to those who have its annotations note, and your pointer to everybody who has the PDF. While you have something in hand, your pointer goes with it, to those who have the note. Before the PDF has a note, that is whoever would get a new one of yours there. When the note doesn't sync, the others see only your pointer, and only while you have nothing in hand.
- b2acc5d: Small corrections to what the server tells devices and AI accesses about files that were moved, renamed or deleted.
- 76b5d29: You're told when others don't get a note of yours because it can't be read as a whole, and what to do about it: when one of its properties is there twice, say, when its properties aren't quite at its top, or when a link in it is too long. "Held back from others" lists such notes, and the Sharing view says why.
  
  After the update Oxidian reads all notes once more, and with them which pictures and other files they show, so the server has a little more to do for a while. You're told once when that changes who gets files of yours, and how many. What somebody else changed, or shows in a note of theirs, stays with them.
- Updated dependencies [6d1d321]
- Updated dependencies [bb0bc2a]
- Updated dependencies [df92d3d]
- Updated dependencies [1fb4eac]
- Updated dependencies [6569439]
- Updated dependencies [df92d3d]
- Updated dependencies [cb47659]
- Updated dependencies [49bbef6]
- Updated dependencies [afe8cc6]
- Updated dependencies [a3ac2b6]
- Updated dependencies [9d3c3df]
- Updated dependencies [bcc3014]
- Updated dependencies [b52fd96]
  - @oxidian/drawing@0.2.16
  - @oxidian/notes@0.1.19
  - @oxidian/content@0.1.19
  - @oxidian/filters@0.1.19
  - @oxidian/access@0.1.19
  - @oxidian/protocol@0.7.8
  - @oxidian/sync-client@0.6.15
  - @oxidian/cli@0.5.17
  - @oxidian/metadata@0.1.19
  - @oxidian/paths@0.1.19
  - @oxidian/calendar@0.1.19

## 0.11.15

### Patch Changes

- bf6ab25: A Windows setup program you downloaded earlier no longer closes while you scroll through what the device keeps. It now lists your folders there, without the single files.
- 7521d1d: Drawings: a shape that several people change at the same moment no longer disappears for all of them.
  
  - Two people who moved, resized or typed in the same shape at once could see it vanish a moment later, though nobody had deleted it. Now one of the two changes is shown, the same one for everybody.
  - When both had written words in it, only one person's words are shown. The other person is told so.
  - Whoever opens the drawing while words are hidden in it is told as well. So is whoever changes the shape in a way that takes those words out of the note.
  - The notice shows the hidden words, and you can copy them. Now and then it comes twice. It doesn't come if you wrote the words and then closed and opened the drawing again before the other person's change reached you.
  - When one deletes a shape while another changes it, it stays, as it was changed.
  - This is for drawings opened as a note of their own. Everybody in the drawing needs this version. It's rarer as soon as one of them has it. (In a note with Windows line endings it can still happen, seldom.)
- e9d9893: A note that changes while the phone app is just fetching no longer goes without the reminder that a calendar's rule gives it: Obsidian rings it when the phone may not have the change yet. An app that isn't up to date doesn't say when it fetched: after a note or its calendar changes, Obsidian may ring such a reminder too, until the phone has reported again at least five minutes later.
- 9947a52: From this release on, the Windows setup program says on its first page when it is too old for the vault's server, and asks you to download it again from the page your link opens. You can still go on with it, and this doesn't use up your link.
- 3140fd1: A calendar or list on the phone is now told once of a note that changes more than once at the same time, such as one that is moved and then deleted: as it ended up.
- Updated dependencies [d62017a]
- Updated dependencies [b2909ca]
- Updated dependencies [10150f1]
- Updated dependencies [bf6ab25]
- Updated dependencies [7521d1d]
- Updated dependencies [e9d9893]
- Updated dependencies [9d24677]
- Updated dependencies [9947a52]
  - @oxidian/sync-client@0.6.14
  - @oxidian/protocol@0.7.7
  - @oxidian/notes@0.1.18
  - @oxidian/drawing@0.2.15
  - @oxidian/content@0.1.18
  - @oxidian/cli@0.5.16
  - @oxidian/access@0.1.18
  - @oxidian/filters@0.1.18
  - @oxidian/metadata@0.1.18
  - @oxidian/paths@0.1.18
  - @oxidian/calendar@0.1.18

## 0.11.14

### Patch Changes

- Updated dependencies [b4f9a6a]
- Updated dependencies [af8ed34]
  - @oxidian/sync-client@0.6.13
  - @oxidian/cli@0.5.15

## 0.11.13

### Patch Changes

- 7261004: When a new picture or another new file waits because no note of yours shows it, Oxidian tells you so. It's listed under Settings → Oxidian → Sync → Held back from others, and marked in the Sharing view, with a button to share it.
- 603275e: The phone app rings the reminders that a calendar's rules give, too, such as "1 day before at 09:00" for every birthday. It rings those of the calendar it shows, and of the calendars that one brings in. Until now only Obsidian rang them, while it was open.
  
  "Only when my phone isn't reminding me" now covers these reminders as well. The phone says which calendars' rules it rings, and Obsidian keeps quiet for those alone. Where the phone can't be sure that it has all of a calendar's reminders, both ring, so that none is lost: with an older server or an older Obsidian plugin, when the calendar's filter goes by today's date, a link or another note, when the filter or a rule goes by a formula, or when the calendar's Limit leaves notes out. A note that isn't synced, or that changed after the phone last fetched, rings in Obsidian too.
- Updated dependencies [603275e]
  - @oxidian/protocol@0.7.6
  - @oxidian/access@0.1.17
  - @oxidian/cli@0.5.14
  - @oxidian/content@0.1.17
  - @oxidian/filters@0.1.17
  - @oxidian/metadata@0.1.17
  - @oxidian/notes@0.1.17
  - @oxidian/paths@0.1.17
  - @oxidian/sync-client@0.6.12
  - @oxidian/calendar@0.1.17
  - @oxidian/drawing@0.2.14

## 0.11.12

### Patch Changes

- 3fbbaed: A program that asks whether anybody else sees a folder gets its answer in a moment, also while Oxidian is busy.
  
  - Until now anything that waited anywhere in the vault made that "unknown" for every folder: files on their way, or deletes that wait for your yes. After many new files that took minutes.
  - Now it goes by the folder that is asked about, and by those above it. While a file in one of them is being moved or deleted, here or on another of your devices, it's still "unknown". So it is for a moment when anything in the vault is renamed just as the question is answered.
- Updated dependencies [3fbbaed]
  - @oxidian/sync-client@0.6.11
  - @oxidian/cli@0.5.13

## 0.11.11

### Patch Changes

- Updated dependencies [0afd9e9]
- Updated dependencies [b51ce75]
  - @oxidian/sync-client@0.6.10
  - @oxidian/cli@0.5.12

## 0.11.10

### Patch Changes

- ae99d48: A note no longer goes back to an older text when its folder has other capitals in the vault than on the disk.
  
  - On Windows, macOS and Android, `Plans` and `plans` are one folder. Where the vault knew it by one name and the disk by the other, Oxidian could take a note in it for a new one after a program had written it. The newest text then ended up in a conflict copy, and the older one was put back.
  - A note that got new capitals in its name and was written into while Obsidian was closed no longer gives a conflict copy either.
  - Two computers whose folders differ in capitals alone no longer tell each other to rename them again and again. Each keeps its own.
  - A program that asks whether such a file is on the server now gets the right answer. It used to stay "waiting".
- ae99d48: The list of changes a device asks for says of each file where it is now.
- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
  - @oxidian/sync-client@0.6.9
  - @oxidian/content@0.1.16
  - @oxidian/protocol@0.7.5
  - @oxidian/cli@0.5.11
  - @oxidian/notes@0.1.16
  - @oxidian/access@0.1.16
  - @oxidian/filters@0.1.16
  - @oxidian/metadata@0.1.16
  - @oxidian/paths@0.1.16
  - @oxidian/calendar@0.1.16
  - @oxidian/drawing@0.2.13

## 0.11.9

### Patch Changes

- 473720c: A vault folder that was set up anew where an earlier one was deleted is no longer taken for the earlier one, also when its join link was used or has expired, when Obsidian was closed in the middle of joining, or when it stayed open while the folder was replaced. Until now, files that were missing in it could be deleted for everyone in the vault, and when the new vault was another person's, private notes of one could reach the other.
  
  A vault folder that lost Oxidian's own file with its id may have lost notes the same way. Those come down again now. Until now they could be deleted for everyone. When Oxidian finds that the id is gone while Obsidian is open, it sends nothing until it has given the folder a new one and started over in it. It waits with that for as long as files in the folder still come or go, so a folder that is just being deleted isn't deleted for others too.
  
  When sync starts over in a folder and Obsidian is closed in the middle of that, the next start goes on with it. Until now, what hadn't been brought down yet could be deleted for everyone, and changes to a note that hadn't been sent could be lost.
- 7f5298e: A vault's first sync on a phone goes on where it stopped, however briefly Obsidian is open each time. Until now it kept its place only after every 500 changes in the vault. When Obsidian was closed before that, the next start began the same 500 again: the rest of the vault never came, an update of Oxidian neither, and what was written on that phone wasn't sent.
  
  A server with this version helps phones with an older Oxidian too: on their first sync they keep their place after every 50 changes.
- Updated dependencies [473720c]
- Updated dependencies [7f5298e]
- Updated dependencies [1ea1431]
  - @oxidian/sync-client@0.6.8
  - @oxidian/cli@0.5.10

## 0.11.8

### Patch Changes

- 48f6d6b: `oxidian status --json` says as `closedToOthers` whether every folder that an access with Private files may write in is closed to everybody else. The server is asked each time, and it holds for that moment: you may open a folder at any time. It's left out when that isn't known, as with an older server.
- 48f6d6b: When you open a folder that was Private as a whole, what an AI with your Private files made in it waits until you share it, if it may hold something that stays closed: from a file you marked by itself, say, or from another Private folder. You find it under "Held back from others". A file of its own that already waited for you when it was put into such a folder waits again, too. If the AI was only ever given files that are open by then, what it made opens with the folder. For what it made before this update in a folder that you had marked Private, that can't be told, so it waits too.
- 48f6d6b: A note that an AI writes itself and marks Private no longer counts as one you gave it. Until now, everything new it made after that waited for you to share it, also when none of your own files were Private.
- 48f6d6b: A file that you marked Private by itself is marked so again when you restore it from the deleted files, and when it comes back under its name with the same text or much the same, for as long as the old one is still among the deleted files.
- 48f6d6b: When an AI on a machine of its own changes a file and renames it in the same step, your vault no longer ends up with neither of the two. If its access has your Private files, the new file goes to your vault right away, and waits there until you share it wherever others would see it. If not, it goes right away when everyone who will see it there sees the old one too. Otherwise it waits on that machine as before, but now the old file stays in your vault until it's settled: `oxidian status` and `oxidian flush` say so, with the command that does it. The program on those machines has to be the new one for this.
- 48f6d6b: Oxidian tells you when new files that an AI with your Private files made begin to wait for you: which access made them, how many there are, and where to share them. It says so once, and for the same access not again within a day, unless you had shared all of them in between. Nobody else is told.
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
  - @oxidian/cli@0.5.9
  - @oxidian/sync-client@0.6.7
  - @oxidian/protocol@0.7.4
  - @oxidian/access@0.1.15
  - @oxidian/content@0.1.15
  - @oxidian/filters@0.1.15
  - @oxidian/metadata@0.1.15
  - @oxidian/notes@0.1.15
  - @oxidian/paths@0.1.15
  - @oxidian/calendar@0.1.15
  - @oxidian/drawing@0.2.12

## 0.11.7

### Patch Changes

- d80d1d8: A copy that another program makes of a file you marked Private, with the same content or most of its text, now waits until you share it, and so does the version before that it leaves behind. What you copy in Obsidian goes out as before.
- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
  - @oxidian/sync-client@0.6.6
  - @oxidian/cli@0.5.8

## 0.11.6

### Patch Changes

- b9315a7: When many files vanish while Obsidian is open, Oxidian now asks before it deletes them for everyone, as it already did after a restart: more than half of your files (20 or more), all files of a small vault, or a folder of five or more files that another program emptied, whatever else it wrote meanwhile. The question says how many files are gone and from which folder, and has both answers as buttons: "Bring them back" and "Delete for everyone". Until you choose, none of these files is deleted on your server, and everything else keeps syncing. One that is made anew before you choose is the same file with a new text. Your answer is for the files that the question names. If more vanish after it, you're asked about those too.
  
  What another program deletes now goes from your other devices ten seconds after it deleted its last file, not at once. So Oxidian also asks when a folder disappears file by file, and doesn't when a program writes a folder anew right away. Files that a program makes and takes away again while it works hold up nothing else, and no file waits longer than ten minutes. What you delete in Obsidian goes right away as before, or two to three seconds later when it's five files or more, with and without a connection. One limit: files that are deleted in Obsidian one after the other, by a plugin say, look like single deletes of your own at first, so up to four of them can be gone before the question comes. And files that go with a longer pause in between, more than ten seconds for another program, more than two in Obsidian, count as single deletes. You find those under "Recently deleted".
  
  A program that saves by replacing the file no longer deletes it, also when it keeps the version before under another name, and also while Obsidian is closed: what is new at its name is the same file with a new text, and keeps its history and its own setting. When Obsidian is open, that holds for ten seconds from the moment the file last went, however often it was saved before (on a phone, where Obsidian can't tell who deleted a file, only for about a third of a second). If others don't see the file, the version before waits in most cases until you share it, in another folder too. When the file is gone and a program gives its name to another file of your vault instead, that one stays itself, with its own history and its own setting.
  
  An older copy of a folder that lies beside it no longer counts as the folder being moved, also when most of its files haven't changed since: Oxidian asks about the missing files, on every start too.
  
  Update your server together with the plugin. With an older one, what another program deletes in a lane goes at once, without a question.
- Updated dependencies [b9315a7]
- Updated dependencies [b9315a7]
- Updated dependencies [b9315a7]
  - @oxidian/sync-client@0.6.5
  - @oxidian/protocol@0.7.3
  - @oxidian/cli@0.5.7
  - @oxidian/access@0.1.14
  - @oxidian/content@0.1.14
  - @oxidian/filters@0.1.14
  - @oxidian/metadata@0.1.14
  - @oxidian/notes@0.1.14
  - @oxidian/paths@0.1.14
  - @oxidian/calendar@0.1.14
  - @oxidian/drawing@0.2.11

## 0.11.5

### Patch Changes

- c9ccd40: Backups of Private notes now wait to be shared.
- Updated dependencies [c9ccd40]
  - @oxidian/sync-client@0.6.4
  - @oxidian/cli@0.5.6

## 0.11.4

### Patch Changes

- 9fb4b89: Files that another program moves, copies or replaces stay what they are, and one move that fails no longer stops the rest of sync.
  
  - A copy of a file with a setting of its own waits until you share it when something else is put in that file's place, up to an hour before the copy arrives. The same goes for a file you wrote in without a connection and that a program moved to the name of another one. A note, a table or a canvas that was only written on is the same file still, and a copy of it goes up as before.
  - Of other files, such as workbooks, documents and PDFs, sync can't tell whether they were only written on. So a copy of one with a setting of its own waits as soon as the first one was changed. It waits alone: whatever else is in the copy's folder goes up as before.
  - New files that have nothing of such a file go up as before. But programs begin each new file with the same content: within an hour after you filled in a new workbook with a setting of its own, another empty one waits until you share it too.
  - A program may put a file somewhere that has the name, the size and the time of another one. Sync now compares what is in them before it takes them for the same file, so everybody gets the text that is really there. A renamed folder isn't read through for that. Only some of its files are, unless one of them turns out to be another file, or many of them have the same size and time, as out of an archive.
  - When the server fails over the move of one file again and again, you're told once, and that file waits. So does what needs its old or its new name, such as a new file there, or the folder it came from when that has another name too: sync names those files as well. Everything else goes up, and these go as soon as the server takes the move, with their history.
- Updated dependencies [9fb4b89]
  - @oxidian/sync-client@0.6.3
  - @oxidian/protocol@0.7.2
  - @oxidian/cli@0.5.5
  - @oxidian/access@0.1.13
  - @oxidian/content@0.1.13
  - @oxidian/filters@0.1.13
  - @oxidian/metadata@0.1.13
  - @oxidian/notes@0.1.13
  - @oxidian/paths@0.1.13
  - @oxidian/calendar@0.1.13
  - @oxidian/drawing@0.2.10

## 0.11.3

### Patch Changes

- ead9531: Working offline, you can delete a file and give its name to another one, by a rename or with a new file. Once you're connected again, each is what you left: the deleted file is gone, and the other one is a file of its own, with its own text and its own history. Until now it could be taken for the deleted file, and the delete never happened. This also holds when you close Obsidian before you're connected, for folders, for files kept on demand, and for longer chains of renames.
  
  - If somebody else changed the deleted file meanwhile, it isn't deleted: it comes back under its name. A file you renamed to that name gets a free one beside it, "Plan 2.md" for example. A new file you made there becomes a conflict copy.
  - A file that you take out of the trash again is the file it was, with what you wrote into it before you deleted it.
  - A program that saves a file by taking it away and putting it back at once still changes the same file.
  - A file that another program moved meanwhile is still the same one, also when something else got its old name.
  - Which new files wait until you share them goes by the same rule with and without a connection.
  - Not covered: files you deleted offline before this update, where a new file has the name and no rename that still waits tells of it. Those are taken for the old file one last time.
- Updated dependencies [ead9531]
  - @oxidian/sync-client@0.6.2
  - @oxidian/cli@0.5.4

## 0.11.2

### Patch Changes

- 87d7875: The daily clean-up no longer stops at a thousand pieces a day. What it clears is what it always cleared: versions replaced more than 30 days ago, and pieces of files that no version uses and nobody has asked for in a day. Where many files change every day, more pieces were left over than went. Now the clean-up goes on in small rounds until nothing is due, within a limit: on Cloudflare's free plan, one vault's clean-up takes at most about two thirds of the rows a server may write in a day. What doesn't fit goes on the next days, so an earlier version may be there a little longer than 30 days, never shorter. Which plan a server is on can't be asked: a vault that itself writes between about 65,000 and 200,000 rows every day stays at a thousand pieces a day. Content that is sent again while it is being deleted is always kept.
- 87d7875: Files that hold the same content are stored once, and each person sends what they can't read themselves.
  
  - Nothing changes on your devices, and they need no update.
  - A first sync writes as much to the server's database as before, and an AI access that sends files writes less.

## 0.11.1

### Patch Changes

- 4713d0b: What you write in a note, a table or a drawing without a connection stays when somebody deletes it meanwhile, or when you do on another device.
  
  - It stays on your device with what you wrote, and comes back for everybody who had it. One line tells you so. That goes for what you typed in an open tab and hadn't saved yet as well, and for what another program wrote in it.
  - If your words had reached the server before the delete, the delete goes through as ever, also for a note that was open in a tab as Obsidian closed.
  - What comes back is a new note. The old one is among its owner's deleted files.
  - What comes back is as closed as it was: whoever couldn't see it before it was deleted doesn't see it now, until its owner shares it.
  - Update the server too. With an older one, a note or file that was deleted elsewhere doesn't come back by itself: what your device had of it, with your words, goes to `.oxidian/unsaved/` in your vault's folder, and a notice tells you where.
  - If somebody closes their note to you while you write in it without a connection, what you wrote is kept in `.oxidian/unsaved/` too, for you alone.
  - A file or folder that you gave another name without a connection counts as changed: deleted meanwhile, it stays by its new name, and closed to you, it goes to `.oxidian/unsaved/`.
- Updated dependencies [4713d0b]
  - @oxidian/protocol@0.7.1
  - @oxidian/sync-client@0.6.1
  - @oxidian/access@0.1.12
  - @oxidian/cli@0.5.3
  - @oxidian/content@0.1.12
  - @oxidian/filters@0.1.12
  - @oxidian/metadata@0.1.12
  - @oxidian/notes@0.1.12
  - @oxidian/paths@0.1.12
  - @oxidian/calendar@0.1.12
  - @oxidian/drawing@0.2.9

## 0.11.0

### Minor Changes

- 914ad68: Oxidian asks you once on each device about folders you marked Private that have nothing in them any more. If most of what was in one is in another folder now, it names that folder, and one press makes it Private. Only you are asked, and nothing changes unless you press.

### Patch Changes

- Updated dependencies [914ad68]
- Updated dependencies [914ad68]
  - @oxidian/sync-client@0.6.0
  - @oxidian/protocol@0.7.0
  - @oxidian/cli@0.5.2
  - @oxidian/access@0.1.11
  - @oxidian/content@0.1.11
  - @oxidian/filters@0.1.11
  - @oxidian/metadata@0.1.11
  - @oxidian/notes@0.1.11
  - @oxidian/paths@0.1.11
  - @oxidian/calendar@0.1.11
  - @oxidian/drawing@0.2.8

## 0.10.0

### Minor Changes

- 068e652: A folder or file that gets another name or place while Obsidian is closed is still the same one for everybody in the vault: it keeps its history, and who can see it.
  
  - That goes for a folder in it or around it, for two that swapped names, for files that were edited, deleted or added meanwhile, and for files that are only downloaded when you open them.
  - When another program moves something while Obsidian is open, who can see it stays as it was too.
  - Where it can't be told for certain whether a new or moved file is one of your Private ones, it stays Private until you share it with "Share now". All your other files go to everybody as ever.
  - A Private file that you put over an open one of yours stays Private, and the open one is among your deleted files. If somebody else wrote in the open one meanwhile, or it's theirs, that one stays, and yours goes beside it.
  - This holds for devices with an older Oxidian as well. New files from those reach others half a minute later, where anything is Private.

### Patch Changes

- Updated dependencies [068e652]
  - @oxidian/protocol@0.6.0
  - @oxidian/sync-client@0.5.0
  - @oxidian/access@0.1.10
  - @oxidian/cli@0.5.1
  - @oxidian/content@0.1.10
  - @oxidian/filters@0.1.10
  - @oxidian/metadata@0.1.10
  - @oxidian/notes@0.1.10
  - @oxidian/paths@0.1.10
  - @oxidian/calendar@0.1.10
  - @oxidian/drawing@0.2.7

## 0.9.0

### Minor Changes

- 384d2c5: An AI access can be given everything you see in its folders, your Private files too: private is private from other people, not from your own AI. Hidden folders you didn't choose for it and files that hold logins stay out. An access you have already stays as it is until you turn this on for it.
  
  - Once such an access was given a file that somebody else can't see, a new file it makes where others could read it stays with you until you share it with "Share now". That goes on when you take the Private files from it again. Nothing waits in a folder that is Private as a whole: all of it is Private from the start.
  - When you share a note that waited, the pictures the same AI made for it go along. Any other picture in it that somebody can't see stays with you, and is listed for you to share.
  - A conflict copy of a file that somebody can't see, or that waits for you, stays with you as well, and is listed.
  - When it renames a folder that is Private as a whole, the folder is Private at its new name too. You can take that off like any other mark.
  - What it writes into a file others can read already, they read.
  - `oxidian join` and `oxidian status` say when an access doesn't get your Private files, and with `--json` whether it does (`includePrivate`).
  
  "Share now" on a file that no note shows opens it at once. Files in a folder you marked Private are no longer listed as held back.

### Patch Changes

- Updated dependencies [384d2c5]
  - @oxidian/cli@0.5.0
  - @oxidian/protocol@0.5.0
  - @oxidian/sync-client@0.4.0
  - @oxidian/access@0.1.9
  - @oxidian/content@0.1.9
  - @oxidian/filters@0.1.9
  - @oxidian/metadata@0.1.9
  - @oxidian/notes@0.1.9
  - @oxidian/paths@0.1.9
  - @oxidian/calendar@0.1.9
  - @oxidian/drawing@0.2.6

## 0.8.10

### Patch Changes

- Updated dependencies [167d1f9]
- Updated dependencies [167d1f9]
  - @oxidian/cli@0.4.6
  - @oxidian/sync-client@0.3.5

## 0.8.9

### Patch Changes

- f4403ef: Large vaults with many changes a day: a device that joins, or comes back after a while, no longer reads each earlier change of the same file. What a vault wrote down before this update is tidied a little at a time: at once in a vault that writes more than 200,000 rows in a day on Cloudflare, else in the last hours of a day, from what the free plan has left. A vault that writes 65,000 to 200,000 rows every day keeps that part as it is.

## 0.8.8

### Patch Changes

- 40edffa: Marking a folder or a file Private, and saving a note that embeds something, is quick in large vaults.

## 0.8.7

### Patch Changes

- Updated dependencies [5b21494]
- Updated dependencies [5b21494]
  - @oxidian/sync-client@0.3.4
  - @oxidian/cli@0.4.5

## 0.8.6

### Patch Changes

- Updated dependencies [cc8730c]
- Updated dependencies [cc8730c]
  - @oxidian/sync-client@0.3.3
  - @oxidian/cli@0.4.4

## 0.8.5

### Patch Changes

- 26feaa9: Access to files that notes embed is worked out more strictly.

## 0.8.4

### Patch Changes

- 07352d9: Some hidden folders were kept exactly as written though nobody who works in them had chosen that. New notes there can be edited together again.

## 0.8.3

### Patch Changes

- Updated dependencies [6bd95f9]
  - @oxidian/sync-client@0.3.2
  - @oxidian/cli@0.4.3

## 0.8.2

### Patch Changes

- c6fdefe: The server reads far less from its database in a vault with many files: around each request, and every half a minute as somebody types, it looked at every file, to find the few that something is due for.

## 0.8.1

### Patch Changes

- b96acf8: AI access and hidden folders:
  
  - The folders `.hg`, `.svn` and `.jj` can't be given to an access, as `.git` can't.
  - Hidden folders kept exactly as written are so for as long as the access lasts. Once it's ended or has run out, new notes there can be edited together again. The setting says that it's for everyone in the vault.
  - Move a folder with a hidden one you chose by its place, and what the access knows of it goes by the folders it has.
  - A file made in a hidden folder can't be opened from an access's page, as Obsidian doesn't show such folders. It says so now, rather than that the file isn't on this device.
  - New files go to the vault from a folder such as `.vscode/.x` also when you typed it in other capitals than it has.
  - A calendar folder that only looks like a lane's shows its events again a minute after the server couldn't be asked about it.
- Updated dependencies [b96acf8]
  - @oxidian/cli@0.4.2
  - @oxidian/protocol@0.4.1
  - @oxidian/paths@0.1.8
  - @oxidian/access@0.1.8
  - @oxidian/content@0.1.8
  - @oxidian/filters@0.1.8
  - @oxidian/metadata@0.1.8
  - @oxidian/notes@0.1.8
  - @oxidian/sync-client@0.3.1
  - @oxidian/calendar@0.1.8
  - @oxidian/drawing@0.2.5

## 0.8.0

### Minor Changes

- c23ce24: Other programs on your computer, such as a backup or a build, can now ask Oxidian whether files have reached your server, and have it look for new ones at once, hidden folders included. Your server is asked each time and compares the files themselves, so "it's there" is its own word. They ask with a small file in the vault's `.oxidian` folder, which never syncs, and the answer is just as local: it says nothing about your server, your key or who else is in the vault. Before it writes something personal, a program can also ask whether anybody else would see it there: the answer is yes, no or not sure, and "no" is only said of a folder that is closed as a whole. Nothing is written there until a program asks. Needs this version of the server too; an older one says so. For programmers, docs/sync-status.md in Oxidian's repository says how. Not on phones.

### Patch Changes

- Updated dependencies [c23ce24]
  - @oxidian/protocol@0.4.0
  - @oxidian/sync-client@0.3.0
  - @oxidian/access@0.1.7
  - @oxidian/cli@0.4.1
  - @oxidian/content@0.1.7
  - @oxidian/filters@0.1.7
  - @oxidian/metadata@0.1.7
  - @oxidian/notes@0.1.7
  - @oxidian/paths@0.1.7
  - @oxidian/calendar@0.1.7
  - @oxidian/drawing@0.2.4

## 0.7.1

### Patch Changes

- ed7b5cf: AI access: you can rename a lane's folder outside Obsidian too, in a file manager say. The server knows its copies again by what they hold or by their names.

## 0.7.0

### Minor Changes

- 56fe33c: The `oxidian` program: when many files are missing in a folder it keeps, it deletes none of them in the vault until that's said to be meant. That can be said for single files now: `oxidian flush --allow-delete <file>…` deletes the ones you name and no others, also when one more has gone missing since. `oxidian status` names the files that are missing, where it only gave their number. `--allow-deletes` still deletes all of them.

### Patch Changes

- Updated dependencies [56fe33c]
- Updated dependencies [56fe33c]
  - @oxidian/cli@0.4.0
  - @oxidian/sync-client@0.2.3

## 0.6.0

### Minor Changes

- ed7e330: AI access: you can let an access use hidden folders you choose, such as `.scratch`. Folders whose name starts with a dot stay closed until you add one in the access's settings, by its name (every folder of that name inside the access's folders) or by its place. Chats may then do there what they may do in the folder around it, with everything in it except login files known by their name (`.env`, `*.pem`…) and the settings of Obsidian and Git. Other programs run what is in some of these folders, such as `.claude` and `.vscode`, by themselves: add those only for chats you'd let run commands on your computer, and on those of people you share the folder with. One at the very top of the vault can't be given. You can have the files there kept exactly as they were written, and a lane can be put in one. It needs this version of your server and of the program the agent runs; older ones go on as they were.

### Patch Changes

- ed7e330: Calendar: events in a folder of your own whose name happens to look like a lane's, such as `Lanes/Bowling club`, show in Obsidian and remind you again. The calendar now asks your server which folders are lanes, and goes by their names only until it has answered.
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
  - @oxidian/cli@0.3.0
  - @oxidian/protocol@0.3.0
  - @oxidian/paths@0.1.6
  - @oxidian/access@0.1.6
  - @oxidian/sync-client@0.2.2
  - @oxidian/content@0.1.6
  - @oxidian/filters@0.1.6
  - @oxidian/metadata@0.1.6
  - @oxidian/notes@0.1.6
  - @oxidian/calendar@0.1.6
  - @oxidian/drawing@0.2.3

## 0.5.1

### Patch Changes

- Updated dependencies [f4037a8]
  - @oxidian/sync-client@0.2.1
  - @oxidian/cli@0.2.1

## 0.5.0

### Minor Changes

- 004fec4: AI access: one access for as many chats and computers as you like. A new one has no end unless you choose one; those you have keep theirs. It has no limit on requests, computers or chats: you see how many requests it made today. (Its deletes still stop after 100 in an hour, until that hour has passed or you allow more, and at most 100 lanes can be open.) The server keeps which chat changed which file, as far as that can be known, and which chat opened a lane. Lanes now lie in the folder they change, in "Lanes", so those of all chats are together; what an access may not see in that folder, it doesn't see in its lanes either. The server now always chooses a lane's folder itself: a `folder` sent when opening a lane is ignored, and the answer says where the lane lies. The instruction for agents names Bun first, and Node where there is no Bun.

### Patch Changes

- 004fec4: AI access: the program an agent runs tells your server which chat it works for, so you can see what each chat made. Where several work in one folder on one computer, you see which few it can have been. Claude Code, Codex, GitHub Copilot CLI and OpenCode say it by themselves; any other agent can with `--chat`. Opening a lane now answers where its files are, and the program's messages no longer speak of an end or a limit your access doesn't have.
- 004fec4: Calendar: an event that an AI access has taken into a lane shows and rings once, not twice. One it proposes there shows and rings after you merge it. The same in the phone app.
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
  - @oxidian/cli@0.2.0
  - @oxidian/sync-client@0.2.0
  - @oxidian/protocol@0.2.0
  - @oxidian/access@0.1.5
  - @oxidian/content@0.1.5
  - @oxidian/filters@0.1.5
  - @oxidian/metadata@0.1.5
  - @oxidian/notes@0.1.5
  - @oxidian/paths@0.1.5
  - @oxidian/calendar@0.1.5
  - @oxidian/drawing@0.2.2

## 0.4.2

### Patch Changes

- 1786ea3: **A note you had changed and then changed back could leave "Recently deleted" too soon.** Its 30 days could count from that earlier change instead of from when you deleted it. For notes you delete from now on, they count from the deletion.
- e25f9a0: A vault whose only file is a note showing a picture or note that isn't there now syncs. The server refused it at every try until the vault had a second file, with "The request was malformed". A first sync that began with such a note showed that message once.
- 3ea0e79: A picture that belonged to a private note stays private when the note is deleted or no longer shows it.

## 0.4.1

### Patch Changes

- 8daca1c: AI agents: steadier where their work and people's meet.
  
  - What you delete, move or close stays that way on an agent's computer too, also after its program was interrupted.
  - What you write in a file an agent has just made is kept.
  - What an agent deletes soon after it reached its computer, or after somebody moved it there, stays deleted. Before, it could come back for everyone.
  - A file that somebody changed or renamed before the agent's deletion got through still comes back. If it was renamed, it has its new name, and the agent is told so.
- Updated dependencies [8daca1c]
  - @oxidian/cli@0.1.2

## 0.4.0

### Minor Changes

- 8fa5439: AI agents can work in your vault, held by the server to the folders you give them.
  
  - **Only its folders.** What's outside them isn't there for an agent: no file, name, text or person, over any request or live message. In its folders it never gets notes you marked Private, nor a file you keep from somebody who would see a new file in the same folder. When you make a note Private, or rename or take back a folder, its computers follow at their next contact, within seconds while they're connected; a file you open up again reaches them once you've left it alone for half a minute, as it does other people. A file it moves where others could see it stays closed to other people, to your other agents and to people you invite later, until you share it. So does a picture it puts in a note others can read, apart from a few rare cases with new pictures, which a later update closes.
  - **It joins with one key,** from any computer, until you end it, give it a new key or it runs out. The server hands out the program it needs (`/agent/oxidian.mjs`). An agent that can't run programs uses the vault as an MCP server, or the same seven tools with plain requests.
  - **It's stopped** after 100 deletes or 6,000 requests in an hour, and all agents together after 40,000 requests in a day, or about 2,900 notes added or changed, which leaves people at least half of what Cloudflare's free plan gives. Its log says when that happened and what it was refused.
  - **You hear of it:** your other devices tell you when an agent is added, and at its cursor it always has the name you gave it.
  - **Exact files:** a folder can hold files that are never merged or edited live, notes included.
  - **Claims:** an agent can take a folder, so no other agent writes there meanwhile. People always can.
  - **Lanes** keep an agent's changes to a folder apart until they're merged, file by file, or discarded.
  - **Nothing you wrote is lost:** your last text stays in a note's history when an agent writes over it, and nothing an agent does pushes earlier texts or deleted notes of yours out.
  
  Also: a file someone moves out of your sight no longer tells your devices its new name. A file whose name some computer would open as a hidden folder (`OBSIDI~1` is `.obsidian` on Windows) no longer syncs. Requests with a body without an end are cut off.

### Patch Changes

- Updated dependencies [8fa5439]
  - @oxidian/cli@0.1.1
  - @oxidian/sync-client@0.1.11
  - @oxidian/protocol@0.1.4
  - @oxidian/paths@0.1.4
  - @oxidian/access@0.1.4
  - @oxidian/filters@0.1.4
  - @oxidian/content@0.1.4
  - @oxidian/metadata@0.1.4
  - @oxidian/notes@0.1.4
  - @oxidian/calendar@0.1.4
  - @oxidian/drawing@0.2.1

## 0.3.2

### Patch Changes

- dc5226c: When a change to a note reaches the server without the one it builds on, because that one could not be stored, say, the server now asks the device for both. Until now it could keep such a change to itself: the other devices, spreadsheets and drawings too, then went on without it, and a new device could fail to get the note. Words typed just after a paste that was too large no longer do this to a note either.
- ef2fc6e: A note you may only read, and that words were once deleted from, now comes to your devices with every version of Oxidian since 0.7.0. It never came to a new device before, and one you had open was turned down and opened again without end.

## 0.3.1

### Patch Changes

- Updated dependencies [2fe9d62]
- Updated dependencies [5282232]
  - @oxidian/drawing@0.2.0

## 0.3.0

### Minor Changes

- d696201: Setting up a new device downloads a vault faster. Attachments come down up to 32 at a time in one request instead of one request each, and note texts come 500 at a time instead of 100, so a vault with thousands of small files needs far fewer round trips. The Windows setup program can also offer a choice per file, not only per folder: when you join, the server lists the files you're allowed to see (up to 20,000; past that you choose by folder as before).

### Patch Changes

- Updated dependencies [d696201]
- Updated dependencies [d696201]
- Updated dependencies [d696201]
  - @oxidian/protocol@0.1.3
  - @oxidian/access@0.1.3
  - @oxidian/content@0.1.3
  - @oxidian/filters@0.1.3
  - @oxidian/metadata@0.1.3
  - @oxidian/notes@0.1.3
  - @oxidian/paths@0.1.3
  - @oxidian/calendar@0.1.3
  - @oxidian/drawing@0.1.3

## 0.2.0

### Minor Changes

- aa55014: Your phone can now set up a vault for you. A paired phone can make join links: a link for one of your own devices, a link for a new person if you're an admin, or a link that pairs another phone. Each link needs your phone's screen lock or fingerprint, which the server checks with a key your phone registers once. Your other devices are told whenever your phone makes a link for a device or a person. With a device link it just made, the phone can download your vault into a folder before Obsidian opens it, seeing only what you can see; the link stays unused until that vault's Obsidian joins with it.

### Patch Changes

- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
  - @oxidian/protocol@0.1.2
  - @oxidian/access@0.1.2
  - @oxidian/content@0.1.2
  - @oxidian/filters@0.1.2
  - @oxidian/metadata@0.1.2
  - @oxidian/notes@0.1.2
  - @oxidian/paths@0.1.2
  - @oxidian/calendar@0.1.2
  - @oxidian/drawing@0.1.2

## 0.1.37

### Patch Changes

- 4ab7a26: Edits a device hadn't sent yet when a large note's segments were split, joined or rebuilt by another device or the server are moved onto the new segments instead of being lost without a word. Edits to neighbouring lines no longer make a conflict copy; only both devices changing the same line does. A spreadsheet's cells and a drawing's shapes are moved whole lines at a time, prose letter by letter. The server keeps each replaced segment readable for 30 days so a device can merge against it.
- 828a1e0: New files reach the people you share them with in about a second instead of 30 seconds: notes made with their text (a paste, a template, a PDF's companion note, a drawing, a new spreadsheet) and attachments such as a pasted picture. A note you make empty is still held while you type its name and first words, so there's time to add `Private: true`, even when Oxidian reads it only after you've started typing, and renaming it or moving it to another folder starts the wait again; closing its tab shares it at once (switching it to Reading view, or to another note in the same tab, doesn't), and you can set how long it's held in the sharing settings ("Hold my new notes from others while I type their name": 30 seconds, 5 seconds or off). A pasted picture still waits for the embed in its note, so a picture pasted into a private note is never shown.
  
  This needs the server update that comes with this release; until your server has it, new files are held for 30 seconds as before. Devices still on an older Oxidian keep the 30-second hold for the files they make.
- 52f9cc8: A new note's first text reaches your other devices within about two seconds, instead of the note showing there empty for up to 30 seconds. Later typing is still gathered as before.
- 907fb04: A file that isn't a note can have a live presence of its own: an awareness with no document, which the server passes on to everyone with the file open who may read it. PDFs use it, so people see each other's pointers in a PDF whether or not it has a companion note yet. The file keeps syncing as a file meanwhile. An older server ignores the request, and nothing else is held up by it.
- 328d368: Someone who may only read a note can no longer show the others a preview of a change in it. The server now drops what a read-only person has in hand from the presence it passes on, and keeps their name, place, cursor and smooth pointer. Devices running the new drawing previews need this server release for that protection; until it's deployed, the plugin still draws a reader's embed, picture or PDF preview only as an empty box.
- Updated dependencies [8350d5e]
- Updated dependencies [4ab7a26]
- Updated dependencies [828a1e0]
- Updated dependencies [907fb04]
  - @oxidian/protocol@0.1.1
  - @oxidian/content@0.1.1
  - @oxidian/notes@0.1.1
  - @oxidian/access@0.1.1
  - @oxidian/filters@0.1.1
  - @oxidian/metadata@0.1.1
  - @oxidian/paths@0.1.1
  - @oxidian/calendar@0.1.1
  - @oxidian/drawing@0.1.1

## 0.1.36

### Patch Changes

- 83709b0: The server now applies a calendar view's filter the way Obsidian 1.15.1 does, for the whole Bases language: every function and method, `*`, `/` and `%`, list items such as `x[0]`, regular expressions, and dates with time zones and daylight saving. Links are compared by the file they lead to, so a filter like `For != link("Malte Arthur Refslund", "Arthur")` works on the phone. A link only ever leads to a file the person may see. When the phone says which base a view comes from, the base's formulas work in its filter and `this` means that base, and the phone can ask for each note's formula values to show and sort by. When the phone asks for it, each note in a view it gets without the text carries a fingerprint of the text, so the phone can tell when its own copy is out of date; while a note is being typed in, the fingerprint changes at most every 30 seconds. A note the server couldn't read (one with a frontmatter too large to read, say) is no longer left out of every view: the parts of a filter its folder and name settle are applied, the rest can't be, and it comes without its properties; each answer says how many such notes it holds, so the phone can say so. A few things still can't be applied, such as `image()`, `icon()`, `html()`, `random()`, `file.ctime`, `file.backlinks`, a note's modified time and size, and the links of a note that Obsidian may read differently. The server also limits how much work one person's filters may make it do. In all these cases the phone names what it couldn't apply in its warning line and shows more notes rather than fewer.
- c717c76: The server reads a note's properties the way Obsidian 1.15.1 does, with the same YAML reader. A property holding a nested list or map (`meta:` with indented lines under it, `loc: {lat: 1}`), text over several lines, anchors and other YAML now read as in Obsidian; before, such a note was left out of every view on the phone. The frontmatter starts and ends where Obsidian finds it: `---` alone on the first line opens it, the first line starting with `---` closes it, and `...` doesn't. A note whose frontmatter isn't valid YAML (a property written twice, say) shows no properties, as in Obsidian, but still appears in views that don't ask about properties. A note with a property that is a markdown link with nothing between its brackets (`[x]()`) has nothing at all, as in Obsidian, whose reader gives up on it: no properties, and none of its tags or links, the body's included. Tags come from `tags` alone, as in Obsidian: not from `tag`, and a value with a space in it (`tags: a b`) gives no tag. A link in a property counts only when the whole value is one link.
  
  Sharing follows the same reading. A note whose frontmatter couldn't be read before was kept as it was; now it is shared by its properties and the sharing rules, as any other note, so one that says it is private is hidden, and one that was hidden only because it couldn't be read may open up, for a note already on the server only once you share it (below). A rule on tags stops matching a note whose tags came from `tag` or from a value with spaces. So a note written from now on with `--- ` (a space after the dashes) as its first line, `...` closing its frontmatter, or `tags: private work` is not private, as in Obsidian, which shows it no properties or tags. A note whose frontmatter isn't valid YAML, or that has nothing at all as above, keeps the access it had (a new one is shared with nobody), and opens up none of the pictures it embeds, as before.
  
  After the upgrade the server reads every note it already holds again, a few at a time, so notes left out of the phone's views before appear there without anyone editing them; no note's text is changed. Nobody made that change, so a note that turns out to be private is hidden from the others at once, and one that would now open up stays as strict as it was until you choose "Share as it is now" for it in the Sharing view (then it opens after the usual 30 seconds). That way a note the server kept private before the upgrade stays private, however it reads now: one written with `--- `, `...` or `tags: private work`, say, or one whose frontmatter it couldn't read and someone else edited. (A note kept on the server as a whole file, because it was too large to edit live when it was uploaded, is read again at its next upload.) A note that fails to be read again keeps what it had, is tried once more when the server next restarts, and after that waits for its next edit. A frontmatter too large or too tangled to read (over 64 KB, more than 200 anchors and aliases, nested over 256 deep, or an alias inside what it names) leaves its note out of views and shared with nobody new; before, the limit was 1 MB. The largest frontmatter in a real vault we measured was under 2 KB, and every edit to a note re-reads its frontmatter when the frontmatter itself changed, so the limit keeps typing in one quick; typing in the rest of the note no longer re-reads the frontmatter at all. Changing properties from the phone refuses an edit that would break the note's YAML or change a property it didn't name. A handwriting note's drawing goes after the frontmatter as Obsidian finds it, so it can no longer push a frontmatter (and its `private`) down. In Obsidian, the sharing rule preview, the placeholder kept of a note that is only on the server, and where a long note is cut into segments follow the same rules.
  
  Bases are read with the same YAML reader and limits, so a base and a note's frontmatter read alike: a large base (up to its 256 KB limit) takes about a second at most, where it could take most of a minute, a key written twice or more than 200 anchors and aliases are refused as in a note, YAML 1.1 types such as `!!timestamp` read as plain text, and a base with an alias inside what it names is kept without views instead of failing the whole upload it is part of.
- 6665be1: A paired phone's key may now read any file its person may, not only the folders chosen when it was paired. Sharing rules still decide: a note that is private, or hidden from that person by a rule, stays out of the phone's answers, its live updates and its note search. The phone still downloads only what its own subscriptions ask for. Its edits follow the person's rights too: it can tick to-dos and change properties in any note they may edit, and make notes and handwriting anywhere they may make notes from Obsidian. Note search (`notes/find`) now covers every note the person may see, page by page (`next`), with no 200-note limit; it can also look up one note by `id`, and list other kinds of file with `kinds`. It reads only names, and only about a page at a time: a search that matches nothing no longer goes through every file. Phones paired before this update catch up at once: the server forgets the answers it had worked out within their folders and wakes each phone it can, which then asks again and gets everything it may see (one it can't wake does so at its next sync). Older Obsidian versions that still send folders when pairing a phone keep working: the folders are ignored. Their per-phone folder ticks are answered as done and change nothing, instead of showing an error.

## 0.1.35

### Patch Changes

- b320a63: The server reads Obsidian bases (`.base` files), so the companion app can follow a base's calendar views: a subscription can ask for every base's filters and views, and can follow a view's filter as Obsidian reads it (`lenient`), saying which parts it had to skip. Bases stored before this release are read the next time the app asks for a subscription's answer. Filters now understand `file.fullname`, read a file field's name in any letter case, and refuse one the server can't read when the filter is given, instead of failing while it runs.

## 0.1.34

### Patch Changes

- 1a936dd: The calendar engine reads `Deadline` (the lead-up before an entry's start) and `Done`, so calendars the server serves carry deadlines to the phone.
