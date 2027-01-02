# @oxidian/sync-client

## 0.6.28

### Patch Changes

- f30e8e5: `oxidian add` asks the server only for the list of the folders it names, no longer for that of every file in the vault. In a vault of 28,000 files the full list kept the server busy for nearly a second and was 8 MB to fetch, and everybody else waited meanwhile; the list of a folder of 150 files takes about ten milliseconds and 50 kB. When what an AI access may see changes, each of its computers now asks for the folders it keeps, where all of them asked for everything at the same moment. Only when a file is no longer where it was does one ask for the full list, before it takes the file for gone. In Obsidian, a folder that a device keeps again and a folder that is renamed on a device with only a part of the vault are asked for alone too. Nobody sees more than before. An access with Private files that was given no private file yet may get a file that somebody has just made up to half a minute later, as every other access does. Both the server and the program or plugin have to be updated for it; until then everything works as before.
- Updated dependencies [f30e8e5]
  - @oxidian/protocol@0.7.13
  - @oxidian/content@0.1.24
  - @oxidian/metadata@0.1.24
  - @oxidian/notes@0.1.24
  - @oxidian/paths@0.1.25

## 0.6.27

### Patch Changes

- d9b22c5: A note is no longer deleted along with words that whoever deletes it never saw. When somebody wrote in a note, and it was deleted on another device or by an `oxidian` program in the seconds before that was told there, the note went for everybody, and what had just been written was only left in the trash and in the note's kept versions, with nobody told. Now the server compares: with words in the note that the deleting device doesn't have, the note stays, comes back there with them, and can be deleted again by whoever still means it. The same goes for a note that is deleted while it is still being opened. What was read on the screen goes with the first delete, and what only took words out doesn't keep a note. `oxidian flush` names, once, each file that is here again as somebody changed it before it was deleted, and where it is now: it said "done". The `delete` tool of an access takes `expect`, the version it read, as `write` does. Without it, and from a phone's widget or a device that isn't updated yet, a delete is refused once where somebody has just written in the note.

## 0.6.26

### Patch Changes

- b6c25cf: `oxidian add` on a machine that joined a vault, and a device that keeps a folder again, now get many notes and small files with one request, up to 200 notes or 32 files, where each took a request of its own. Where each answer takes a quarter of a second, a folder of 400 small files comes down in about 2 seconds instead of 100. On a slow line fewer come at once, so that a phone that is open for a few seconds only gets on with it each time. An older server that doesn't know the question for many notes gives them one by one, as before.
- 5a5251b: `oxidian add` fetches a folder of many small files up to eight times as fast: it fetches eight files at a time, where it waited for each one's answer before it asked for the next. In Obsidian, a folder that a device keeps again comes back several files at a time as well, up to four times as fast on a computer and twice on a phone. A file that takes a while on the line there is still comes by itself, so that also a device that is open for a moment only gets on with it each time. When the connection breaks off, or the server's request limit is reached, nothing more is asked for until the next try, which fetches just the files that are still missing. Files that only the server fails over, or that something on the way to it holds back, keep none of the others from coming, however many they are. A new file at the place of one that others have just moved away is no longer written over the one that is still here.
- Updated dependencies [b6c25cf]
- Updated dependencies [8e3c9fe]
  - @oxidian/protocol@0.7.12
  - @oxidian/content@0.1.23
  - @oxidian/metadata@0.1.23
  - @oxidian/notes@0.1.23
  - @oxidian/paths@0.1.24

## 0.6.25

### Patch Changes

- 8149de6: Where others write all the time, the `oxidian` program answers `flush` again, and Oxidian goes through a large vault as quickly as in a quiet one. While it went through its files it read what was new in the vault before every single one of them, also before those it had nothing to send of; with a server that takes its time that made minutes of seconds, and everything else waited behind it. Now it reads what is new before each file that it sends something of, and goes over the others at once, also over those that something still writes to and that have to wait for that. New files that go up together have one such read for every twenty of them, and one before they are there for others. If what is new can't be read, no new, moved or deleted file is sent until it can, nor a changed one that isn't a note, and each of them says why. They go as soon as it's read. What you write in notes that the vault has still goes, as it's joined with what others wrote there.
  
  `flush` no longer waits until there is nothing at all left to do, which never came. It waits for its own look at the files, and then for as long as `--wait` says, or a few seconds. If something is still on its way then, because files here are written to all the time, it says that it isn't done, and names the files that it knows of. It says that it's done only when its own look went over every file, nothing else is waiting here, and the server has answered for each of them.

## 0.6.24

### Patch Changes

- dc0be14: A workspace's new machine is ready much sooner in a vault with a long history, and many of them joining at once hold up everybody else less. In an empty folder, `oxidian` used to read all that ever happened in the vault before it did anything else: with 20,000 changes, over a slow line, that took 18 seconds. Now it begins with the vault as it is, which takes 2 seconds there (7 for a workspace that may see Private files, as the server then looks through the changes for it). It learns of whatever happens from then on, as before. With `--use-existing`, or when there are files in the folder by then, it still reads everything. The server has to be updated too.

## 0.6.23

### Patch Changes

- Updated dependencies [8a1f5eb]
  - @oxidian/paths@0.1.23

## 0.6.22

### Patch Changes

- 5b2c352: When a folder is kept on a device again and the server fails while its files come down, Oxidian says so until they are here: "Sync incomplete: 20 files haven't come down yet" in Obsidian, "Not here yet: 20 files" in the answer of `oxidian status`. Until now both said that everything was in sync, though files were missing. As before, they are tried again by themselves, every minute.
- 4a3ce62: When you have missing files brought back and the server fails over some of them, a plugin, Oxidian too, is put in place only once its main.js and manifest.json are both here. Until now the rest of it went in at once, and without them the plugin couldn't start. If only its styles.css is missing, the plugin runs without it until it comes. As long as Oxidian's own files can't come from your vault, an update of Oxidian goes in all the same, and no Reload goes ahead without them.

## 0.6.21

### Patch Changes

- 4242376: `oxidian add` no longer asks for a file to be moved back or removed that others moved. When somebody renamed a file or a folder in the vault while `add` ran, it said that the vault didn't have the file at its new place yet, and to move it back or remove it there: whoever did that undid the rename, or deleted the file, for everyone. Now `add` looks again at what changed while it ran, and a file that is within what was asked for isn't mentioned. Of any other it says where it is, and of a folder whose files others all moved to one place, that this place has to be added for what comes there later. With `--json` these are under `movedOrDeleted`, beside `missing`; `downloaded` has files by the names they have by now.
  
  `add` ends with exit code 0 only when all that the vault has by then below what was asked for is on this machine, less what this machine leaves out. A file that others deleted meanwhile is no failure any more. One that they moved to where this machine keeps nothing, before it came down, still is, with where it is. So is something asked for that the workspace can't see any more.
  
  Of a file that was moved on this machine and that the vault didn't take, `add`, `flush` and `status` name the place where the vault has it now. They said "Move it back", which undid a rename that others had made since.

## 0.6.20

### Patch Changes

- b8b734c: Settings → Sync now lists the folders and files that this device doesn't keep or has on demand, with how much is in each. You can change each one there, or keep it here again. You can also type where a folder is in your vault to choose it. That way you can choose a hidden folder too, whose name begins with a dot and which Obsidian doesn't show. Nothing changes on your other devices.
- b41bbfd: A new picture waits until it's clear which note it belongs to. Until then you find it in Settings → Oxidian → Sync → "Held back from others", where you can also share it yourself.
- e71a1b0: A file that stays on your device for a while after you chose "Don't keep on this device", because a note or another program has it open, is no longer deleted for everybody when you then delete it yourself. Only your device lets go of it. It also goes by itself once the other program has closed it. Oxidian tries that every few minutes at first, later once an hour, and right away when you open Obsidian. You are told how many files can't be removed yet, and some of their names.
  
  A file that you move to another folder in Obsidian still moves for everybody. One that you deleted before you chose is still deleted for everybody. So is one that you delete after you chose to keep the folder on your device again. And so is a note that was open when you chose, if you rename its folder without a connection, close the note and then delete it. A file that an earlier version of Oxidian left on your device may not count as one that was to leave: for that one, choose to keep the folder on your device, and then not to, once more.
  
  A choice for a large folder is now carried out to the end when Obsidian closes on the way. Before, a folder that you wanted on your device again could stay empty.
- 815c23d: What somebody else just wrote in a note no longer disappears for everybody when you open that note right after another program saved it. It could go without a conflict copy. What the program saved stays too when it takes the file away for a moment as you open the note.
- f6d1e1a: A shape, a cell or a mark on a PDF no longer disappears for everybody when it's changed in two places at the same moment: where the drawing, spreadsheet or PDF is open, and by another program that saves the file, an earlier version that is restored, an agent, or handwriting on a phone. The same goes for a drawing or spreadsheet that you edit where another note shows it, or in its own note opened as Markdown. One of the two changes is shown, the same one for all of you. The other isn't, even if it was about something else of that shape, and you may not be told.
  
  A drawing in a note with Windows line endings no longer reads as empty when two people change it at the same moment, one of them before sync has opened the note.
  
  Update Oxidian on all devices, and the server: with an older version on one side, a shape can still disappear that way. So it can when somebody types in the lines of the drawing or spreadsheet itself, in the note opened as Markdown.
- 0dbc59f: "Don't keep on this device" now only removes a file as it was when Oxidian last looked at it, a moment before. What another program saves in it just then, or before you open Obsidian again after it closed on the way, goes to the vault first. Only then does the file leave your device.
  
  If an earlier version of Oxidian was removing files as Obsidian closed, they are now compared with the vault before they go. One that may hold something that isn't in the vault now is kept in `.oxidian/unsaved/` on your device, and you are told. A file that another program has open no longer keeps sync from starting.
  
  Files of a large folder leave your device sooner on a slow disk.
- Updated dependencies [9380b2a]
- Updated dependencies [b41bbfd]
- Updated dependencies [f6d1e1a]
- Updated dependencies [b2531b1]
- Updated dependencies [ca9e277]
  - @oxidian/metadata@0.1.22
  - @oxidian/protocol@0.7.11
  - @oxidian/notes@0.1.22
  - @oxidian/content@0.1.22
  - @oxidian/paths@0.1.22

## 0.6.19

### Patch Changes

- 305ab77: Files that something wrote again just as they were (a folder copied over itself, a backup put back, a tool that writes all its files anew) are read and compared with the server once. Until now that was done again every time sync looked through the vault, for good: with many such files the `oxidian` program was busy for minutes at a time, and every `oxidian flush` waited for it. Notes were never affected.

## 0.6.18

### Patch Changes

- ed6088f: A file that a device moves out of a Private folder before it has caught up with your other devices waits under "Held back from others" until you share it.
- Updated dependencies [ed6088f]
  - @oxidian/protocol@0.7.10
  - @oxidian/content@0.1.21
  - @oxidian/metadata@0.1.21
  - @oxidian/notes@0.1.21
  - @oxidian/paths@0.1.21

## 0.6.17

### Patch Changes

- c9533de: Programs that ask whether files are on the server (docs/sync-status.md):
  
  - A note that another program has locked no longer makes the other files in the question look as if the server were out of reach.
  - An answer that was left from before is taken away before a new question of the same name is answered.
  - In a vault on a Windows network drive each file is read anew for every question, as Windows tells of changes made on other computers only seconds later.
- 2c9e91b: Programs that ask Oxidian many small things at once (docs/sync-status.md) wait less for one another. Questions about up to ten small files each now share a request to the server, and so do questions about folders that ask the same: who sees them, or whether an AI gets them. Each had a request of its own before, some seconds apart when there were many. Of folders, only so many go together that each is looked at as closely as before. A question about files that also asks who sees them still has its own.

## 0.6.16

### Patch Changes

- 09518ec: Programs that ask Oxidian whether files are on the server (docs/sync-status.md) hear it much sooner when they ask about many files.
  
  - A question about one file no longer waits until a question about hundreds is through.
  - Files that haven't changed since they were last read for a question aren't read again. The server is still asked about them each time.
  - While files are still being read, the answer already tells what was found, and `checked` says how many files were looked at.
- 7ea3a64: When somebody else has a PDF open too, your first marks in it are saved at once and stay on their screen. They used to vanish there after two seconds, and came back once you stopped drawing. Two people who start marking the same PDF at once share one annotations note, with no conflict copy. This needs a sync server of the same release or later.
  
  If your marks still aren't with the others after ten seconds although you're connected, Oxidian tells you.
- Updated dependencies [09518ec]
- Updated dependencies [22b478f]
  - @oxidian/content@0.1.20
  - @oxidian/notes@0.1.20
  - @oxidian/protocol@0.7.9
  - @oxidian/metadata@0.1.20
  - @oxidian/paths@0.1.20

## 0.6.15

### Patch Changes

- df92d3d: A sharing rule saved earlier that is longer or more deeply nested than Oxidian now reads keeps its text. The rules in Oxidian's settings say which one it is, why, and that it counts as hiding all your files from those it's for until you change or delete it: no new ones reach them, and those they have go when they move or their properties change. Your own files stay on all your devices. A calendar view on the phone whose saved filter is over the limit says that the server refused it, instead of showing nothing.
- 49bbef6: When one of Oxidian's own files goes missing on a device while Obsidian is open, sync puts it back in place as soon as it notices, usually within about a minute. Since 0.16.5 it could take up to a minute longer, and if Obsidian was closed in that time, Oxidian didn't start again. Files that went missing together are put back together, and a plugin's update no longer goes in without the one of its files that was saved here at that very moment.
- afe8cc6: If the server should ever turn down the same open note over and over, Oxidian now pauses between its tries, a little longer each time. Opening the note yourself, or getting your connection back, never waits for that.
- a3ac2b6: When a program adds a line to a log or another plain text file that this device keeps on demand and hasn't downloaded, that line no longer replaces the whole file for everybody. The line is moved to `.oxidian/unsaved` on this device, a notice says where, and the whole file is downloaded. On Windows this can wait until the program closes the file. When a program saves the whole file with a change in it, the change syncs as before. Canvases, SVG pictures and HTML pages also work as before; a JSON, XML or CSS file that is saved with something quite different in it is kept aside too.
- 9d3c3df: When many files are missing on a device and you are asked what should happen to them, Oxidian's own files among them come back by themselves, without waiting for your answer.
- bcc3014: When you may no longer change a note, what you wrote in it is kept in `.oxidian/unsaved/` before the note goes back to everyone's version. So it is also there when Obsidian closes at that moment, or before sync has got to it, when the disk is full for a while, when you rename the note just then, or when another program saves it once more.
- b52fd96: When you change a file that you aren't allowed to change, or move or delete such a note, Oxidian now tells you once, and why: you may only read it, only an admin can change it, it would get too large, or you no longer have access to it. If your version was kept, it says where. Before, it said "Only an admin can change" of any such file, and again every minute for a note you had deleted.
- Updated dependencies [6d1d321]
- Updated dependencies [df92d3d]
- Updated dependencies [cb47659]
  - @oxidian/notes@0.1.19
  - @oxidian/content@0.1.19
  - @oxidian/protocol@0.7.8
  - @oxidian/metadata@0.1.19
  - @oxidian/paths@0.1.19

## 0.6.14

### Patch Changes

- d62017a: Oxidian now always asks before "Don't keep on this device" removes files. While sync was still loading, or still going through your files for the first time on a new device, it could remove them without asking. When it may not know of all files there yet, the question says so. Holding down Enter no longer answers a question by itself either.
- b2909ca: In a spreadsheet that several people have open, everyone sees what someone types in a cell as they type it, letter by letter, over the cell and in the formula bar. Until now a cell showed only after Enter.
  
  - What is typed isn't in the note until it is entered. Escape takes it away for everyone at once. Closing the note enters it, as before. When the connection breaks off in the middle, it goes by itself: after about two seconds, or up to twelve when nothing more was typed for a while.
  - When rows or columns are moved, inserted or sorted meanwhile, the text stays with its own row. Where Oxidian can't be certain which row that is, it hides the text for a moment.
  - Two people can type in the same cell. Each keeps their own text, and what is entered last stands.
  - Someone with an older version of Oxidian goes on as before: they see who is typing where, and the text once it is entered.
- 10150f1: What you write without a connection now also reaches your other devices when this device was put back to an earlier state before, for example a whole phone or computer from a backup. Some of it could stay on that device, and nothing said so.
- 7521d1d: Drawings: a shape that several people change at the same moment no longer disappears for all of them.
  
  - Two people who moved, resized or typed in the same shape at once could see it vanish a moment later, though nobody had deleted it. Now one of the two changes is shown, the same one for everybody.
  - When both had written words in it, only one person's words are shown. The other person is told so.
  - Whoever opens the drawing while words are hidden in it is told as well. So is whoever changes the shape in a way that takes those words out of the note.
  - The notice shows the hidden words, and you can copy them. Now and then it comes twice. It doesn't come if you wrote the words and then closed and opened the drawing again before the other person's change reached you.
  - When one deletes a shape while another changes it, it stays, as it was changed.
  - This is for drawings opened as a note of their own. Everybody in the drawing needs this version. It's rarer as soon as one of them has it. (In a note with Windows line endings it can still happen, seldom.)
- 9d24677: What you write in a note that you may only read, or paste into one that gets too large, is no longer lost when the connection drops at that very moment. The words stay in the note until you are connected again. Then they are kept in `.oxidian/unsaved/`, and you are told. The same goes when you choose "Don't keep on this device" for the note at that moment: it leaves once your words are kept.
- Updated dependencies [bf6ab25]
- Updated dependencies [7521d1d]
- Updated dependencies [e9d9893]
- Updated dependencies [9947a52]
  - @oxidian/protocol@0.7.7
  - @oxidian/notes@0.1.18
  - @oxidian/content@0.1.18
  - @oxidian/metadata@0.1.18
  - @oxidian/paths@0.1.18

## 0.6.13

### Patch Changes

- b4f9a6a: A file that waits because it keeps clashing asks you, and stops asking when it's settled.
  
  - The notice has a button: "Keep both versions". Before, it only sent you to the settings. It comes once a day for one file.
  - On a computer the status bar says in words that a file waits for you, also after the notice is clicked away.
  - When the two versions become the same by themselves, the question goes. Before, it stood in the settings until you answered it or Obsidian started again.
- af8ed34: What you and others type in an open note mostly stays there while another program keeps saving that note.
  
  - A program reads a note and saves it whole a moment later, so its text lacks what was typed in between. Oxidian puts that back. When it happened twice in a row, some seconds of everybody's typing could still go, without a word.
  - Now it stays in nearly all of these cases. It can still go when a program takes more than a second between reading and saving, adds its text exactly where you type, or adds the very same line each time, if that happens twice in a row while nobody types.
  - The price: when a program takes out what was typed a moment ago, you may see that come back a few times within some seconds. What the program wrote for it may then be there more than once. Then the program gets its way.
  - A line that such a program adds could come in twice when it saved again within a moment. That is rarer now.

## 0.6.12

### Patch Changes

- Updated dependencies [603275e]
  - @oxidian/protocol@0.7.6
  - @oxidian/content@0.1.17
  - @oxidian/metadata@0.1.17
  - @oxidian/notes@0.1.17
  - @oxidian/paths@0.1.17

## 0.6.11

### Patch Changes

- 3fbbaed: A program that asks whether anybody else sees a folder gets its answer in a moment, also while Oxidian is busy.
  
  - Until now anything that waited anywhere in the vault made that "unknown" for every folder: files on their way, or deletes that wait for your yes. After many new files that took minutes.
  - Now it goes by the folder that is asked about, and by those above it. While a file in one of them is being moved or deleted, here or on another of your devices, it's still "unknown". So it is for a moment when anything in the vault is renamed just as the question is answered.

## 0.6.10

### Patch Changes

- 0afd9e9: When you close Obsidian, your cursor goes from the others' screens at once. It used to stay there for up to 30 seconds.
- b51ce75: A file you make right after typing in a note and closing it now reaches the others in a second or two. Before, it could take up to half a minute.

## 0.6.9

### Patch Changes

- ae99d48: A note no longer goes back to an older text when its folder has other capitals in the vault than on the disk.
  
  - On Windows, macOS and Android, `Plans` and `plans` are one folder. Where the vault knew it by one name and the disk by the other, Oxidian could take a note in it for a new one after a program had written it. The newest text then ended up in a conflict copy, and the older one was put back.
  - A note that got new capitals in its name and was written into while Obsidian was closed no longer gives a conflict copy either.
  - Two computers whose folders differ in capitals alone no longer tell each other to rename them again and again. Each keeps its own.
  - A program that asks whether such a file is on the server now gets the right answer. It used to stay "waiting".
- ae99d48: When a spreadsheet or a drawing is open in its own tab and another program saves its file while you or somebody else works in it, everything stays: the cells that were typed, the shapes that were drawn, and what the program wrote. A few cells in a row used to go now and then, for everyone. It's the same without a sync server. Only where both change the same cell, one of the two is kept.
  
  The file of a spreadsheet or a drawing is no longer empty for a moment as it's saved on a computer, so a program that reads it just then finds all of it.
  
  One case is left. Cells that a program took out by saving an older text are put back some milliseconds later. When it changes the file again before that, they are gone for good: a script that fills a sheet in a quick loop can take out everything that was typed in that moment, not just a cell or two.
- ae99d48: Settings → Oxidian → Sync → Recently deleted has a button "Versions" on each deleted note. It shows the earlier texts that are kept for 30 days, and copies or restores the one you want. Until now only the last text came back. The history of a note that is there has a button to copy a text, too.
- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
  - @oxidian/content@0.1.16
  - @oxidian/protocol@0.7.5
  - @oxidian/notes@0.1.16
  - @oxidian/metadata@0.1.16
  - @oxidian/paths@0.1.16

## 0.6.8

### Patch Changes

- 473720c: A vault folder that was set up anew where an earlier one was deleted is no longer taken for the earlier one, also when its join link was used or has expired, when Obsidian was closed in the middle of joining, or when it stayed open while the folder was replaced. Until now, files that were missing in it could be deleted for everyone in the vault, and when the new vault was another person's, private notes of one could reach the other.
  
  A vault folder that lost Oxidian's own file with its id may have lost notes the same way. Those come down again now. Until now they could be deleted for everyone. When Oxidian finds that the id is gone while Obsidian is open, it sends nothing until it has given the folder a new one and started over in it. It waits with that for as long as files in the folder still come or go, so a folder that is just being deleted isn't deleted for others too.
  
  When sync starts over in a folder and Obsidian is closed in the middle of that, the next start goes on with it. Until now, what hadn't been brought down yet could be deleted for everyone, and changes to a note that hadn't been sent could be lost.
- 7f5298e: A vault's first sync on a phone goes on where it stopped, however briefly Obsidian is open each time. Until now it kept its place only after every 500 changes in the vault. When Obsidian was closed before that, the next start began the same 500 again: the rest of the vault never came, an update of Oxidian neither, and what was written on that phone wasn't sent.
  
  A server with this version helps phones with an older Oxidian too: on their first sync they keep their place after every 50 changes.
- 1ea1431: "Update now" in Settings → Oxidian → Updates no longer waits for sync to be done with everything. It works in the middle of a vault's first sync, also when the same update is already waiting there to be installed by itself. It works while your server gives no answer, and when another version that was on its way from your vault doesn't arrive. The older version in your vault isn't put back over it, even if this device hadn't heard of that one yet. While it works, the page says what it's doing, what you can do if it doesn't go on, and if the update couldn't be installed, why.
  
  When an older Oxidian on a phone updated itself in the middle of the vault's first sync, the new version now stays too. Until now, the older one from your vault was put back over it.
  
  An automatic update that waits for the first sync to end is no longer downloaded again each time Obsidian is opened.
  
  The page also says how an update gets to your device and what it waits for, also after a restart, and whether sync runs on this device at all. Where it doesn't, because the device was removed from the vault, say, the update isn't announced as coming through sync any more: with automatic updates on, the device then installs it by itself.
  
  Settings → Oxidian → Sync now says when a device was removed from the vault, when the server doesn't let it in, or when sync couldn't start, and what you can do. Until now it said that it was retrying, or starting.

## 0.6.7

### Patch Changes

- 48f6d6b: `oxidian status --json` says as `closedToOthers` whether every folder that an access with Private files may write in is closed to everybody else. The server is asked each time, and it holds for that moment: you may open a folder at any time. It's left out when that isn't known, as with an older server.
- 48f6d6b: A file that an AI or its person moves to where a new file was a moment ago stays the file it is, with its history, also when another file much like it is deleted right after.
- 48f6d6b: A file that an AI sent with `oxidian flush --allow-new` stays in your vault. Until now it could be taken out again when a file like it was deleted within the next two minutes.
- 48f6d6b: An AI on a machine of its own can delete or rename a note that it copied into a folder of exact files before. Until now the copy was taken for the note, moved there, which isn't possible, and the note stayed in the vault.
- 48f6d6b: A file that you marked Private by itself is marked so again when you restore it from the deleted files, and when it comes back under its name with the same text or much the same, for as long as the old one is still among the deleted files.
- 48f6d6b: When an AI on a machine of its own changes a file and renames it in the same step, your vault no longer ends up with neither of the two. If its access has your Private files, the new file goes to your vault right away, and waits there until you share it wherever others would see it. If not, it goes right away when everyone who will see it there sees the old one too. Otherwise it waits on that machine as before, but now the old file stays in your vault until it's settled: `oxidian status` and `oxidian flush` say so, with the command that does it. The program on those machines has to be the new one for this.
- 48f6d6b: When you or somebody else types in a note while another program changes that note's file, both stay in it: the words that were typed, and what the program wrote. Words, lines and now and then a whole note used to go. The same is true of tables, and of notes that are open in a tab. Only where both change the same word, what the program wrote lies beside the note as a copy. Two cases are left. In a sheet or table that is open in its own tab, a few cells can still go when a program saves its file in the same moment. And a program that takes some seconds between reading the note and saving it, while you type without a pause, can still cost a few words.
  
  Something that was written a moment ago may come back once when another program takes it out. Taken out again, it's gone.
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
  - @oxidian/protocol@0.7.4
  - @oxidian/content@0.1.15
  - @oxidian/metadata@0.1.15
  - @oxidian/notes@0.1.15
  - @oxidian/paths@0.1.15

## 0.6.6

### Patch Changes

- d80d1d8: A copy that another program makes of a file you marked Private, with the same content or most of its text, now waits until you share it, and so does the version before that it leaves behind. What you copy in Obsidian goes out as before.
- d80d1d8: When another program saves a file by taking it away and writing a new one, an edit that somebody else made of it no longer lands in between, where the program wrote over it. It waits until the new file is there, and both are kept. If no new file comes within ten seconds, the old one is back with that edit.
- d80d1d8: Oxidian asks you about files that look like backups of notes you marked Private.
- d80d1d8: If your access to a note ends just as you save it, what you wrote is kept on your device, in `.oxidian/unsaved/`, and Oxidian tells you where. Until now it could be lost when the save hadn't reached the server yet. Tables and other files were kept already.

## 0.6.5

### Patch Changes

- b9315a7: When many files vanish while Obsidian is open, Oxidian now asks before it deletes them for everyone, as it already did after a restart: more than half of your files (20 or more), all files of a small vault, or a folder of five or more files that another program emptied, whatever else it wrote meanwhile. The question says how many files are gone and from which folder, and has both answers as buttons: "Bring them back" and "Delete for everyone". Until you choose, none of these files is deleted on your server, and everything else keeps syncing. One that is made anew before you choose is the same file with a new text. Your answer is for the files that the question names. If more vanish after it, you're asked about those too.
  
  What another program deletes now goes from your other devices ten seconds after it deleted its last file, not at once. So Oxidian also asks when a folder disappears file by file, and doesn't when a program writes a folder anew right away. Files that a program makes and takes away again while it works hold up nothing else, and no file waits longer than ten minutes. What you delete in Obsidian goes right away as before, or two to three seconds later when it's five files or more, with and without a connection. One limit: files that are deleted in Obsidian one after the other, by a plugin say, look like single deletes of your own at first, so up to four of them can be gone before the question comes. And files that go with a longer pause in between, more than ten seconds for another program, more than two in Obsidian, count as single deletes. You find those under "Recently deleted".
  
  A program that saves by replacing the file no longer deletes it, also when it keeps the version before under another name, and also while Obsidian is closed: what is new at its name is the same file with a new text, and keeps its history and its own setting. When Obsidian is open, that holds for ten seconds from the moment the file last went, however often it was saved before (on a phone, where Obsidian can't tell who deleted a file, only for about a third of a second). If others don't see the file, the version before waits in most cases until you share it, in another folder too. When the file is gone and a program gives its name to another file of your vault instead, that one stays itself, with its own history and its own setting.
  
  An older copy of a folder that lies beside it no longer counts as the folder being moved, also when most of its files haven't changed since: Oxidian asks about the missing files, on every start too.
  
  Update your server together with the plugin. With an older one, what another program deletes in a lane goes at once, without a question.
- b9315a7: When files are missing on your device and Oxidian asks about them, you can now choose "Bring them back" in its settings: they come down again from your server. Without a connection they come as soon as there is one. The other choice is still to delete them everywhere. A file that can't be written on your device, because the disk is full say, is named in the sync status, and comes once it can be.
  
  The notice that asks about missing files goes away by itself once they are back or you have answered, and comes again only when more are missing. Files in a folder that can't be looked at no longer count as in sync.
- b9315a7: Obsidian's window no longer stands still for seconds in a large vault while thousands of files that were renamed one by one wait to be sent. And when a whole vault was taken away from outside, a note that was renamed without a connection before that, and made anew since, comes down again under its new name rather than its old one.
- Updated dependencies [b9315a7]
  - @oxidian/protocol@0.7.3
  - @oxidian/content@0.1.14
  - @oxidian/metadata@0.1.14
  - @oxidian/notes@0.1.14
  - @oxidian/paths@0.1.14

## 0.6.4

### Patch Changes

- c9ccd40: Backups of Private notes now wait to be shared.

## 0.6.3

### Patch Changes

- 9fb4b89: Files that another program moves, copies or replaces stay what they are, and one move that fails no longer stops the rest of sync.
  
  - A copy of a file with a setting of its own waits until you share it when something else is put in that file's place, up to an hour before the copy arrives. The same goes for a file you wrote in without a connection and that a program moved to the name of another one. A note, a table or a canvas that was only written on is the same file still, and a copy of it goes up as before.
  - Of other files, such as workbooks, documents and PDFs, sync can't tell whether they were only written on. So a copy of one with a setting of its own waits as soon as the first one was changed. It waits alone: whatever else is in the copy's folder goes up as before.
  - New files that have nothing of such a file go up as before. But programs begin each new file with the same content: within an hour after you filled in a new workbook with a setting of its own, another empty one waits until you share it too.
  - A program may put a file somewhere that has the name, the size and the time of another one. Sync now compares what is in them before it takes them for the same file, so everybody gets the text that is really there. A renamed folder isn't read through for that. Only some of its files are, unless one of them turns out to be another file, or many of them have the same size and time, as out of an archive.
  - When the server fails over the move of one file again and again, you're told once, and that file waits. So does what needs its old or its new name, such as a new file there, or the folder it came from when that has another name too: sync names those files as well. Everything else goes up, and these go as soon as the server takes the move, with their history.
- Updated dependencies [9fb4b89]
  - @oxidian/protocol@0.7.2
  - @oxidian/content@0.1.13
  - @oxidian/metadata@0.1.13
  - @oxidian/notes@0.1.13
  - @oxidian/paths@0.1.13

## 0.6.2

### Patch Changes

- ead9531: Working offline, you can delete a file and give its name to another one, by a rename or with a new file. Once you're connected again, each is what you left: the deleted file is gone, and the other one is a file of its own, with its own text and its own history. Until now it could be taken for the deleted file, and the delete never happened. This also holds when you close Obsidian before you're connected, for folders, for files kept on demand, and for longer chains of renames.
  
  - If somebody else changed the deleted file meanwhile, it isn't deleted: it comes back under its name. A file you renamed to that name gets a free one beside it, "Plan 2.md" for example. A new file you made there becomes a conflict copy.
  - A file that you take out of the trash again is the file it was, with what you wrote into it before you deleted it.
  - A program that saves a file by taking it away and putting it back at once still changes the same file.
  - A file that another program moved meanwhile is still the same one, also when something else got its old name.
  - Which new files wait until you share them goes by the same rule with and without a connection.
  - Not covered: files you deleted offline before this update, where a new file has the name and no rename that still waits tells of it. Those are taken for the old file one last time.

## 0.6.1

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
  - @oxidian/content@0.1.12
  - @oxidian/metadata@0.1.12
  - @oxidian/notes@0.1.12
  - @oxidian/paths@0.1.12

## 0.6.0

### Minor Changes

- 914ad68: Oxidian asks you once on each device about folders you marked Private that have nothing in them any more. If most of what was in one is in another folder now, it names that folder, and one press makes it Private. Only you are asked, and nothing changes unless you press.

### Patch Changes

- 914ad68: What another program writes into a file that is open in a tab goes to others the same way as when the file isn't open. This holds for notes, tables, drawings and the annotations of a PDF.
  
  - An ordinary edit, a formatter or `git checkout` reaches others at once, together with what you are typing.
  - When a program puts one of your Private notes over an open one of yours, the open one goes to your deleted files and the tab shows the Private one. What you type from then on goes into that one. If the open one is somebody else's, or was written in a moment before, it stays where it is, and yours gets a name beside it.
  - A note in two panes that you save by hand while you type has each word once.
- Updated dependencies [914ad68]
  - @oxidian/protocol@0.7.0
  - @oxidian/content@0.1.11
  - @oxidian/metadata@0.1.11
  - @oxidian/notes@0.1.11
  - @oxidian/paths@0.1.11

## 0.5.0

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
  - @oxidian/content@0.1.10
  - @oxidian/metadata@0.1.10
  - @oxidian/notes@0.1.10
  - @oxidian/paths@0.1.10

## 0.4.0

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
  - @oxidian/protocol@0.5.0
  - @oxidian/content@0.1.9
  - @oxidian/metadata@0.1.9
  - @oxidian/notes@0.1.9
  - @oxidian/paths@0.1.9

## 0.3.5

### Patch Changes

- 167d1f9: `oxidian add` with many paths asks the server for its list of files once, not once for each path, and `oxidian drop` no longer asks for it for each path either. A folder with a Git repository in it that was taken off a device comes back when it's kept again, without a restart. In a big vault, an agent's computer that joins no longer keeps everybody else waiting.
- 167d1f9: Files that came down into a folder just as it was renamed, as can happen during a device's first sync, are no longer deleted on every device and made anew under the old name. They go along to the new name as the files they are, with their history. Files that haven't come down yet by then stay under the old name, unharmed. A file or folder renamed just before Obsidian is closed, while sync was still busy with something else, stays the one it was too. A large file whose folder is renamed while it is written is fetched again, whole.

## 0.3.4

### Patch Changes

- 5b21494: When the notes and files of a vault were taken away from outside while Obsidian was closed, by another program or a cleaned disk, everything comes down again, also when something was changed on another device meanwhile. Before, they were deleted for everyone, in many vaults without a question. What was made anew there since, like today's note from its template, is kept beside what the vault has, and no longer replaces it. When only a folder was emptied, or all but a file or two of it, Oxidian asks before it deletes its files for everyone, from five missing files on, and says first that you can put them back.
  
  A part of the vault that can't be looked at (a drive that isn't connected, a link that leads nowhere, a folder closed to Obsidian) no longer keeps Oxidian from looking at the rest. Nothing in it is taken for deleted, the sync status names it, and everything else syncs. When the vault is a whole drive, the drive's own recycle bin isn't synced.
  
  If you delete every note of a vault on purpose while you're offline or Obsidian is closed, they come back once. Delete them again in Obsidian while you're connected. If you delete a whole folder of five files or more that way, Oxidian asks once more.
- 5b21494: Files other than notes, such as pictures and tables, that went missing right after they were sent are now counted with the other missing files, and Oxidian asks before it deletes many of them for everyone. If you answer after the files are back, that answer counts for no other file.

## 0.3.3

### Patch Changes

- cc8730c: When an update of a plugin couldn't be put in place and its old files are put back, the file that went missing comes back first. Before, Obsidian closed at that moment could leave a plugin, Oxidian too, without its manifest.json, and no longer list it.
- cc8730c: Renaming a note while there is no connection (or a slow one) and then making a new one with its old name, as "New note" does with "Untitled", no longer mixes the two up. The renamed note was shown empty to everybody else, or with what was typed into the new one, for as long as the new one was open, and opening it on the same device then lost its text there too. The same goes for a folder that is renamed while another one gets its old name.

## 0.3.2

### Patch Changes

- 6bd95f9: When many files are missing on your device, Oxidian asks before it deletes them for everyone. That question now stays until you answer it or the files are back: new files, a restart or excluding the folder don't end it, and it's shown once. What somebody else changed in a missing file comes back to you with the change. Your answer is for the files you were asked about: if many more go missing meanwhile, you're asked about those anew. Files you may only read stay in the vault whatever you answer, and you aren't asked about them again until Obsidian's next start.

## 0.3.1

### Patch Changes

- Updated dependencies [b96acf8]
  - @oxidian/protocol@0.4.1
  - @oxidian/paths@0.1.8
  - @oxidian/content@0.1.8
  - @oxidian/metadata@0.1.8
  - @oxidian/notes@0.1.8

## 0.3.0

### Minor Changes

- c23ce24: Other programs on your computer, such as a backup or a build, can now ask Oxidian whether files have reached your server, and have it look for new ones at once, hidden folders included. Your server is asked each time and compares the files themselves, so "it's there" is its own word. They ask with a small file in the vault's `.oxidian` folder, which never syncs, and the answer is just as local: it says nothing about your server, your key or who else is in the vault. Before it writes something personal, a program can also ask whether anybody else would see it there: the answer is yes, no or not sure, and "no" is only said of a folder that is closed as a whole. Nothing is written there until a program asks. Needs this version of the server too; an older one says so. For programmers, docs/sync-status.md in Oxidian's repository says how. Not on phones.

### Patch Changes

- Updated dependencies [c23ce24]
  - @oxidian/protocol@0.4.0
  - @oxidian/content@0.1.7
  - @oxidian/metadata@0.1.7
  - @oxidian/notes@0.1.7
  - @oxidian/paths@0.1.7

## 0.2.3

### Patch Changes

- 56fe33c: The `oxidian` program: when many files are missing in a folder it keeps, it deletes none of them in the vault until that's said to be meant. That can be said for single files now: `oxidian flush --allow-delete <file>…` deletes the ones you name and no others, also when one more has gone missing since. `oxidian status` names the files that are missing, where it only gave their number. `--allow-deletes` still deletes all of them.
- 56fe33c: In a folder that was a Git repository, a new file you make where you had deleted one that isn't shared with you any more syncs like any other. It was set aside in `.oxidian/unsaved` once.

## 0.2.2

### Patch Changes

- ed7e330: AI access: you can let an access use hidden folders you choose, such as `.scratch`. Folders whose name starts with a dot stay closed until you add one in the access's settings, by its name (every folder of that name inside the access's folders) or by its place. Chats may then do there what they may do in the folder around it, with everything in it except login files known by their name (`.env`, `*.pem`…) and the settings of Obsidian and Git. Other programs run what is in some of these folders, such as `.claude` and `.vscode`, by themselves: add those only for chats you'd let run commands on your computer, and on those of people you share the folder with. One at the very top of the vault can't be given. You can have the files there kept exactly as they were written, and a lane can be put in one. It needs this version of your server and of the program the agent runs; older ones go on as they were.
- ed7e330: Calendar: events in a folder of your own whose name happens to look like a lane's, such as `Lanes/Bowling club`, show in Obsidian and remind you again. The calendar now asks your server which folders are lanes, and goes by their names only until it has answered.
- ed7e330: A folder renamed without a connection no longer comes back beside the renamed one. Its files could end up in both places for everyone: when somebody edited them elsewhere meanwhile, when the folder was large, or when it was most of what the device had. A note moved on its own without a connection, and edited elsewhere meanwhile, lost that edit. What you rename or move is now sent as just that once you're connected again, so each file is there once, with its history, its sharing and every edit.
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
  - @oxidian/protocol@0.3.0
  - @oxidian/paths@0.1.6
  - @oxidian/content@0.1.6
  - @oxidian/metadata@0.1.6
  - @oxidian/notes@0.1.6

## 0.2.1

### Patch Changes

- f4037a8: Files in a folder that is a Git repository on one of your devices, and deleted on another meanwhile, stay on the first one as they are when the folder is no repository any more. They go to your other devices again once you change them. Before, a note deleted that way couldn't be saved any more.
  
  Taken out of the repository's folder, such a file is a new one of yours and syncs at once. Before, one that somebody had moved elsewhere in the vault went to the trash. A file you changed there and that isn't shared with you any more is still set aside in `.oxidian/unsaved`, with a notice, wherever you move it.

## 0.2.0

### Minor Changes

- 004fec4: AI access: one access for as many chats and computers as you like. A new one has no end unless you choose one; those you have keep theirs. It has no limit on requests, computers or chats: you see how many requests it made today. (Its deletes still stop after 100 in an hour, until that hour has passed or you allow more, and at most 100 lanes can be open.) The server keeps which chat changed which file, as far as that can be known, and which chat opened a lane. Lanes now lie in the folder they change, in "Lanes", so those of all chats are together; what an access may not see in that folder, it doesn't see in its lanes either. The server now always chooses a lane's folder itself: a `folder` sent when opening a lane is ignored, and the answer says where the lane lies. The instruction for agents names Bun first, and Node where there is no Bun.

### Patch Changes

- 004fec4: AI access: the program an agent runs tells your server which chat it works for, so you can see what each chat made. Where several work in one folder on one computer, you see which few it can have been. Claude Code, Codex, GitHub Copilot CLI and OpenCode say it by themselves; any other agent can with `--chat`. Opening a lane now answers where its files are, and the program's messages no longer speak of an end or a limit your access doesn't have.
- 004fec4: Sync leaves every Git repository in your vault to Git: now also a worktree or a submodule, whose `.git` is a file and not a folder, and one you clone or make while Obsidian is running, as soon as its `.git` is there.
  
  This update deletes nothing. A folder that was synced already stops syncing on the device that has the repository. Other devices, also those of people you share the folder with, keep the copies they have, and go on syncing them with each other. If somebody renames the folder there, or moves files out of it, those come to the device with the repository too, beside it. To remove the copies, first update every device that has the repository, then delete the folder on a device that doesn't have it. The repository itself stays, also on a device that was off meanwhile.
  
  If somebody stops sharing the folder with you, its files leave your device as they always did, also from a repository. The ones you changed there stay.
  
  When a synced folder becomes a repository, Oxidian no longer asks whether to delete its files everywhere.
- 004fec4: The program an agent runs: a file that was deleted in the vault, and that the agent moved twice in the same moment, is recognised at its last place too. It was held back there as a new file until somebody looked at it.
- Updated dependencies [004fec4]
  - @oxidian/protocol@0.2.0
  - @oxidian/content@0.1.5
  - @oxidian/metadata@0.1.5
  - @oxidian/notes@0.1.5
  - @oxidian/paths@0.1.5

## 0.1.11

### Patch Changes

- 8fa5439: AI agents: `oxidian`, the program an agent runs. It lists what is in the vault, downloads only the folders it's asked for, keeps them in step as ordinary files, and says for certain when everything it made is on the server. Logins, half-written files and build output stay out of the vault, and deleting many files at once has to be confirmed. The engine can leave files alone, hold back what may not go up, and keep a folder's files exact.
- Updated dependencies [8fa5439]
  - @oxidian/protocol@0.1.4
  - @oxidian/paths@0.1.4
  - @oxidian/content@0.1.4
  - @oxidian/metadata@0.1.4
  - @oxidian/notes@0.1.4

## 0.1.10

### Patch Changes

- 57437c8: What you typed offline no longer appears in the note twice, for everyone, when your device's storage had been full for a while and had room again by the time you were back online, and Obsidian was closed within a minute of that.
- 475783a: A note you delete while it's open, just as someone else renames it, is on every device again under its new name. Lately it was missing on yours, and nobody was told.
- 9d0143c: A file that isn't a note, like a canvas, a base or a picture, stays on your device too when you change it just as someone else deletes it. Your version of such a file was always kept for everyone, but it could go missing on your own device for good, when another program had the file open at that moment.
- 40828e6: When you type in a spreadsheet without a connection and leave it open, what you typed now usually stays beside its record, even if somebody changes the rows up to ten times meanwhile. Until now that held for only three changes if the spreadsheet was open on another device as well: from the fourth on, a notice said that your text wasn't saved, or it stood beside another record and nobody was told. It helps once the person who changes the rows has this version.

## 0.1.9

### Patch Changes

- bf46ff8: An update of Oxidian that someone who is not an admin installs stays on their device, until the vault has a build at least as new.

## 0.1.8

### Patch Changes

- b388f16: A file that is kept on demand is no longer deleted or emptied for everyone when Obsidian is closed or crashes while its space is being freed, or when the disk refuses part-way (the file is open in another program, or there is no room). At the next start the file is on demand again, or still whole, and it opens as usual. The same goes for a new file arriving on demand, for the properties of one changing on another device, and for one being deleted there. If you put something else in the file's place meanwhile, that is the new version; what you wrote into a note is kept as a conflict copy, and Oxidian says so. A file that an earlier Oxidian left like this is put right at the first start, or as soon as Oxidian can look at it, if that hasn't been sent as a deletion yet and Oxidian can tell it from one you emptied yourself. A file on demand that you deleted with Obsidian closed just before the update can come back at that start, once, if a download of it was cut short earlier.
- adcb36f: A note edited over a very long time, in thousands of sessions of Oxidian, no longer brings sync to a standstill. While such a note was closed, asking the server what was new in it could become too long a request to get through: once someone else changed it, nothing new arrived on the device any more, in any file, and what you wrote in that note stayed there.
- d325cf8: A note you move or rename and delete a moment later no longer comes back while your own device is still syncing the move; it did, on every device, with nobody told. It can still come back if the connection drops just as the server answers the move.
- 32e7738: When Obsidian ended in the very moment a picture, canvas or other file kept on demand had come down, and someone else changed that file before your next start, their change no longer gives way to your older content after an update from an older Oxidian.
- a6bc26d: A file that is kept on demand is no longer deleted for everyone when Obsidian is closed or crashes just as you open it, and a note opened that way no longer loses its properties or gets its text twice. The same goes for an old version being put back over a file on demand. And a note that sync was writing someone else's change into when Obsidian closed is finished at the next start; until now an empty conflict copy could go to everyone.
- fa4bb9a: Fixed: a note shared to read only, once words had been deleted from it, never came to a new device of the person it was shared with, and opening one that was there already had it refused and fetched again without end. Only what the server really lacks is sent now.
- a4d9da3: When the disk refuses part-way through writing someone else's change into a note (there is no room, or another program has the file open), what your file then lacks is no longer taken for your own edit and sent to everyone, nor kept as an empty conflict copy. The note is finished as soon as the disk lets it.
- edb89ee: A note or canvas you rename just as sync is about to look through the vault stays the same file for everyone, and someone else's change that is on its way to it at that moment is no longer lost.
- db4b744: Restoring an old version of a picture or other file that another program has open no longer deletes the file for everyone once that program lets go of it. The restore says that it failed, and the newest version stays.
- 2ee2549: What another program or plugin saves into a note around the moment you close its tab is no longer written over. It is merged with the note, or kept as a conflict copy, and Oxidian says so. The saves Obsidian itself made from that tab are still taken for yours. This goes for notes, spreadsheets, drawings, and the note that holds a PDF's marks. What someone else changed in those marks stays now too, also when you close the PDF while sync is busy.
- 84439d2: A mark you make in a PDF, a shape in a drawing or a cell in a spreadsheet right after opening it no longer vanishes. This happened when the server was slow to answer, or when your computer had just woken from sleep: sync needed up to three seconds to open the note for live editing, and what was saved in that time was taken out again, with nobody told. The same goes for what another program saves into a note in those seconds.
- 40c6113: When the device has no room left for what Oxidian keeps of a note, sync no longer stands still until you restart Obsidian, and no longer takes it for kept. Such a note says "Sync incomplete" with the reason, the other notes go on syncing, and Oxidian tries again by itself until there is room. Before, changes to that note could be undone or end up twice after a restart, without a word. If there is still no room for a note when you close Obsidian, what was written in it meanwhile and had already gone to the others can still end up twice in it at the next start. Nothing is lost.

## 0.1.7

### Patch Changes

- 2483687: What you write in a note without a connection now reaches the others, also when Obsidian was closed before the connection came back. Until now such a change to a note that wasn't open nearly always stayed on your device alone, and nothing said so. This goes for notes, spreadsheets and drawings. It is still in the note on that device, unless the note was deleted, is no longer shared with you, or has since been taken off that device, by you or to save space. This version doesn't send what already stayed behind. So on the device you changed a note on, with a connection, open that note once so you can type in it: then it goes up. In Reading view it isn't sent.

## 0.1.6

### Patch Changes

- 44f009c: In a spreadsheet that's been in use for a long time, what you type right after opening it now stays beside its record when somebody else inserts, deletes or sorts rows at that moment. It helps once the person who changes the rows has this version.

## 0.1.5

### Patch Changes

- df1fbff: Oxidian no longer disappears from a phone after an update. It happened when the phone had updated Oxidian by itself and another device's version arrived through sync: the phone's own files were set aside as conflict copies until the new ones were in, and if Obsidian was closed before then, Obsidian no longer found Oxidian and it never started again. Now a plugin's files stay in place until the whole new version replaces them, and closing Obsidian part-way through leaves a plugin that loads: the update is finished the next time Obsidian starts. The same goes for other plugins and for the list of plugins that are turned on.
  
  - Your version of a plugin that gave way to the vault's is kept in `.oxidian/unsaved/`, not beside the plugin, and isn't sent to your other devices. Each one is kept under its own name with the date in it, up to the last five of a file, also when you save one while the new ones are going in. Of Oxidian itself, only the last one is kept.
  - Sync never removes Oxidian's own files from a device, whatever happened to them on another one.
  - A plugin's update goes in as soon as its files have arrived, not after everything else has synced. If one of them can't be written, the plugin goes back to its old version whole, whatever the failed write left there, and it is tried again.
  - Over mobile data, a plugin's large and small files wait for Wi-Fi together. Since 0.7.0 the small ones could go ahead, which left half an update on the phone or in the vault. The hourly limit now counts them together too.
  - On a phone, only Oxidian's own update is sent to the vault. If Oxidian's files are put back by the phone app, or copied there by hand, the vault's version replaces them, so an older copy never spreads to your other devices. The first time a phone starts with this version there is no telling how it got there, so then the higher version number wins. That also lets phones without a computer in the vault update to this version.
  - A file that sync was replacing when Obsidian was closed, or that another program kept open on Windows, is no longer taken for a file you deleted. It is put back, and stays on your other devices.
  - What Obsidian saves into a picture, canvas or other file in the very moment sync replaces it is no longer lost. If it lands just as the new version goes in, it becomes the newest version, and the other one is in the file's version history. Another program's save can still be lost if it lands between sync's last look at the file and the new one taking its place.
  - Files sync is still writing (ending in `.oxidian-part` or `.oxidian-old`) are never uploaded, and ones that were left behind are cleared once their file is in its place.
  - "Check for updates" checks that each file was written whole before Oxidian reloads, puts the old version back if one wasn't, and says so if the reload fails.
  - When the vault's version of Oxidian doesn't work with your sync server, a device can still update itself to one that does. So can a device where sync can't start.
  - Leftover conflict copies of Oxidian's code in its own folder are moved to `.oxidian/unsaved/`.

## 0.1.4

### Patch Changes

- 9223022: A canvas or other text file you save again while your last save is still on its way to the server no longer loses the second save when someone else changes the file in the same moment. The two were merged as if you had taken your own change back.
- 721a888: What someone else just wrote in a note is no longer taken out again when it arrives in the same moment as a program's change to your file is merged. It disappeared for everyone, with nobody told.
- a7d9552: A note that isn't open in a tab, or a canvas being merged, that another program or plugin saves in the very moment sync writes someone else's change into it is no longer written over. What it saved is merged with the change, or kept as a conflict copy, and Oxidian says so. Once the note or canvas is on this device, Obsidian's own saves, and those of plugins that write through Obsidian, can't land in between any more. Another program's still can, and is then lost, in the few milliseconds Obsidian itself takes to read the file and write it. So can a note made here in the very moment a new one of the same name arrives, whoever makes it. And this is not about closing a tab: what is saved into a note right after you close its tab, before sync has written the note, can still be lost, by Obsidian as well as by a plugin or another program.
- 96fe32a: A picture, PDF, canvas or other file you save while another device's version of it is coming down is no longer written over. Changes to different cards of a canvas are put together. Otherwise both versions are kept, one of them as a conflict copy, and Oxidian says so on the device that saved. A file saved again and again during a download gets one conflict copy, and the download isn't started over. Renaming the file meanwhile no longer leaves two of it, unless sync was just about to look through the whole vault. Restoring an old version while the file is being saved puts the old version beside it. A save that lands in the few milliseconds in which the new file replaces the old one can still be lost, whichever program makes it, Obsidian included.
- 432a3d2: When two people changed the same canvas or other text file, a change you save while the other version is being fetched is part of the merge, or kept as a conflict copy when you both changed the same part. It used to be written over, with nobody told.

## 0.1.3

### Patch Changes

- d696201: Limits for mobile data on your phone, in Oxidian's Sync settings under "Mobile data" (the Oxidian app has the same settings and shares them). For at home and for when travelling abroad, choose the largest file that syncs over mobile data (from Never to Always), the most it may use in an hour, and how many new files at once wait for Wi-Fi, so a pile of new pictures doesn't use up your data. Notes always sync, and a file you open or restore always comes. Files that wait show as "waiting for Wi-Fi" and go by themselves once you're on Wi-Fi again, or once the hour has room. A new file that waits shows as a placeholder you can still open.
- Updated dependencies [d696201]
- Updated dependencies [d696201]
- Updated dependencies [d696201]
  - @oxidian/protocol@0.1.3
  - @oxidian/content@0.1.3
  - @oxidian/metadata@0.1.3
  - @oxidian/notes@0.1.3
  - @oxidian/paths@0.1.3

## 0.1.2

### Patch Changes

- aa55014: A vault the phone app downloads before Obsidian opens it is taken as already synced when Oxidian joins with that vault's join code: files changed, moved or deleted elsewhere meanwhile are updated, moved or deleted on the phone, rather than copied or uploaded again. To match the list the phone app writes, Oxidian keeps a fingerprint of the join code it joined with (never the code itself).
- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
  - @oxidian/protocol@0.1.2
  - @oxidian/content@0.1.2
  - @oxidian/metadata@0.1.2
  - @oxidian/notes@0.1.2
  - @oxidian/paths@0.1.2

## 0.1.1

### Patch Changes

- 8350d5e: Creating, deleting or moving a file shows on your other devices within a second or two, as note edits already do, in more of the cases where it used to take up to a minute: a device whose connection dropped reconnects as soon as the network returns or Obsidian comes back to the front, and reads the server's changes every 10 seconds until it has; a change from another device is applied between files during a long sync instead of after all of them; and a file kept "On demand" that is deleted or moved goes to the server at once rather than at the next rescan. Files now sync several at a time (four on a computer, two on a phone), and new files go up in batches of up to 200, including many files made at once in the vault (a paste, a sync tool), which takes far fewer requests. A file just downloaded is no longer asked about again on the next sync.
- 4ab7a26: Edits a device hadn't sent yet when a large note's segments were split, joined or rebuilt by another device or the server are moved onto the new segments instead of being lost without a word. Edits to neighbouring lines no longer make a conflict copy; only both devices changing the same line does. A spreadsheet's cells and a drawing's shapes are moved whole lines at a time, prose letter by letter. The server keeps each replaced segment readable for 30 days so a device can merge against it.
- 828a1e0: New files reach the people you share them with in about a second instead of 30 seconds: notes made with their text (a paste, a template, a PDF's companion note, a drawing, a new spreadsheet) and attachments such as a pasted picture. A note you make empty is still held while you type its name and first words, so there's time to add `Private: true`, even when Oxidian reads it only after you've started typing, and renaming it or moving it to another folder starts the wait again; closing its tab shares it at once (switching it to Reading view, or to another note in the same tab, doesn't), and you can set how long it's held in the sharing settings ("Hold my new notes from others while I type their name": 30 seconds, 5 seconds or off). A pasted picture still waits for the embed in its note, so a picture pasted into a private note is never shown.
  
  This needs the server update that comes with this release; until your server has it, new files are held for 30 seconds as before. Devices still on an older Oxidian keep the 30-second hold for the files they make.
- 907fb04: A file that isn't a note can have a live presence of its own: an awareness with no document, which the server passes on to everyone with the file open who may read it. PDFs use it, so people see each other's pointers in a PDF whether or not it has a companion note yet. The file keeps syncing as a file meanwhile. An older server ignores the request, and nothing else is held up by it.
- 9c9998d: An edit made while offline is no longer kept twice, once in the note and once in a conflict copy, when the vault's folder starts over right after Oxidian stops (closing Obsidian, unpairing, an update). Stopping now also ends the timers that send note edits, so nothing is sent or saved after Oxidian has stopped.
- e78ed52: Swapping two files' names (through a temporary name) no longer leaves a conflict copy on your other devices: they now swap the two files cleanly, each keeping its history and sharing.
- Updated dependencies [8350d5e]
- Updated dependencies [4ab7a26]
- Updated dependencies [828a1e0]
- Updated dependencies [907fb04]
  - @oxidian/protocol@0.1.1
  - @oxidian/content@0.1.1
  - @oxidian/notes@0.1.1
  - @oxidian/metadata@0.1.1
  - @oxidian/paths@0.1.1
