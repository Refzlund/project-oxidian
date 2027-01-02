# @oxidian/plugin

## 0.17.25

### Patch Changes

- Updated dependencies [f30e8e5]
  - @oxidian/protocol@0.7.13
  - @oxidian/sync-client@0.6.28
  - @oxidian/access@0.1.25
  - @oxidian/content@0.1.24
  - @oxidian/filters@0.1.24
  - @oxidian/metadata@0.1.24
  - @oxidian/notes@0.1.24
  - @oxidian/paths@0.1.25
  - @oxidian/drawing@0.2.21
  - @oxidian/calendar@0.1.24

## 0.17.24

### Patch Changes

- d9b22c5: A note is no longer deleted along with words that whoever deletes it never saw. When somebody wrote in a note, and it was deleted on another device or by an `oxidian` program in the seconds before that was told there, the note went for everybody, and what had just been written was only left in the trash and in the note's kept versions, with nobody told. Now the server compares: with words in the note that the deleting device doesn't have, the note stays, comes back there with them, and can be deleted again by whoever still means it. The same goes for a note that is deleted while it is still being opened. What was read on the screen goes with the first delete, and what only took words out doesn't keep a note. `oxidian flush` names, once, each file that is here again as somebody changed it before it was deleted, and where it is now: it said "done". The `delete` tool of an access takes `expect`, the version it read, as `write` does. Without it, and from a phone's widget or a device that isn't updated yet, a delete is refused once where somebody has just written in the note.
- Updated dependencies [d9b22c5]
  - @oxidian/sync-client@0.6.27

## 0.17.23

### Patch Changes

- Updated dependencies [b6c25cf]
- Updated dependencies [8e3c9fe]
- Updated dependencies [5a5251b]
  - @oxidian/protocol@0.7.12
  - @oxidian/sync-client@0.6.26
  - @oxidian/access@0.1.24
  - @oxidian/content@0.1.23
  - @oxidian/filters@0.1.23
  - @oxidian/metadata@0.1.23
  - @oxidian/notes@0.1.23
  - @oxidian/paths@0.1.24
  - @oxidian/drawing@0.2.20
  - @oxidian/calendar@0.1.23

## 0.17.22

### Patch Changes

- 8149de6: Where others write all the time, the `oxidian` program answers `flush` again, and Oxidian goes through a large vault as quickly as in a quiet one. While it went through its files it read what was new in the vault before every single one of them, also before those it had nothing to send of; with a server that takes its time that made minutes of seconds, and everything else waited behind it. Now it reads what is new before each file that it sends something of, and goes over the others at once, also over those that something still writes to and that have to wait for that. New files that go up together have one such read for every twenty of them, and one before they are there for others. If what is new can't be read, no new, moved or deleted file is sent until it can, nor a changed one that isn't a note, and each of them says why. They go as soon as it's read. What you write in notes that the vault has still goes, as it's joined with what others wrote there.
  
  `flush` no longer waits until there is nothing at all left to do, which never came. It waits for its own look at the files, and then for as long as `--wait` says, or a few seconds. If something is still on its way then, because files here are written to all the time, it says that it isn't done, and names the files that it knows of. It says that it's done only when its own look went over every file, nothing else is waiting here, and the server has answered for each of them.
- Updated dependencies [8149de6]
  - @oxidian/sync-client@0.6.25

## 0.17.21

### Patch Changes

- 57b52a7: On a computer, a look through the whole vault now asks the disk about half as often in most folders, and takes less computing. That tells most in vaults with thousands of files, in hidden folders too. Phones look as before.

## 0.17.20

### Patch Changes

- Updated dependencies [dc0be14]
  - @oxidian/sync-client@0.6.24

## 0.17.19

### Patch Changes

- Updated dependencies [8a1f5eb]
  - @oxidian/paths@0.1.23
  - @oxidian/access@0.1.23
  - @oxidian/sync-client@0.6.23

## 0.17.18

### Patch Changes

- 5b2c352: When a folder is kept on a device again and the server fails while its files come down, Oxidian says so until they are here: "Sync incomplete: 20 files haven't come down yet" in Obsidian, "Not here yet: 20 files" in the answer of `oxidian status`. Until now both said that everything was in sync, though files were missing. As before, they are tried again by themselves, every minute.
- 4a3ce62: When you have missing files brought back and the server fails over some of them, a plugin, Oxidian too, is put in place only once its main.js and manifest.json are both here. Until now the rest of it went in at once, and without them the plugin couldn't start. If only its styles.css is missing, the plugin runs without it until it comes. As long as Oxidian's own files can't come from your vault, an update of Oxidian goes in all the same, and no Reload goes ahead without them.
- Updated dependencies [5b2c352]
- Updated dependencies [4a3ce62]
  - @oxidian/sync-client@0.6.22

## 0.17.17

### Patch Changes

- d1c7ec3: After Oxidian was updated or reloaded, pressing Snooze on a reminder that was shown before could make later reminders ring twice. Now only the snoozed one rings again.
- d1c7ec3: A new version of Oxidian that sync brings to a computer now starts by itself, once nobody has used Obsidian there for an hour, nothing is open or half written, and everything has synced. Until then the notice with its Reload stays, and works as before. Each version is tried by itself only once on a device. On phones and tablets, and with "Update Oxidian automatically" off, only that notice comes. As with any reload, what you could undo before it can't be undone after it.
  
  A version that needs a newer Obsidian than the one you have is no longer offered with a Reload, after which Oxidian would have done nothing any more. The notice says which Obsidian it needs.
  
  If the server doesn't take a change of yours while sync is stopping, the notice that says where your version is kept now stays until you close it.

## 0.17.16

### Patch Changes

- Updated dependencies [4242376]
  - @oxidian/sync-client@0.6.21

## 0.17.15

### Patch Changes

- 622de15: When sync lets a drawing go and takes it up again before it was saved, a shape you had just drawn no longer comes back for everybody after somebody else deleted it in between, or you did.
- d16fd28: While sync has let a drawing go for a moment, its file can change too. What somebody else then writes over your words still stays, and you are no longer told that two people changed the shape at once when they didn't. If another program wrote its own words into the file meanwhile, yours stay, and the message lets you copy the others.
- 9380b2a: A line in a drawing that Oxidian can't read stays in the note as it is, also when its data is nested far too deep: whatever else was drawn beside such a line couldn't be saved. If it is the line with the drawing's own settings, those that can be read still count. The same goes for handwriting from the phone. What a drawing shows is read alike in the plugin and on the server.
  
  A copy nested that deep isn't pasted into a drawing as shapes any more.
- b8b734c: Settings → Sync now lists the folders and files that this device doesn't keep or has on demand, with how much is in each. You can change each one there, or keep it here again. You can also type where a folder is in your vault to choose it. That way you can choose a hidden folder too, whose name begins with a dot and which Obsidian doesn't show. Nothing changes on your other devices.
- b41bbfd: A new picture waits until it's clear which note it belongs to. Until then you find it in Settings → Oxidian → Sync → "Held back from others", where you can also share it yourself.
- e71a1b0: A file that stays on your device for a while after you chose "Don't keep on this device", because a note or another program has it open, is no longer deleted for everybody when you then delete it yourself. Only your device lets go of it. It also goes by itself once the other program has closed it. Oxidian tries that every few minutes at first, later once an hour, and right away when you open Obsidian. You are told how many files can't be removed yet, and some of their names.
  
  A file that you move to another folder in Obsidian still moves for everybody. One that you deleted before you chose is still deleted for everybody. So is one that you delete after you chose to keep the folder on your device again. And so is a note that was open when you chose, if you rename its folder without a connection, close the note and then delete it. A file that an earlier version of Oxidian left on your device may not count as one that was to leave: for that one, choose to keep the folder on your device, and then not to, once more.
  
  A choice for a large folder is now carried out to the end when Obsidian closes on the way. Before, a folder that you wanted on your device again could stay empty.
- d4f90e2: When you search for the same words again, *Redact every match* moves a mark it made in an earlier version onto its words, where that uncovers nothing beside them. The mark keeps its colour and label. If the words have another mark already, the earlier one is taken away. Everywhere else the earlier mark stays, and the words get a mark of their own next to it. Marks you drew, moved or resized stay where they are.
- 30c8441: Drawings and PDFs: when others leave and come back while you are making or moving something, your pointer starts again from where it is by then.
- 67c50bb: Drawings and PDFs: your pointer goes to the others together with what you are making or moving, also with tools that show them no preview of it.
- f6d1e1a: A shape, a cell or a mark on a PDF no longer disappears for everybody when it's changed in two places at the same moment: where the drawing, spreadsheet or PDF is open, and by another program that saves the file, an earlier version that is restored, an agent, or handwriting on a phone. The same goes for a drawing or spreadsheet that you edit where another note shows it, or in its own note opened as Markdown. One of the two changes is shown, the same one for all of you. The other isn't, even if it was about something else of that shape, and you may not be told.
  
  A drawing in a note with Windows line endings no longer reads as empty when two people change it at the same moment, one of them before sync has opened the note.
  
  Update Oxidian on all devices, and the server: with an older version on one side, a shape can still disappear that way. So it can when somebody types in the lines of the drawing or spreadsheet itself, in the note opened as Markdown.
- 0dbc59f: "Don't keep on this device" now only removes a file as it was when Oxidian last looked at it, a moment before. What another program saves in it just then, or before you open Obsidian again after it closed on the way, goes to the vault first. Only then does the file leave your device.
  
  If an earlier version of Oxidian was removing files as Obsidian closed, they are now compared with the vault before they go. One that may hold something that isn't in the vault now is kept in `.oxidian/unsaved/` on your device, and you are told. A file that another program has open no longer keeps sync from starting.
  
  Files of a large folder leave your device sooner on a slow disk.
- 05532fc: While a note's properties can't be read, your sharing rules go by its folder, its name, and the tags and links in its text. If one of your rules needs the properties, others may not get the note until its properties can be read, and you're told of it. Somebody who has the note keeps it while you type in its properties, until you save your rules or move the note. If the properties are too large to read (such as over 64 KB), that goes for rules on tags and links too. With a link or a tag of more than 4,096 characters, such rules take the note from others at once.
- ca9e277: A line in a spreadsheet whose data is nested far too deep stays in the note as it is, like any other line that Oxidian can't read. One such line kept everything else in the spreadsheet from being saved, and what was typed from reaching the others. A spreadsheet of a newer version is still only read, also if it's the line that says so. What a spreadsheet shows is read alike in the plugin and on the server.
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
  - @oxidian/content@0.1.22
  - @oxidian/filters@0.1.22
  - @oxidian/paths@0.1.22

## 0.17.14

### Patch Changes

- 305ab77: Files that something wrote again just as they were (a folder copied over itself, a backup put back, a tool that writes all its files anew) are read and compared with the server once. Until now that was done again every time sync looked through the vault, for good: with many such files the `oxidian` program was busy for minutes at a time, and every `oxidian flush` waited for it. Notes were never affected.
- Updated dependencies [305ab77]
  - @oxidian/sync-client@0.6.19

## 0.17.13

### Patch Changes

- ed6088f: A file that a device moves out of a Private folder before it has caught up with your other devices waits under "Held back from others" until you share it.
- Updated dependencies [ed6088f]
  - @oxidian/protocol@0.7.10
  - @oxidian/sync-client@0.6.18
  - @oxidian/access@0.1.21
  - @oxidian/content@0.1.21
  - @oxidian/filters@0.1.21
  - @oxidian/metadata@0.1.21
  - @oxidian/notes@0.1.21
  - @oxidian/paths@0.1.21
  - @oxidian/drawing@0.2.18
  - @oxidian/calendar@0.1.21

## 0.17.12

### Patch Changes

- c9533de: Programs that ask whether files are on the server (docs/sync-status.md):
  
  - A note that another program has locked no longer makes the other files in the question look as if the server were out of reach.
  - An answer that was left from before is taken away before a new question of the same name is answered.
  - In a vault on a Windows network drive each file is read anew for every question, as Windows tells of changes made on other computers only seconds later.
- 2c9e91b: Programs that ask Oxidian many small things at once (docs/sync-status.md) wait less for one another. Questions about up to ten small files each now share a request to the server, and so do questions about folders that ask the same: who sees them, or whether an AI gets them. Each had a request of its own before, some seconds apart when there were many. Of folders, only so many go together that each is looked at as closely as before. A question about files that also asks who sees them still has its own.
- Updated dependencies [c9533de]
- Updated dependencies [2c9e91b]
  - @oxidian/sync-client@0.6.17

## 0.17.11

### Patch Changes

- 269f46d: When sync lets a drawing go for a moment, before it was saved, and somebody else changes your words in a shape meanwhile, theirs stay. Yours were put back over them, and you were told that two people had changed the shape at once. A shape that somebody deletes in that moment can still come back.
- 7ee2846: A drawing that another program saves without anything new in it no longer takes back the order somebody else then gives its shapes.
- 4bef61b: Holding Enter a little long no longer answers for you in these places. Saving a repeating event waits until you choose which repetitions change, and a new event isn't saved before you have seen it. "Mention someone" no longer picks a person and sends your comment by itself. The same goes for the commands of a drawing, the calendar's Style panel, "Open maths examples", number formats and other questions in spreadsheets, names, web addresses and icons in drawings, new folders for AI access, and the lists where you pick a note, picture, PDF, function or unit. It also goes for the questions before a PDF's notes are deleted, handwriting is discarded or earlier comments are signed.
  
  When you type Japanese or Chinese, the Enter that confirms a word no longer sends a name or web address in a drawing, or a folder for AI access.
- d26e6e6: "Held back from others" now asks in a window of Obsidian's own before it shares something, and holding Enter a little long no longer answers it. If a file or a folder was renamed or isn't on the list any more when you answer, nothing is done with it, and a notice says so.
- 09518ec: Programs that ask Oxidian whether files are on the server (docs/sync-status.md) hear it much sooner when they ask about many files.
  
  - A question about one file no longer waits until a question about hundreds is through.
  - Files that haven't changed since they were last read for a question aren't read again. The server is still asked about them each time.
  - While files are still being read, the answer already tells what was found, and `checked` says how many files were looked at.
- 7ea3a64: When somebody else has a PDF open too, your first marks in it are saved at once and stay on their screen. They used to vanish there after two seconds, and came back once you stopped drawing. Two people who start marking the same PDF at once share one annotations note, with no conflict copy. This needs a sync server of the same release or later.
  
  If your marks still aren't with the others after ten seconds although you're connected, Oxidian tells you.
- 10d8b31: The others see your pointer, and what you draw or drag, a little sooner in drawings and PDFs: some 40 ms on a good connection. On an uneven one little changes.
- a55ece5: The sync settings now ask in a window of Obsidian's own, whose button says what it does. This is for shutting out a device, removing a person or a phone, cancelling or replacing a link, a join link for someone new, and removing YAOS. Holding Enter a little long no longer answers these questions. If sync stops or this device joins another vault before you answer, nothing is changed, and a notice says so. Only YAOS is still removed after a yes, as that has nothing to do with sync.
- 2dcf7f8: The menu of the whole vault no longer offers "Don't keep on this device", which only ever ended in an error. And the question before files leave a device no longer promises to remove a file that sync doesn't have yet: that one stays.
- Updated dependencies [09518ec]
- Updated dependencies [7ea3a64]
- Updated dependencies [22b478f]
  - @oxidian/sync-client@0.6.16
  - @oxidian/content@0.1.20
  - @oxidian/notes@0.1.20
  - @oxidian/protocol@0.7.9
  - @oxidian/drawing@0.2.17
  - @oxidian/access@0.1.20
  - @oxidian/filters@0.1.20
  - @oxidian/metadata@0.1.20
  - @oxidian/paths@0.1.20
  - @oxidian/calendar@0.1.20

## 0.17.10

### Patch Changes

- c75211e: When somebody else, or another program, changes the same drawing or spreadsheet block in a note while you're editing it, both changes are now kept.
  
  - Before, the two were joined as plain text. That could put a value into the wrong cell, move the wrong shape, or lose one of the two.
  - If you both changed the same shape or cell, the version that is in the note already stays, and the rest of yours is added. Oxidian tells you, and you can copy yours. It now does so for an embedded drawing or spreadsheet too.
  - If somebody renames a tab, a formula you're typing meanwhile follows, also if they give two tabs each other's name. If you both rename one tab, or give two tabs the same name, their names stay and Oxidian tells you. If you both add a tab of the same name, yours is called "New (2)".
  - If somebody deletes the tab you're typing in, it stays deleted. If you delete a tab that somebody else is typing in, it stays, with all that's on it. Oxidian tells you both times, and you can copy yours.
  - If somebody deletes a tab and gives its name to another, or clears a cell that you only make bold, that stays so. A formula always reads the tab that was meant.
  - If somebody takes off a filter, or takes out a chart, while you change it, it stays gone, and Oxidian tells you.
  - If rows, columns or cells were moved meanwhile, or it looks that way, the two aren't joined. The note keeps the other version. Oxidian tells you, and you can copy yours. Rows that all read the same, such as counts of 0, can be filled in by both of you. This also holds for an embedded spreadsheet, which then shows the other version and goes on from there.
  - Where a later try can't help either, Done tells you at once and lets you copy yours, instead of asking you to press it again.
  - If you go on drawing in an embedded drawing while it's being saved, what others changed in it just before stays too.
  - If you move a drawing or spreadsheet to a note of its own, or turn a spreadsheet into a table, what others changed in it just before comes along.
  - If moving a drawing or spreadsheet to a note of its own fails, or turning a spreadsheet into a table does, it stays in the note with what you changed in it.
- c75211e: With two drawing or spreadsheet blocks in a note that are alike, what you change in one no longer ends up in the other.
  
  - Before, that could happen while somebody else changed the other one, or wrote lines above them.
  - It could also happen with nobody else there: with two empty ones just alike, you filled one, and what you put into the other went into the first.
  - One inside a callout or a list still can't be edited there. Now Oxidian always says so, also where one just like it stands elsewhere in the note.
  - Blocks made from one another, such as a list you copy every week, are told apart as well.
  - Oxidian now goes by the heading or the line above a block too. So yours is still found if somebody moves the sections around it, or puts a copy above it.
  - If Oxidian still can't tell which one is yours, it changes none of them. It tells you, and you can copy yours.
- 9209cad: Drawings and PDFs with others at work in them: what you only open or hold no longer undoes what somebody else does to it.
  
  - A text, a label or a frame's name you open and leave as it was keeps what they wrote meanwhile, and stays deleted if they deleted it. So does a text that is only larger or smaller on your device because of its fonts. A frame you are naming as they delete it stays, with your name.
  - What they bring to the front or send to the back stays there, whatever you have in hand. (Undo of something you did before that still puts back the order it had then.)
  - A shape they colour while you drag it is where you drop it, in their colour. A text they rewrite meanwhile has the size of its new words. Undo takes back only your drag, also when they bent its arrow meanwhile.
  - Undo no longer brings back an arrow or a mind map's idea they deleted, if all that you did was move the shape the arrow is on, or change something else in the map.
  - In a PDF, the pages wait to move until you let go of what you drag, resize or erase, so it ends where you put it on its page.
  - A drag, resize or turn that ends where it began is no change: nothing to undo, and redo stays. A shape you drag no longer lines up with the end of the arrow that is on it.
- c75211e: When you have the same drawing or spreadsheet open in two panes, what somebody took out no longer comes back, and what they put back no longer disappears. Before, that could happen for everybody when one of the panes was slow to save, was just being closed, or couldn't read what another program had written.
- 6d1d321: Drawings: several people can change a drawing with Windows line endings at the same moment without losing a shape.
  
  - Such a note was saved by another program on Windows. Two people who made their first change to it at once could lose a shape, seldom, and more often if the note had no texts yet or had line endings of both kinds.
  - When a program saves an open drawing with Windows line endings, what somebody else changes at that moment stays.
  - Everybody in the drawing needs this version for that. When two people make the very first change to such a note at once, one of the two changes may still not be shown.
- df92d3d: A sharing rule saved earlier that is longer or more deeply nested than Oxidian now reads keeps its text. The rules in Oxidian's settings say which one it is, why, and that it counts as hiding all your files from those it's for until you change or delete it: no new ones reach them, and those they have go when they move or their properties change. Your own files stay on all your devices. A calendar view on the phone whose saved filter is over the limit says that the server refused it, instead of showing nothing.
- 5ad3176: When you take the Private mark off folders that Oxidian lists under a new name, its question now also mentions Private marks inside them.
- 71be905: A spreadsheet note whose lines end the Windows way keeps its line endings when you change the sheet. A note gets such endings from some programs on Windows; Oxidian's own notes don't have them. Until now the first change wrote the whole sheet with other line endings. When two people made their first change at the same moment, in different cells, what one of them had typed could disappear for everybody without a word.
  
  - A note with both kinds of line endings keeps both: only the lines that change are written.
  - When another program wrote all of a note's line endings anew while you had unsaved changes, what you both changed around the sheet or drawing, such as properties, is now merged as in any other note.
  - As long as somebody still has an earlier version of Oxidian, their first change in such a note writes the whole sheet anew as before, and can still cost what somebody else types at that very moment.
- 291c6fb: Drawings: when two people wrote in one shape at the same moment, you are told once of the words that aren't shown.
  
  - Until now you could be told twice, or once in each pane.
  - You are also told when you wrote them, closed the drawing and opened it again before the other's words arrived. That holds until Obsidian is restarted.
  - You are told as well when words of yours are written over somebody else's that weren't here yet, as just after opening a drawing.
  
  A shape that somebody brings to the front no longer goes back because of an edit of yours that changed nothing.
- cb47659: What you draw, type or select in a PDF is shown live to those who have its annotations note, and your pointer to everybody who has the PDF. While you have something in hand, your pointer goes with it, to those who have the note. Before the PDF has a note, that is whoever would get a new one of yours there. When the note doesn't sync, the others see only your pointer, and only while you have nothing in hand.
- 49bbef6: When one of Oxidian's own files goes missing on a device while Obsidian is open, sync puts it back in place as soon as it notices, usually within about a minute. Since 0.16.5 it could take up to a minute longer, and if Obsidian was closed in that time, Oxidian didn't start again. Files that went missing together are put back together, and a plugin's update no longer goes in without the one of its files that was saved here at that very moment.
- afe8cc6: If the server should ever turn down the same open note over and over, Oxidian now pauses between its tries, a little longer each time. Opening the note yourself, or getting your connection back, never waits for that.
- a3ac2b6: When a program adds a line to a log or another plain text file that this device keeps on demand and hasn't downloaded, that line no longer replaces the whole file for everybody. The line is moved to `.oxidian/unsaved` on this device, a notice says where, and the whole file is downloaded. On Windows this can wait until the program closes the file. When a program saves the whole file with a change in it, the change syncs as before. Canvases, SVG pictures and HTML pages also work as before; a JSON, XML or CSS file that is saved with something quite different in it is kept aside too.
- 9d3c3df: When many files are missing on a device and you are asked what should happen to them, Oxidian's own files among them come back by themselves, without waiting for your answer.
- 136090b: When you close a drawing or spreadsheet, more of what was just done in it is safe.
  
  - With the same one open in several panes, closing them all at once no longer loses what you did last, brings back what you took out, or leaves a "(conflict …)" copy.
  - If another program writes in it just before you close it, what it wrote is no longer written over.
- b76fef9: A PDF embedded in a note, a drawing or a spreadsheet shows the values in its text boxes and shape labels: a `{{property}}`, a `{{$variable}}`, a `{{=TODAY()}}` or an answer after `=`. So do the pictures *PDF to images* makes with annotations, and the previews of the PDF tools. Text boxes there grow with a longer value, and keep their lines, blank lines and spaces as the page shows them. A cropped picture shows its cropped part there, in its own proportions.
- f758b3c: Pictures on a PDF look in copies and prints as they do on the page: a cropped one shows its cropped part in the right proportions, and a photo is the right way up, also as a watermark. Tabs and special spaces in a watermark's text are ordinary spaces.
- 256f92f: A PDF that is renamed or moved twice in quick succession keeps its marks. Its annotations note could stay behind at the first new name, and the PDF then showed none.
- bcc3014: When you may no longer change a note, what you wrote in it is kept in `.oxidian/unsaved/` before the note goes back to everyone's version. So it is also there when Obsidian closes at that moment, or before sync has got to it, when the disk is full for a while, when you rename the note just then, or when another program saves it once more.
- b52fd96: When you change a file that you aren't allowed to change, or move or delete such a note, Oxidian now tells you once, and why: you may only read it, only an admin can change it, it would get too large, or you no longer have access to it. If your version was kept, it says where. Before, it said "Only an admin can change" of any such file, and again every minute for a note you had deleted.
- c75211e: A cell or a text you're still typing in an open spreadsheet or drawing is saved when Obsidian quits. Before, it was lost.
- 76b5d29: You're told when others don't get a note of yours because it can't be read as a whole, and what to do about it: when one of its properties is there twice, say, when its properties aren't quite at its top, or when a link in it is too long. "Held back from others" lists such notes, and the Sharing view says why.
  
  After the update Oxidian reads all notes once more, and with them which pictures and other files they show, so the server has a little more to do for a while. You're told once when that changes who gets files of yours, and how many. What somebody else changed, or shows in a note of theirs, stays with them.
- c75211e: When another program holds a note's file for a moment, so that Oxidian can't save your drawing or spreadsheet, quitting Obsidian right after no longer loses your changes.
  
  - They're saved as Obsidian quits, if the file is free again by then. This covers a block after you pressed Done, and a drawing or spreadsheet whose tab you just closed.
  - Quitting waits for a save that is still under way, also the last one of a tab you just closed.
  - If the file was replaced by another one meanwhile, or a program keeps writing it, Oxidian tells you that your changes aren't in the note, and you can copy them.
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
  - @oxidian/metadata@0.1.19
  - @oxidian/paths@0.1.19
  - @oxidian/calendar@0.1.19

## 0.17.9

### Patch Changes

- 19e19b2: When you save a copy with redaction marks, the dialog says what a mark drawn over an area does: it removes what lies under it there, and doesn't look for the same words elsewhere.
- c6f132a: When you save a redacted copy, you're asked when the words you marked also stand unmarked elsewhere, also among words recognised in a scan, or when a mark covers only a part of them. **Mark them too** marks them there and makes the copy with those marks; no copy is saved before you answer. It marks the words inside longer ones as well: “Ann” in “annual”. The dialog also names the pages with pictures or drawn letters, for you to read yourself.

## 0.17.8

### Patch Changes

- d62017a: Oxidian now always asks before "Don't keep on this device" removes files. While sync was still loading, or still going through your files for the first time on a new device, it could remove them without asking. When it may not know of all files there yet, the question says so. Holding down Enter no longer answers a question by itself either.
- f4aaa31: In a spreadsheet, a cell made bold in one place and typed over in another now keeps both in some cases: the new text, in bold. The same goes for italic, strikethrough and highlight, and for taking them off. Until now one of the two was always lost.
  
  - This is for a spreadsheet whose note was changed elsewhere, by another program or on another device, before what you did in it was saved.
  - Where rows or columns may have been moved, inserted or sorted meanwhile, or another cell of the same row or column was changed as well, Oxidian doesn't put the two together, so that nothing lands in the wrong cell. It keeps your version of the cell, as before.
  - Two changes that were both saved before they met still end up as one of the two: made on two devices while one was offline, or by two people at the very same moment. And a spreadsheet block edited in a note's text (not an embedded spreadsheet) still isn't saved when that block was changed elsewhere.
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
  - @oxidian/access@0.1.18
  - @oxidian/filters@0.1.18
  - @oxidian/metadata@0.1.18
  - @oxidian/paths@0.1.18
  - @oxidian/calendar@0.1.18

## 0.17.7

### Patch Changes

- b4f9a6a: A file that waits because it keeps clashing asks you, and stops asking when it's settled.
  
  - The notice has a button: "Keep both versions". Before, it only sent you to the settings. It comes once a day for one file.
  - On a computer the status bar says in words that a file waits for you, also after the notice is clicked away.
  - When the two versions become the same by themselves, the question goes. Before, it stood in the settings until you answered it or Obsidian started again.
- a56929e: A program that asks whether anybody else sees a folder, or whether a file is synced, gets its first answer within a few seconds again, also while other programs wait for files that are still on their way. Their questions are asked again and again, and used up what Oxidian allows itself, so a new one could wait for minutes. When the first answer isn't the last, the next one can still take a minute while many ask.
- af8ed34: What you and others type in an open note mostly stays there while another program keeps saving that note.
  
  - A program reads a note and saves it whole a moment later, so its text lacks what was typed in between. Oxidian puts that back. When it happened twice in a row, some seconds of everybody's typing could still go, without a word.
  - Now it stays in nearly all of these cases. It can still go when a program takes more than a second between reading and saving, adds its text exactly where you type, or adds the very same line each time, if that happens twice in a row while nobody types.
  - The price: when a program takes out what was typed a moment ago, you may see that come back a few times within some seconds. What the program wrote for it may then be there more than once. Then the program gets its way.
  - A line that such a program adds could come in twice when it saved again within a moment. That is rarer now.
- Updated dependencies [b4f9a6a]
- Updated dependencies [af8ed34]
  - @oxidian/sync-client@0.6.13

## 0.17.6

### Patch Changes

- 5eef967: Redaction marks from a search now follow the words much more closely. Where a PDF doesn't say where a line's letters are, a mark on words covers the whole line. Marks you made earlier stay where they are: to have them follow the words too, remove them and use *Redact every match* again. Look over the marks before you save a copy. *Print* says that it doesn't apply redaction marks.

## 0.17.5

### Patch Changes

- 8c18898: PDFs: ink that somebody deletes stays deleted, unless you have it in hand at that moment, or undo a change of your own to it. With others working in the same PDF, a stroke you had drawn could come back after you or they deleted it, now and then, for everybody. Undo takes back a stroke of yours again when somebody else drew something since.
- cbc2162: Drawings: a stroke you delete stays deleted in a drawing shown inside a note, where it could come back at the next save. Undo takes back a stroke of yours again when somebody else changed the drawing since.
- 40bce6a: In a vault that syncs, an embed (a picture, a PDF or a note) whose file isn't on this device says "Embed is private or missing" until the file is there. A click on it no longer makes a new, empty note.
- eb113d5: A printed PDF says what its text boxes and shape labels show. A `{{property}}`, a `{{$variable}}`, a `{{=TODAY()}}` and an answer after `=` came out as they were typed; now their values are printed, and *Save a copy with changes* writes them too. A range of cells is written as a line for each row, and a picture or map as its value. A text box of fixed width grows down to hold a value that is longer than what was typed. A shape's label grows around the middle of its shape. Tabs and special spaces are spaces there, not boxes. A value still being read or worked out is waited for, a few seconds at most, and you are told the page of one that is missing. When a saved copy holds values from other notes, you are told.
- f9a56cc: Redacted copies of a PDF are checked more thoroughly before they're written. You are told what was left out, which pages have letters that can't be checked for the words you marked, and when the copy's file name repeats them.
- 7261004: When a new picture or another new file waits because no note of yours shows it, Oxidian tells you so. It's listed under Settings → Oxidian → Sync → Held back from others, and marked in the Sharing view, with a button to share it.
- 603275e: The phone app rings the reminders that a calendar's rules give, too, such as "1 day before at 09:00" for every birthday. It rings those of the calendar it shows, and of the calendars that one brings in. Until now only Obsidian rang them, while it was open.
  
  "Only when my phone isn't reminding me" now covers these reminders as well. The phone says which calendars' rules it rings, and Obsidian keeps quiet for those alone. Where the phone can't be sure that it has all of a calendar's reminders, both ring, so that none is lost: with an older server or an older Obsidian plugin, when the calendar's filter goes by today's date, a link or another note, when the filter or a rule goes by a formula, or when the calendar's Limit leaves notes out. A note that isn't synced, or that changed after the phone last fetched, rings in Obsidian too.
- 1aafc92: In a spreadsheet, a regular expression whose groups are nested more than 100 deep is answered as one that can't be read, in `REGEXMATCH`, `REGEXEXTRACT`, `REGEXREPLACE` and in find and replace.
- db8910f: In a spreadsheet, `COUNTIF`, `SUMIF`, `SEARCH`, `VLOOKUP`, `MATCH` and the like answer at once when the text they look for has several `*`, such as `*the*and*of*`. In long cells that could take seconds each time the sheet was calculated. What fits is the same as before.
- Updated dependencies [603275e]
  - @oxidian/protocol@0.7.6
  - @oxidian/access@0.1.17
  - @oxidian/content@0.1.17
  - @oxidian/filters@0.1.17
  - @oxidian/metadata@0.1.17
  - @oxidian/notes@0.1.17
  - @oxidian/paths@0.1.17
  - @oxidian/sync-client@0.6.12
  - @oxidian/calendar@0.1.17
  - @oxidian/drawing@0.2.14

## 0.17.4

### Patch Changes

- 3fbbaed: A program that asks whether anybody else sees a folder gets its answer in a moment, also while Oxidian is busy.
  
  - Until now anything that waited anywhere in the vault made that "unknown" for every folder: files on their way, or deletes that wait for your yes. After many new files that took minutes.
  - Now it goes by the folder that is asked about, and by those above it. While a file in one of them is being moved or deleted, here or on another of your devices, it's still "unknown". So it is for a moment when anything in the vault is renamed just as the question is answered.
- Updated dependencies [3fbbaed]
  - @oxidian/sync-client@0.6.11

## 0.17.3

### Patch Changes

- fda06f2: Until you choose a cursor colour, you have one of your own now. Others see you in it in notes, spreadsheets, drawings, PDFs and comments, on all your devices. Everybody who hadn't chosen used to have the same violet.
  
  Your own comments change their colour with it, also if you don't sync. A colour that you chose stays, unless it's exactly that violet. To keep that one, update Oxidian on all your devices first, then choose it once more in Settings → Oxidian → Sync: an older version drops the choice when it saves its settings.
- 1900ff5: What you change in a drawing or spreadsheet block in a note is now saved when you close the note without pressing Done.
  
  - Before, everything since you pressed Edit could be lost without a word. It happened when anything else in the note had changed in the last two seconds or so, by you or by somebody else.
  - It's also saved when Obsidian quits, and when the note was renamed or moved while you were editing. A text or a cell you were still typing is saved with it.
  - If the note was deleted meanwhile, or its file can't be written, Oxidian tells you that your changes aren't in it, and you can copy them.
  - When Obsidian quits, your last changes in an embedded drawing or spreadsheet, and in a PDF, are saved too.
  
  Two things aren't covered yet. If somebody else changes the same block while you're editing it, changes can still be lost. And if your phone ends Obsidian in the background, what you did since Edit is lost, so press Done before you switch to another app.
- 39b9a80: A drawing or spreadsheet closed while another program holds its file, such as a virus scanner or a backup, could lose your last changes without a word. Oxidian now tries once more two seconds later, beside what others changed since. If that fails too, it tells you, usually with the note's text to copy.
  
  A drawing is now saved as you close it, and not two seconds later. Without sync, your last changes were lost when Obsidian quit in that moment.
- 0afd9e9: When you close Obsidian, your cursor goes from the others' screens at once. It used to stay there for up to 30 seconds.
- b51ce75: A file you make right after typing in a note and closing it now reaches the others in a second or two. Before, it could take up to half a minute.
- 85a8843: In a PDF, the others see your pointer over the words of a page too. It used to vanish there. While nobody else is in a PDF or a drawing, your pointer isn't sent at all.
- e276465: While you're the only one in your vault, the Sharing view says Private of a file or folder that you made Private. Until now it said Shared until somebody else had joined.
- e3a638e: On a phone, swiping sideways over the hours of a calendar's week or day only turns the page. Until now the same swipe could slide Obsidian's sidebar out, too. To pull the sidebar out there, swipe over the days' names at the top. Pulling down for Obsidian's command palette no longer starts over the hours either, but still does over the days' names.
- Updated dependencies [0afd9e9]
- Updated dependencies [b51ce75]
  - @oxidian/sync-client@0.6.10

## 0.17.2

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
- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
  - @oxidian/sync-client@0.6.9
  - @oxidian/content@0.1.16
  - @oxidian/protocol@0.7.5
  - @oxidian/notes@0.1.16
  - @oxidian/access@0.1.16
  - @oxidian/filters@0.1.16
  - @oxidian/metadata@0.1.16
  - @oxidian/paths@0.1.16
  - @oxidian/calendar@0.1.16
  - @oxidian/drawing@0.2.13

## 0.17.1

### Patch Changes

- 473720c: A vault folder that was set up anew where an earlier one was deleted is no longer taken for the earlier one, also when its join link was used or has expired, when Obsidian was closed in the middle of joining, or when it stayed open while the folder was replaced. Until now, files that were missing in it could be deleted for everyone in the vault, and when the new vault was another person's, private notes of one could reach the other.
  
  A vault folder that lost Oxidian's own file with its id may have lost notes the same way. Those come down again now. Until now they could be deleted for everyone. When Oxidian finds that the id is gone while Obsidian is open, it sends nothing until it has given the folder a new one and started over in it. It waits with that for as long as files in the folder still come or go, so a folder that is just being deleted isn't deleted for others too.
  
  When sync starts over in a folder and Obsidian is closed in the middle of that, the next start goes on with it. Until now, what hadn't been brought down yet could be deleted for everyone, and changes to a note that hadn't been sent could be lost.
- 22d43c0: When a vault is installed again into a folder where an earlier one was deleted, that device now joins it as a new device and keeps what you chose to keep on it. Until now, Oxidian went on with what it still knew of the deleted folder, and your new choices were lost.
  
  Oxidian only starts to sync in a folder that it knows is this device's own. When it can't tell, nothing is sent and nothing comes down. A notice says why, and so does Settings → Oxidian → Sync:
  
  - The folder has a join link for somebody else, or one that no longer works. If the folder is the one you have been syncing, press "Go on as" with your name. To join as the other person, use the link in a new, empty folder, or install the vault again from the Oxidian phone app.
  - The phone app is still installing a vault there. Once that is done, sync starts by itself if the vault is yours. If it is somebody else's, Oxidian may ask you first. If the install stops, the "Go on as" button appears after an hour.
  - Your server can't be reached to ask about the join link. Oxidian asks again by itself. If that server is gone for good, press Unpair at the end of the page.
  
  When joining is cut short after your join link was used, the next start now finishes it. Until now the link was lost, and you needed a new one.
  
  When this device isn't in a vault any more, and its folder was last synced as somebody else than the join link in it is for, Oxidian asks before it joins. Until now, it joined by itself, and everything in the folder went to that person's devices too.
  
  When a join link no longer works, you can leave Obsidian open while you install the vault again: it joins when you come back to it.
- 1ea1431: "Update now" in Settings → Oxidian → Updates no longer waits for sync to be done with everything. It works in the middle of a vault's first sync, also when the same update is already waiting there to be installed by itself. It works while your server gives no answer, and when another version that was on its way from your vault doesn't arrive. The older version in your vault isn't put back over it, even if this device hadn't heard of that one yet. While it works, the page says what it's doing, what you can do if it doesn't go on, and if the update couldn't be installed, why.
  
  When an older Oxidian on a phone updated itself in the middle of the vault's first sync, the new version now stays too. Until now, the older one from your vault was put back over it.
  
  An automatic update that waits for the first sync to end is no longer downloaded again each time Obsidian is opened.
  
  The page also says how an update gets to your device and what it waits for, also after a restart, and whether sync runs on this device at all. Where it doesn't, because the device was removed from the vault, say, the update isn't announced as coming through sync any more: with automatic updates on, the device then installs it by itself.
  
  Settings → Oxidian → Sync now says when a device was removed from the vault, when the server doesn't let it in, or when sync couldn't start, and what you can do. Until now it said that it was retrying, or starting.
- Updated dependencies [473720c]
- Updated dependencies [7f5298e]
- Updated dependencies [1ea1431]
  - @oxidian/sync-client@0.6.8

## 0.17.0

### Minor Changes

- fd33e1b: Pen styles, better at every zoom. The pencil has a fine grain and a soft edge, and the rough look is two loose lines that keep close to your writing: both look the same drawn at 100% or far zoomed in. The pen's style menu draws its samples with the real ink, so you see what you get. New there: **Opacity follows pressure**, for ink that is faint where the pen hardly touches; saved brushes keep it, and saved PDF copies show it. In PDFs with the tools collapsed, the tool in use has an arrow for its group, to go from pen to eraser and back without opening every tool. Sharp turns now have round tips with thick pens and highlighters, too.

## 0.16.9

### Patch Changes

- 59a2b6b: On phones and tablets, menus and toolbars open by a tap alone, never by the pointer passing over them. After a tap with a pen or a finger, Android reports a mouse of its own, which could open and close a menu over and over, and opened a tool's menu along with the tools of a drawing or a PDF.

## 0.16.8

### Patch Changes

- 461d562: Writing by hand is more exact, most of all in small letters and quick writing: the ink runs through every point the pen reported, bends are never taken for corners, and thick pens and highlighters start right where you put them down. Resting the pen at the end of a letter no longer turns it into a circle or a straight line: only strokes larger than handwriting become shapes when held.

## 0.16.7

### Patch Changes

- 48f6d6b: Programs on this computer that often ask Oxidian whether files are synced no longer wait longer and longer for it: at most some three seconds for each question to the server, and ten for a look at the whole vault. Who asks without a rest still waits longer.
  
  An answer says `looked: true` once all is said but for what else on this computer waits, so nobody needs to wait for that. And the last answer says for each file whether others see it at that moment. See `docs/sync-status.md`.
- 48f6d6b: A file that you marked Private by itself is marked so again when you restore it from the deleted files, and when it comes back under its name with the same text or much the same, for as long as the old one is still among the deleted files.
- 48f6d6b: Oxidian tells you when new files that an AI with your Private files made begin to wait for you: which access made them, how many there are, and where to share them. It says so once, and for the same access not again within a day, unless you had shared all of them in between. Nobody else is told.
- 48f6d6b: When you or somebody else types in a note while another program changes that note's file, both stay in it: the words that were typed, and what the program wrote. Words, lines and now and then a whole note used to go. The same is true of tables, and of notes that are open in a tab. Only where both change the same word, what the program wrote lies beside the note as a copy. Two cases are left. In a sheet or table that is open in its own tab, a few cells can still go when a program saves its file in the same moment. And a program that takes some seconds between reading the note and saving it, while you type without a pause, can still cost a few words.
  
  Something that was written a moment ago may come back once when another program takes it out. Taken out again, it's gone.
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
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

## 0.16.6

### Patch Changes

- d80d1d8: Programs that ask Oxidian whether files are synced hear sooner whether somebody else sees them: that somebody does is said for each file as soon as it is on the server, also while others in the same question still wait. That nobody does is still said only when nothing on this computer waits, and until then the question stays open. And a question whose files are all settled goes by a look at the vault that was only just made for another one. See `docs/sync-status.md`.
- d80d1d8: A copy that another program makes of a file you marked Private, with the same content or most of its text, now waits until you share it, and so does the version before that it leaves behind. What you copy in Obsidian goes out as before.
- d80d1d8: When another program saves a file by taking it away and writing a new one, an edit that somebody else made of it no longer lands in between, where the program wrote over it. It waits until the new file is there, and both are kept. If no new file comes within ten seconds, the old one is back with that edit.
- d80d1d8: Oxidian asks you about files that look like backups of notes you marked Private.
- d80d1d8: If your access to a note ends just as you save it, what you wrote is kept on your device, in `.oxidian/unsaved/`, and Oxidian tells you where. Until now it could be lost when the save hadn't reached the server yet. Tables and other files were kept already.
- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
  - @oxidian/sync-client@0.6.6

## 0.16.5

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
- Updated dependencies [b9315a7]
- Updated dependencies [b9315a7]
  - @oxidian/sync-client@0.6.5
  - @oxidian/protocol@0.7.3
  - @oxidian/access@0.1.14
  - @oxidian/content@0.1.14
  - @oxidian/filters@0.1.14
  - @oxidian/metadata@0.1.14
  - @oxidian/notes@0.1.14
  - @oxidian/paths@0.1.14
  - @oxidian/calendar@0.1.14
  - @oxidian/drawing@0.2.11

## 0.16.4

### Patch Changes

- c9ccd40: Backups of Private notes now wait to be shared.
- Updated dependencies [c9ccd40]
  - @oxidian/sync-client@0.6.4

## 0.16.3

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
  - @oxidian/access@0.1.13
  - @oxidian/content@0.1.13
  - @oxidian/filters@0.1.13
  - @oxidian/metadata@0.1.13
  - @oxidian/notes@0.1.13
  - @oxidian/paths@0.1.13
  - @oxidian/calendar@0.1.13
  - @oxidian/drawing@0.2.10

## 0.16.2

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

## 0.16.1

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
  - @oxidian/content@0.1.12
  - @oxidian/filters@0.1.12
  - @oxidian/metadata@0.1.12
  - @oxidian/notes@0.1.12
  - @oxidian/paths@0.1.12
  - @oxidian/calendar@0.1.12
  - @oxidian/drawing@0.2.9

## 0.16.0

### Minor Changes

- 914ad68: Oxidian asks you once on each device about folders you marked Private that have nothing in them any more. If most of what was in one is in another folder now, it names that folder, and one press makes it Private. Only you are asked, and nothing changes unless you press.

### Patch Changes

- 914ad68: What another program writes into a file that is open in a tab goes to others the same way as when the file isn't open. This holds for notes, tables, drawings and the annotations of a PDF.
  
  - An ordinary edit, a formatter or `git checkout` reaches others at once, together with what you are typing.
  - When a program puts one of your Private notes over an open one of yours, the open one goes to your deleted files and the tab shows the Private one. What you type from then on goes into that one. If the open one is somebody else's, or was written in a moment before, it stays where it is, and yours gets a name beside it.
  - A note in two panes that you save by hand while you type has each word once.
- Updated dependencies [914ad68]
- Updated dependencies [914ad68]
  - @oxidian/sync-client@0.6.0
  - @oxidian/protocol@0.7.0
  - @oxidian/access@0.1.11
  - @oxidian/content@0.1.11
  - @oxidian/filters@0.1.11
  - @oxidian/metadata@0.1.11
  - @oxidian/notes@0.1.11
  - @oxidian/paths@0.1.11
  - @oxidian/calendar@0.1.11
  - @oxidian/drawing@0.2.8

## 0.15.0

### Minor Changes

- 068e652: Settings → Oxidian → Sync → Held back from others also lists your files that wait for you since they were moved, and your Private folders that have a new name. Each group has one button for all of it, and a message tells you when something new is there.

### Patch Changes

- Updated dependencies [068e652]
  - @oxidian/protocol@0.6.0
  - @oxidian/sync-client@0.5.0
  - @oxidian/access@0.1.10
  - @oxidian/content@0.1.10
  - @oxidian/filters@0.1.10
  - @oxidian/metadata@0.1.10
  - @oxidian/notes@0.1.10
  - @oxidian/paths@0.1.10
  - @oxidian/calendar@0.1.10
  - @oxidian/drawing@0.2.7

## 0.14.2

### Patch Changes

- 5a42783: Other programs on your computer that ask Oxidian whether files have reached your server, or whether anybody else sees them, get their answer sooner. On a busy computer it could take minutes, most of which Oxidian spent waiting.

## 0.14.1

### Patch Changes

- 32bd353: What the vault tells right before Obsidian closes is kept. Closed within a moment of renaming a folder, Obsidian could forget the renaming: at the next start all files in the folder were deleted for everyone and sent again as new ones, without their history.

## 0.14.0

### Minor Changes

- 384d2c5: A program on your computer that asks Oxidian whether files have reached your server can also ask whether one of your AI accesses gets a file, or a new file in a folder, and if not, why: no access has its folder, it's marked Private and the access doesn't get Private files, it's hidden from AI, it's only just made, or you don't see such a file yourself. It's only about your own accesses, and it doesn't say which. It needs a server that knows this question; until yours does, nothing is said about it. For programmers, docs/sync-status.md in Oxidian's repository says how.
- 384d2c5: **If you marked a note with passwords Private to keep it from an AI: that no longer keeps it from an access that gets your Private files.** Private is about other people and their AIs. What keeps a file from your own AI is a folder you leave out of its access, a hidden folder such as `.obsidian`, or a file name known for logins (`.env`, `*.pem`…).
  
  - A new AI access gets the files you marked Private too, in the folders you give it. The window says so where you choose the folders, and what it means: the computer the AI works on then holds them, and the company that runs the AI gets what a chat reads.
  - Other people still don't see them. But what the AI writes into a file others can already see, they see, also when it copies from a Private one.
  - An access you already have stays as it is: it gets none of them until you press "Give them too" on its page. The list says when one is waiting for that.
  - Once such an access was given a file others can't see, a new file it makes where they could see it waits until you share it. They're listed under Settings → Oxidian → Sync → Held back from others, by access. Look at them there, then share one, or all that are listed.
  - "Share now" says when others get a file: a note after about 30 seconds, any other file at once. If the server's answer got lost, it says what the server lists now, or that nobody can say yet.
  - It needs this version of your server. With an older one nothing changes, and the window says that Private files aren't given.
  - Update Oxidian on every device: an older one goes on saying that an access never gets files you marked Private.

### Patch Changes

- 384d2c5: While a folder or a file is being made Private, the app says that it isn't yet, and shows it as Private once the server has answered. If it doesn't work, it says so plainly.
- Updated dependencies [384d2c5]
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

## 0.13.6

### Patch Changes

- 167d1f9: Files that came down into a folder just as it was renamed, as can happen during a device's first sync, are no longer deleted on every device and made anew under the old name. They go along to the new name as the files they are, with their history. Files that haven't come down yet by then stay under the old name, unharmed. A file or folder renamed just before Obsidian is closed, while sync was still busy with something else, stays the one it was too. A large file whose folder is renamed while it is written is fetched again, whole.
- Updated dependencies [167d1f9]
- Updated dependencies [167d1f9]
  - @oxidian/sync-client@0.3.5

## 0.13.5

### Patch Changes

- 1262eff: On Windows, sync keeps its pace while Obsidian is minimised or covered by other windows. Obsidian got the processor then only when no other program wanted it, so on a busy PC a file could take minutes to reach the server. The other side of it: as long as sync is on, a hidden Obsidian, your other plugins included, no longer gives way to a game or any other program.

## 0.13.4

### Patch Changes

- 5b21494: When the notes and files of a vault were taken away from outside while Obsidian was closed, by another program or a cleaned disk, everything comes down again, also when something was changed on another device meanwhile. Before, they were deleted for everyone, in many vaults without a question. What was made anew there since, like today's note from its template, is kept beside what the vault has, and no longer replaces it. When only a folder was emptied, or all but a file or two of it, Oxidian asks before it deletes its files for everyone, from five missing files on, and says first that you can put them back.
  
  A part of the vault that can't be looked at (a drive that isn't connected, a link that leads nowhere, a folder closed to Obsidian) no longer keeps Oxidian from looking at the rest. Nothing in it is taken for deleted, the sync status names it, and everything else syncs. When the vault is a whole drive, the drive's own recycle bin isn't synced.
  
  If you delete every note of a vault on purpose while you're offline or Obsidian is closed, they come back once. Delete them again in Obsidian while you're connected. If you delete a whole folder of five files or more that way, Oxidian asks once more.
- 5b21494: Files other than notes, such as pictures and tables, that went missing right after they were sent are now counted with the other missing files, and Oxidian asks before it deletes many of them for everyone. If you answer after the files are back, that answer counts for no other file.
- Updated dependencies [5b21494]
- Updated dependencies [5b21494]
  - @oxidian/sync-client@0.3.4

## 0.13.3

### Patch Changes

- cc8730c: When an update of a plugin couldn't be put in place and its old files are put back, the file that went missing comes back first. Before, Obsidian closed at that moment could leave a plugin, Oxidian too, without its manifest.json, and no longer list it.
- cc8730c: Renaming a note while there is no connection (or a slow one) and then making a new one with its old name, as "New note" does with "Untitled", no longer mixes the two up. The renamed note was shown empty to everybody else, or with what was typed into the new one, for as long as the new one was open, and opening it on the same device then lost its text there too. The same goes for a folder that is renamed while another one gets its old name.
- Updated dependencies [cc8730c]
- Updated dependencies [cc8730c]
  - @oxidian/sync-client@0.3.3

## 0.13.2

### Patch Changes

- 6bd95f9: When many files are missing on your device, Oxidian asks before it deletes them for everyone. That question now stays until you answer it or the files are back: new files, a restart or excluding the folder don't end it, and it's shown once. What somebody else changed in a missing file comes back to you with the change. Your answer is for the files you were asked about: if many more go missing meanwhile, you're asked about those anew. Files you may only read stay in the vault whatever you answer, and you aren't asked about them again until Obsidian's next start.
- Updated dependencies [6bd95f9]
  - @oxidian/sync-client@0.3.2

## 0.13.1

### Patch Changes

- b96acf8: AI access and hidden folders:
  
  - The folders `.hg`, `.svn` and `.jj` can't be given to an access, as `.git` can't.
  - Hidden folders kept exactly as written are so for as long as the access lasts. Once it's ended or has run out, new notes there can be edited together again. The setting says that it's for everyone in the vault.
  - Move a folder with a hidden one you chose by its place, and what the access knows of it goes by the folders it has.
  - A file made in a hidden folder can't be opened from an access's page, as Obsidian doesn't show such folders. It says so now, rather than that the file isn't on this device.
  - New files go to the vault from a folder such as `.vscode/.x` also when you typed it in other capitals than it has.
  - A calendar folder that only looks like a lane's shows its events again a minute after the server couldn't be asked about it.
- Updated dependencies [b96acf8]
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

## 0.13.0

### Minor Changes

- c23ce24: Other programs on your computer, such as a backup or a build, can now ask Oxidian whether files have reached your server, and have it look for new ones at once, hidden folders included. Your server is asked each time and compares the files themselves, so "it's there" is its own word. They ask with a small file in the vault's `.oxidian` folder, which never syncs, and the answer is just as local: it says nothing about your server, your key or who else is in the vault. Before it writes something personal, a program can also ask whether anybody else would see it there: the answer is yes, no or not sure, and "no" is only said of a folder that is closed as a whole. Nothing is written there until a program asks. Needs this version of the server too; an older one says so. For programmers, docs/sync-status.md in Oxidian's repository says how. Not on phones.

### Patch Changes

- Updated dependencies [c23ce24]
  - @oxidian/protocol@0.4.0
  - @oxidian/sync-client@0.3.0
  - @oxidian/access@0.1.7
  - @oxidian/content@0.1.7
  - @oxidian/filters@0.1.7
  - @oxidian/metadata@0.1.7
  - @oxidian/notes@0.1.7
  - @oxidian/paths@0.1.7
  - @oxidian/calendar@0.1.7
  - @oxidian/drawing@0.2.4

## 0.12.1

### Patch Changes

- 56fe33c: In a folder that was a Git repository, a new file you make where you had deleted one that isn't shared with you any more syncs like any other. It was set aside in `.oxidian/unsaved` once.
- Updated dependencies [56fe33c]
- Updated dependencies [56fe33c]
  - @oxidian/sync-client@0.2.3

## 0.12.0

### Minor Changes

- ed7e330: AI access: you can let an access use hidden folders you choose, such as `.scratch`. Folders whose name starts with a dot stay closed until you add one in the access's settings, by its name (every folder of that name inside the access's folders) or by its place. Chats may then do there what they may do in the folder around it, with everything in it except login files known by their name (`.env`, `*.pem`…) and the settings of Obsidian and Git. Other programs run what is in some of these folders, such as `.claude` and `.vscode`, by themselves: add those only for chats you'd let run commands on your computer, and on those of people you share the folder with. One at the very top of the vault can't be given. You can have the files there kept exactly as they were written, and a lane can be put in one. It needs this version of your server and of the program the agent runs; older ones go on as they were.

### Patch Changes

- ed7e330: Calendar: events in a folder of your own whose name happens to look like a lane's, such as `Lanes/Bowling club`, show in Obsidian and remind you again. The calendar now asks your server which folders are lanes, and goes by their names only until it has answered.
- ed7e330: A folder renamed without a connection no longer comes back beside the renamed one. Its files could end up in both places for everyone: when somebody edited them elsewhere meanwhile, when the folder was large, or when it was most of what the device had. A note moved on its own without a connection, and edited elsewhere meanwhile, lost that edit. What you rename or move is now sent as just that once you're connected again, so each file is there once, with its history, its sharing and every edit.
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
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

## 0.11.1

### Patch Changes

- f4037a8: Files in a folder that is a Git repository on one of your devices, and deleted on another meanwhile, stay on the first one as they are when the folder is no repository any more. They go to your other devices again once you change them. Before, a note deleted that way couldn't be saved any more.
  
  Taken out of the repository's folder, such a file is a new one of yours and syncs at once. Before, one that somebody had moved elsewhere in the vault went to the trash. A file you changed there and that isn't shared with you any more is still set aside in `.oxidian/unsaved`, with a notice, wherever you move it.
- Updated dependencies [f4037a8]
  - @oxidian/sync-client@0.2.1

## 0.11.0

### Minor Changes

- 004fec4: "Agents" in the settings is now **AI access**. An access is a way into your vault that any number of chats can use, and it has no end unless you choose one. The agents you have are there as they were, with the ends they had, and **Change it** can set one to *Never*. Press **Whole vault** and the instruction is there to copy, or choose folders: a folder can now also be **Propose changes**, where chats read it and work in lanes, and you merge what you want. An access's page lists the chats that use it with what each one changed, and says so when it can't be known which of a few it was. It also shows how many requests were made today. Chats, that count and an access without an end need an updated server; with an older one everything else works as before.

### Patch Changes

- 004fec4: Sync leaves every Git repository in your vault to Git: now also a worktree or a submodule, whose `.git` is a file and not a folder, and one you clone or make while Obsidian is running, as soon as its `.git` is there.
  
  This update deletes nothing. A folder that was synced already stops syncing on the device that has the repository. Other devices, also those of people you share the folder with, keep the copies they have, and go on syncing them with each other. If somebody renames the folder there, or moves files out of it, those come to the device with the repository too, beside it. To remove the copies, first update every device that has the repository, then delete the folder on a device that doesn't have it. The repository itself stays, also on a device that was off meanwhile.
  
  If somebody stops sharing the folder with you, its files leave your device as they always did, also from a repository. The ones you changed there stay.
  
  When a synced folder becomes a repository, Oxidian no longer asks whether to delete its files everywhere.
- 004fec4: Calendar: an event that an AI access has taken into a lane shows and rings once, not twice. One it proposes there shows and rings after you merge it. The same in the phone app.
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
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

## 0.10.1

### Patch Changes

- a797bd6: A note you delete soon after it reached your device no longer comes back for everyone, unless someone wrote more in it that you hadn't seen. It did when sync was still busy with other things that came along with it, minutes with a large video or a whole folder. And a note or file someone else moved or renamed stays deleted too when you delete it right after that, or, with the note open as it was moved, even much later. Before, it came back on every device, and nobody was told.
- f47d666: An error while a spreadsheet, drawing or PDF took in somebody else's change could stop it on that device until Obsidian was restarted, and what the device saved next could replace the others' changes. Now it takes in what it missed as soon as it works again, and doesn't write over what it hasn't taken in. If it still can't be saved after five seconds, Oxidian says so. Copy what you've typed, drawn or changed since, then close it and open it again: what you haven't copied can be lost. Everybody who shares spreadsheets, drawings or PDFs should update: an older version can still write its old state over the others' changes.
- c4ea487: When somebody deleted a sheet of a spreadsheet while somebody else changed rows or columns, one device could stop taking in changes: it showed an old state, and what was typed there reached nobody. When the spreadsheet was opened again there, its old text could replace everybody's. With this version, a device goes on instead. Everybody who shares spreadsheets should update: a device with an older version can still stop, whatever the others have.
- 4099fb1: A formula whose result was too large to be a date, such as a date times 86400, could stop the spreadsheet on a device: nothing typed there after it was saved or reached anybody else, and nothing said so. Such a result now shows as a plain number. If working out a formula fails altogether, its cell shows `#ERROR!`, and that formula no longer stops the spreadsheet. Everybody who shares spreadsheets should update: an older version still stops at such a cell, and can later write its old state over what the others typed.

## 0.10.0

### Minor Changes

- 8fa5439: AI agents: under Settings → Sync → Agents, give an agent its own folders and copy the instruction that lets it in. See what it made since you last looked, where it's working now and which computers it uses; change it, give it a new key or end it. Look at the changes it proposes in a lane, then merge or discard them. A folder's menu can keep its files exactly as written (never merged or edited live), and free a folder an agent has taken. Shutting a device out offers to end the agents added on it. Needs a server that knows agents; an older one says so.
  
  Sync never writes a file through another name of a hidden folder (such as `OBSIDI~1` on Windows).
  
  Fixed: a second change the server refuses no longer replaces the copy kept of the first in `.oxidian/unsaved/`. A note you may only read, once words had been deleted from it, never came to a new device of yours; it does now.

### Patch Changes

- Updated dependencies [8fa5439]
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

## 0.9.6

### Patch Changes

- 57437c8: What you typed offline no longer appears in the note twice, for everyone, when your device's storage had been full for a while and had room again by the time you were back online, and Obsidian was closed within a minute of that.
- 475783a: A note you delete while it's open, just as someone else renames it, is on every device again under its new name. Lately it was missing on yours, and nobody was told.
- 9d0143c: A file that isn't a note, like a canvas, a base or a picture, stays on your device too when you change it just as someone else deletes it. Your version of such a file was always kept for everyone, but it could go missing on your own device for good, when another program had the file open at that moment.
- 40828e6: When you type in a spreadsheet without a connection and leave it open, what you typed now usually stays beside its record, even if somebody changes the rows up to ten times meanwhile. Until now that held for only three changes if the spreadsheet was open on another device as well: from the fourth on, a notice said that your text wasn't saved, or it stood beside another record and nobody was told. It helps once the person who changes the rows has this version.
- Updated dependencies [57437c8]
- Updated dependencies [475783a]
- Updated dependencies [9d0143c]
- Updated dependencies [40828e6]
  - @oxidian/sync-client@0.1.10

## 0.9.5

### Patch Changes

- bf46ff8: Anyone can update Oxidian on their own device with Settings → Updates → Update now, admin or not. Oxidian also says the version it really runs: after an update it could go on naming the old one until Obsidian restarted, and so offer the same update again. Other plugins updated through sync show their new version at once too.
- Updated dependencies [bf46ff8]
  - @oxidian/sync-client@0.1.9

## 0.9.4

### Patch Changes

- 983513c: On phones, the style buttons (a pen's colour, size and style, in PDFs, drawings and spreadsheets, and the formatting bar in notes) open their sheet once and leave it open. On some phones the sheet opened and closed over and over.

## 0.9.3

### Patch Changes

- b388f16: A file that is kept on demand is no longer deleted or emptied for everyone when Obsidian is closed or crashes while its space is being freed, or when the disk refuses part-way (the file is open in another program, or there is no room). At the next start the file is on demand again, or still whole, and it opens as usual. The same goes for a new file arriving on demand, for the properties of one changing on another device, and for one being deleted there. If you put something else in the file's place meanwhile, that is the new version; what you wrote into a note is kept as a conflict copy, and Oxidian says so. A file that an earlier Oxidian left like this is put right at the first start, or as soon as Oxidian can look at it, if that hasn't been sent as a deletion yet and Oxidian can tell it from one you emptied yourself. A file on demand that you deleted with Obsidian closed just before the update can come back at that start, once, if a download of it was cut short earlier.
- adcb36f: A note edited over a very long time, in thousands of sessions of Oxidian, no longer brings sync to a standstill. While such a note was closed, asking the server what was new in it could become too long a request to get through: once someone else changed it, nothing new arrived on the device any more, in any file, and what you wrote in that note stayed there.
- d325cf8: A note you move or rename and delete a moment later no longer comes back while your own device is still syncing the move; it did, on every device, with nobody told. It can still come back if the connection drops just as the server answers the move.
- 32e7738: When Obsidian ended in the very moment a picture, canvas or other file kept on demand had come down, and someone else changed that file before your next start, their change no longer gives way to your older content after an update from an older Oxidian.
- a6bc26d: A file that is kept on demand is no longer deleted for everyone when Obsidian is closed or crashes just as you open it, and a note opened that way no longer loses its properties or gets its text twice. The same goes for an old version being put back over a file on demand. And a note that sync was writing someone else's change into when Obsidian closed is finished at the next start; until now an empty conflict copy could go to everyone.
- a4d9da3: When the disk refuses part-way through writing someone else's change into a note (there is no room, or another program has the file open), what your file then lacks is no longer taken for your own edit and sent to everyone, nor kept as an empty conflict copy. The note is finished as soon as the disk lets it.
- edb89ee: A note or canvas you rename just as sync is about to look through the vault stays the same file for everyone, and someone else's change that is on its way to it at that moment is no longer lost.
- db4b744: Restoring an old version of a picture or other file that another program has open no longer deletes the file for everyone once that program lets go of it. The restore says that it failed, and the newest version stays.
- 2ee2549: What another program or plugin saves into a note around the moment you close its tab is no longer written over. It is merged with the note, or kept as a conflict copy, and Oxidian says so. The saves Obsidian itself made from that tab are still taken for yours. This goes for notes, spreadsheets, drawings, and the note that holds a PDF's marks. What someone else changed in those marks stays now too, also when you close the PDF while sync is busy.
- 84439d2: A mark you make in a PDF, a shape in a drawing or a cell in a spreadsheet right after opening it no longer vanishes. This happened when the server was slow to answer, or when your computer had just woken from sleep: sync needed up to three seconds to open the note for live editing, and what was saved in that time was taken out again, with nobody told. The same goes for what another program saves into a note in those seconds.
- 40c6113: When the device has no room left for what Oxidian keeps of a note, sync no longer stands still until you restart Obsidian, and no longer takes it for kept. Such a note says "Sync incomplete" with the reason, the other notes go on syncing, and Oxidian tries again by itself until there is room. Before, changes to that note could be undone or end up twice after a restart, without a word. If there is still no room for a note when you close Obsidian, what was written in it meanwhile and had already gone to the others can still end up twice in it at the next start. Nothing is lost.
- Updated dependencies [b388f16]
- Updated dependencies [adcb36f]
- Updated dependencies [d325cf8]
- Updated dependencies [32e7738]
- Updated dependencies [a6bc26d]
- Updated dependencies [fa4bb9a]
- Updated dependencies [a4d9da3]
- Updated dependencies [edb89ee]
- Updated dependencies [db4b744]
- Updated dependencies [2ee2549]
- Updated dependencies [84439d2]
- Updated dependencies [40c6113]
  - @oxidian/sync-client@0.1.8

## 0.9.2

### Patch Changes

- 997f9f4: Writing by hand: ink stays exactly where the pen put it, in drawings, on PDFs, in signatures and in the calendar. Before, a stroke was reshaped as you drew on, most of all zoomed in, so small letters turned into blots. In drawings and on PDFs, pens, highlighters and saved brushes are now as thick on screen as you picked at any zoom, so zooming in writes finer.

## 0.9.1

### Patch Changes

- 2483687: What you write in a note without a connection now reaches the others, also when Obsidian was closed before the connection came back. Until now such a change to a note that wasn't open nearly always stayed on your device alone, and nothing said so. This goes for notes, spreadsheets and drawings. It is still in the note on that device, unless the note was deleted, is no longer shared with you, or has since been taken off that device, by you or to save space. This version doesn't send what already stayed behind. So on the device you changed a note on, with a connection, open that note once so you can type in it: then it goes up. In Reading view it isn't sent.
- Updated dependencies [2483687]
  - @oxidian/sync-client@0.1.7

## 0.9.0

### Minor Changes

- 6a1cb91: Any picture can be your signature in a PDF: a photo of it on paper (a shadow, or the table around the paper, goes with the paper), a cut-out PNG, white ink on dark, a scan or a logo. After you pick one, a preview over white shows it with the paper removed or as it is, with a strength for faint ink. Pressing *Sign* with no signature now asks for one, drawn, from a picture on this device or in the vault, or typed, and then carries on to placing it. Click where it goes, or drag over the area. The arrow beside *Sign* picks between several signatures and turns the date off, and a snippet's right-click menu replaces it or makes it the one *Sign* uses. The date's format is in Settings → Project Oxidian → PDFs.
  
  Fixed: a picture signature showed as "Missing image" on the pages, was left out of *PDF to images*, and dark ink couldn't be seen on dark pages. A drawn signature of several strokes is moved and resized as one. Dragging along a signature line signs on the line, also with an unsteady hand, and stays on the page. A signature whose folder was moved is in *Save a copy* too, and a picture that can't be found is named when you save or print.
- 09a026f: Drawings and PDFs: holding Shift keeps what you drag on a straight line, across, up and down or at 45°, with a dashed line showing which. It works for shapes and texts, a line's ends and bends, comment pins, and cleared or redacted areas in PDFs. You can press or let go of Shift during the drag, and snapping carries on along the line. Shift-click still adds to the selection.
  
  Pointing at a group of tools in the toolbar now opens its menu; click the arrow to keep it open. Clicking another group's arrow while a menu is open switches to that menu instead of closing the toolbar.
  
  Tool shortcuts such as T keep working after you close a comment, undo everything, close Find in a PDF, press the tab or the title bar, or come back from another tab. Naming a frame now puts the cursor in the name. In PDFs, placing a comment puts the tool back to Select, as in drawings.
- 2fe9d62: PDFs: move a part of the page. Drag over anything on a page with *Move part of the page* (key 7) and it becomes a piece you can put anywhere, on another page too, its original covered in the paper's colour or, if you like, shown as well. Its text can still be selected, found and highlighted where it is now, and it is in the copies you save, print and embed.
  
  What you mark with *Redact* on a moved part is removed from where it came from too, with the rest of any letter the part cut through. A redacted copy always names the page to check when you marked something on a moved part.
- 7200025: Text you can select in PDFs that have none. Some PDFs (scans, and many printed from Windows) only look like text: their letters are shapes or a picture, so nothing in them can be selected. When you try to select text on such a page, or search such a PDF, Oxidian now says so and offers to recognise the words. It happens on your device, the page you're looking at first. After that you can select, copy, highlight, quote and search it like any other PDF, and it's still there the next time you open the file. The recognised text stays on that device: it's not put in your notes and not synced. It goes when you delete the PDF, and Settings → PDFs → Text recognition can clear all of it. *Redact every match* tells you which pages it couldn't search, which were read this way and may hold misread words, and which are mostly a picture with only a little text of their own.
- 5282232: In drawings and PDFs, pick any size. *Text size* offers smaller sizes (8, 10 and 12) and has a field for any other, such as 9.5; *Line width* and *Pen size* have one too, for lines as thin as 0.25. *Line style* has a new choice, *Ends and corners*: rounded, as before, or square, where a line stops exactly where you drew it to (an arrow's head stays rounded). New text in a PDF starts at 12 instead of 20, closer to the size forms are printed in.
  
  Text and shapes now keep their colours and opacity apart: fading a line no longer fades the next text you write, or a text selected with it. A text's opacity can be set wherever its colour can, also while some of its words are selected (it is then for the whole text), and it fades coloured words, links and emojis too. Fading several things at once keeps each one's own colour.
  
  In a saved copy of a PDF, faded lines and text let the page show through them as they do in Oxidian, dotted lines have round dots, and coloured words no longer show their `~={red}` marks. PDFs shown in notes draw dashed and dotted lines as such.
- 21b5284: `TODAY` and `NOW` take a date format: `{{=TODAY("DD-MM-YYYY")}}` writes 21-12-2026 in a note, a drawing, a PDF's text box or a spreadsheet, and `NOW("D MMMM YYYY, HH:mm")` works the same way. The formats are the ones daily notes use, with words in [brackets]. A spreadsheet's own `TEXT(TODAY(), "dd-mm-yyyy")` still works, and exporting to Excel keeps such a date up to date there.

### Patch Changes

- c0acf62: When two people annotate one PDF, what one of you deletes, undoes or moves now stays that way while the other draws. It could come back, or jump back to its old place, on both devices; so could an annotation you had both changed, after one of you deleted it. Strokes drawn at the moment a PDF's notes were divided over more files could disappear from the page; that is rarer now, but can still happen when both of you draw at that very moment. Everyone in the PDF needs this version: beside an older one it still happens, though less often. (In a PDF with only a few annotations, some of which Oxidian can't read, it can happen more often until everyone has it.) Until then, a change you've just made to an annotation can also jump back to how it was, without a message, mostly on a slow connection; if it does, make the change again.
  
  A PDF that is on screen when Obsidian starts now shows the others in it, and shows you to them. It used to need closing and opening again. The same goes for a PDF left open while you stop syncing on a device and join again.
  
  The app no longer stops for a moment each time a stroke of someone else's arrives in a PDF with many annotations, nor for seconds when such a PDF's notes are joined back into one file.
- db9261d: - **PDFs keep still under your marks while you zoom:** a line drawn on a form's ruled line stays on it at every zoom. The page used to sit up to a couple of pixels off your marks, by a different amount at each zoom, and to jump when it was drawn sharper.
  - **Highlights, cleared areas, search matches and redaction marks sit exactly where they belong:** zoomed in, they could be a few pixels off, and a cleared area could show a sliver of what it covers.
- Updated dependencies [2fe9d62]
- Updated dependencies [5282232]
  - @oxidian/drawing@0.2.0

## 0.8.3

### Patch Changes

- 43e75dd: When two people edit a spreadsheet at once and you insert, delete, move or sort rows or columns, undoing that and then an older change no longer loses a value the other person had typed, or puts it back where it stood before your change.
  
  If they've put a value in a row or column you inserted, undoing the insertion would take that value away, so Oxidian doesn't make that undo, and a notice names the value. The same goes for redoing a deletion, and for undoing or redoing "Remove duplicates". Before, the value could be lost without a word. A comment or formatting alone usually doesn't stop the undo, and goes with the row or column. If it does, try again a moment later.
  
  Known limits are listed under "Known limits when several people edit a spreadsheet".
- a8d3f23: In a spreadsheet several people work in, inserting, deleting or moving a column could do nothing after one of them had made a filter on that sheet, until somebody set a choice in it. That works now, also in spreadsheets already saved like that.
- 5a403dc: A spreadsheet formula that turned into `#REF!` because you deleted a row or column it reads now comes back when you undo that, even if somebody has made its cell bold since; before, it stayed `#REF!`.
  
  If they make the cell bold, or change it, at the same moment as you undo, the formula can still stay `#REF!` on both devices. Nobody is told, and after the next change by anybody the formula is gone for good, so type it again. That could already happen.
- a8d3f23: Known limits when several people edit a spreadsheet. Most of them could already happen. In these cases something can be lost or end up in the wrong place, and nobody is told, or not always:
  
  - You change a spreadsheet while you're offline, or within the first few seconds after opening it or getting your connection back, and somebody else inserts, deletes, moves or sorts rows or columns meanwhile. What you typed can end up beside other records, and nobody is told, above all if you close the spreadsheet before you're connected again. Leaving it open doesn't reliably help either, for example in one that's been in use for some time. That could already happen. Wait a few seconds after opening a spreadsheet or reconnecting before you type, and after working offline check that what you typed stands in the right rows.
  - You undo while you don't both have the spreadsheet open, after somebody has deleted the last record or column, typed over the last record one cell after another, sorted one column of a table by itself, or changed the rows of a very small table. Or two rows that are alike, except that a cell is empty in one of them, have changed places. Your old value can end up in the wrong row.
  - You empty a cell, somebody empties its row or deletes it at the end of the list, and you undo. Your old value stands alone on the empty row.
  - You undo a deletion or "Remove duplicates" while somebody else changes rows or columns. What you brought back can be gone, wholly or in part, and a formula somebody else has typed since can read another cell.
  - Two people change rows, or both undo deleting the same one, at the same moment. One row can stand twice; compare the two before you delete one.
  - You change or clear a cell, and you and somebody else both change rows at the same moment. Its old content can stand there again, such as a formula. If you had cleared the cell, nobody is told. The same can happen to a formula you typed after somebody had sorted, when you change or clear it just as they undo the sort.
  - Somebody changes a cell that your deletion had turned into `#REF!`, just as you undo the deletion. The formula can be gone for good.
  - You delete a column with formulas and undo that, and type over one of them while somebody else undoes a sort. Your value can end up beside another record, and a notice may say that it wasn't saved. This is new.
  - You undo a sort. Notes past an empty column stay where they are, beside other rows.
  - You undo a cut. A formula that reads the cells where you had pasted then reads empty cells.
  - You type a formula while somebody else sorts, uses "Remove duplicates" or undoes either. It can read other cells or turn into `#REF!`, and nobody is told. That could already happen. It can also turn into `#REF!` when somebody deletes a row it reads and undoes that just as you type it. In a spreadsheet so large that it syncs in parts, it can read other cells after any change of rows.
  - You type a formula after somebody has sorted or used "Remove duplicates", and they undo that. It can then read other rows, and nobody is told. That could already happen.
  - Two people change the same cell. Only one change is kept, or the cell, or one beside it, ends up empty. In embedded sheets, spreadsheet blocks and the file itself, it can also show a mix, such as 2540 from 25 and 40, or a value can end up in the wrong cell.
  - Somebody changes rows through an embed or the note's text while you type in the open spreadsheet. What you typed can be gone, and with it a cell nobody had touched. That could already happen. While somebody else is working in a spreadsheet, change rows and columns only in the opened sheet itself.
  - One person types while another changes or sorts rows, or changes columns. A value or formula nobody touched can disappear, where several rows hold the same value, such as 0 or "Yes", or the same formula filled down.
  - Three people act at the same moment, two of them changing rows or columns. A value typed by the third can end beside another record.
  - A program or an AI agent writes the file while the sheet is open, even if you're alone in it. What it wrote can be lost, or what you typed meanwhile, and with that a cell nobody had touched. What you typed can also end up beside another record, in place of that record's own value. That could already happen. Close the spreadsheet on every device before a program changes its file.
  
  An undo can also be refused after somebody else has changed rows, columns or something besides the cells, such as a column's width; a notice says so. Now and then that also happens to an undo that would have been right, for example of a row you inserted while somebody who didn't have it yet typed in the row below. Then the undos before it can't be made either. This is new; nothing in the spreadsheet is lost by it.
  
  What to do in each case, and the other limits, are on the page [Several people in one spreadsheet](https://github.com/Refzlund/project-oxidian/blob/HEAD/docs/spreadsheets.md) (`docs/spreadsheets.md` in Oxidian's repository).
- a8d3f23: A percentage or date typed in a spreadsheet no longer turns into a plain number (50% into 0.5) when one person removes the cell's number format and another changes its decimals at the same moment. A cell this has already happened to shows 50%, or the date, again, also in charts and in CSV and Excel exports.
- 44f009c: In a spreadsheet that's been in use for a long time, what you type right after opening it now stays beside its record when somebody else inserts, deletes or sorts rows at that moment. It helps once the person who changes the rows has this version.
- e59037e: Sort, insert or delete rows in a spreadsheet while a cell is still open, and what you're typing now stays with its record, or a notice quotes it. Before, it almost always ended up in another cell, without a word. The same goes for inserting or deleting a column. Delete the row, column or sheet you're typing in, and the typing ends with a notice that quotes your text.
  
  When a sheet is added, duplicated or deleted while you type, Ctrl+Enter now writes to the cell you're typing in; before, it wrote over A1. Undo and Redo on the toolbar, pressed while you type, now only cancel the typing, as Escape does; press again to undo or redo a change. Before, one press did both.
- a8d3f23: Text you're typing in a spreadsheet while somebody else moves rows now stays with its record more often; where Oxidian can't tell which one that is, the typing ends and a notice quotes it. It can still end up in another row or column, or be lost, without a word, if somebody's change and your text cross, such as offline or just after you've opened the spreadsheet.
  
  Known limits are listed under "Known limits when several people edit a spreadsheet".
- a8d3f23: After somebody else has changed something besides the cells of a spreadsheet, such as a column's width, a sheet's colour, a named range or merged cells, or has added, renamed or deleted a sheet, what you did before that can't be undone or redone. That was already so, but now a notice tells you; before, undo did nothing, without a word. What you do after their change can be undone as usual.
  
  Known limits are listed under "Known limits when several people edit a spreadsheet".
- cdaa4eb: When you undo or redo a change of your own to a spreadsheet cell that somebody else has also changed, the cell stays as it is, whether they typed over it or only commented on it, styled it, formatted it or made it bold. A notice now says so and names the cell; before, nothing was said. The rest of the undo or redo is made. The same goes when your sort, insertion or deletion had changed a formula and they've typed something else in that cell: theirs stays, and a notice names the cell. With many such cells, the notice names five and counts the rest.
  
  Known limits are listed under "Known limits when several people edit a spreadsheet".
- c5c60f7: After somebody else has sorted, moved, inserted or deleted rows or columns on a sheet, you can't undo what you did on that sheet before that, even in another row, nor anything you did before it. Oxidian says so and leaves the spreadsheet as it is. The same goes after "Remove duplicates", and for redo. New records typed below everything on the sheet, a total row included, usually don't count. What you do after their change can be undone as usual. Before, such an undo could put values beside the wrong rows, or do nothing without a word; sometimes it went well, and Oxidian now holds those back too.
  
  Some cases are still missed. For example, somebody deletes the last record in a list, or types over it one cell after another, while you don't both have the spreadsheet open. Your undo can then put your old value beside their new record, and nobody is told. That could already happen.
  
  Known limits are listed under "Known limits when several people edit a spreadsheet".
- a8d3f23: An undo or redo of a sort or "Remove duplicates" in a spreadsheet isn't made when something has been typed since in a column right beside the table, as those values could end up beside other rows; a notice names the column. Before, the undo was made and nobody was told.
- a8d3f23: A notice that text you typed in a spreadsheet wasn't saved now stays until you dismiss it, and its Copy button copies the whole text.
  
  You also get one when a spreadsheet becomes read only for you while you're typing, or when a newer version of Oxidian saves it on another device: the typing ends at once and the notice quotes your text. Before, pressing Enter lost it.
  
  If Oxidian itself fails to put a spreadsheet's changes into the note's text as you close it, a notice now says that your latest changes aren't in the note and, when it can, lets you copy the note's text with them in. If that happens as you switch to another spreadsheet, the one you were in stays open with your changes, and a notice says so. This isn't about a disk that refuses the save.
  
  Known limits are listed under "Known limits when several people edit a spreadsheet".
- Updated dependencies [44f009c]
  - @oxidian/sync-client@0.1.6

## 0.8.2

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
- Updated dependencies [df1fbff]
  - @oxidian/sync-client@0.1.5

## 0.8.1

### Patch Changes

- 9223022: A canvas or other text file you save again while your last save is still on its way to the server no longer loses the second save when someone else changes the file in the same moment. The two were merged as if you had taken your own change back.
- 721a888: What someone else just wrote in a note is no longer taken out again when it arrives in the same moment as a program's change to your file is merged. It disappeared for everyone, with nobody told.
- a7d9552: A note that isn't open in a tab, or a canvas being merged, that another program or plugin saves in the very moment sync writes someone else's change into it is no longer written over. What it saved is merged with the change, or kept as a conflict copy, and Oxidian says so. Once the note or canvas is on this device, Obsidian's own saves, and those of plugins that write through Obsidian, can't land in between any more. Another program's still can, and is then lost, in the few milliseconds Obsidian itself takes to read the file and write it. So can a note made here in the very moment a new one of the same name arrives, whoever makes it. And this is not about closing a tab: what is saved into a note right after you close its tab, before sync has written the note, can still be lost, by Obsidian as well as by a plugin or another program.
- 96fe32a: A picture, PDF, canvas or other file you save while another device's version of it is coming down is no longer written over. Changes to different cards of a canvas are put together. Otherwise both versions are kept, one of them as a conflict copy, and Oxidian says so on the device that saved. A file saved again and again during a download gets one conflict copy, and the download isn't started over. Renaming the file meanwhile no longer leaves two of it, unless sync was just about to look through the whole vault. Restoring an old version while the file is being saved puts the old version beside it. A save that lands in the few milliseconds in which the new file replaces the old one can still be lost, whichever program makes it, Obsidian included.
- 432a3d2: When two people changed the same canvas or other text file, a change you save while the other version is being fetched is part of the merge, or kept as a conflict copy when you both changed the same part. It used to be written over, with nobody told.
- Updated dependencies [9223022]
- Updated dependencies [721a888]
- Updated dependencies [a7d9552]
- Updated dependencies [96fe32a]
- Updated dependencies [432a3d2]
  - @oxidian/sync-client@0.1.4

## 0.8.0

### Minor Changes

- 165abf6: A base can have `cssclasses`, as a note can, so a CSS snippet can style one base: at the top of the `.base` file for every view, or inside one view for only that view. They apply in the base's own tab, in `![[x.base]]` embeds and in `base` code blocks, and Obsidian keeps them when you change the base in its toolbar. Turn it off under Settings → Project Oxidian → Other plugins.
- 2b632d7: PDFs on phones and tablets take a finger as a phone's PDF reader does. With the pointer tool, a finger's drag scrolls the pages, over text, highlights and links too, instead of drawing a selection box, and a quick one flings on and slows to a stop. A long-press on text selects the word, with a handle on each end to drag; moving the finger before letting go extends it, and the selection pop-up opens. A tap follows a link, opens a highlight's pop-up, or lets go of what's selected; a double-tap zooms in, and another zooms back out. With *Select text* or a highlighting tool, a finger's drag selects text, and two fingers pinch. Obsidian's pull-down command palette and side drawers no longer open from a swipe over the pages. A mouse and a pen work as before.

### Patch Changes

- 01de23e: PDFs on phones take the look of Obsidian's own phone app. The page number, find, *Back* and *Show originals* are one small pill in the middle of the top row ("1 / 144") instead of a row of large blocks over the page. The zoom buttons are gone on phones (pinching zooms, and the display menu has the fits), and the zoom shows under the pill for a moment while it changes. The tools are a pill like Obsidian's navigation bar, with 44 px buttons and the tool in use in a circle; opened, every tool is in one strip across the pane. In drawings and on desktop too, the toolbar's buttons have rounded corners that follow the bar's, and the collapsed tools' button is highlighted as a whole. On phones with Obsidian's floating navigation bar, the tools of PDFs and drawings stand clear above the bar.

## 0.7.0

### Minor Changes

- d696201: Limits for mobile data on your phone, in Oxidian's Sync settings under "Mobile data" (the Oxidian app has the same settings and shares them). For at home and for when travelling abroad, choose the largest file that syncs over mobile data (from Never to Always), the most it may use in an hour, and how many new files at once wait for Wi-Fi, so a pile of new pictures doesn't use up your data. Notes always sync, and a file you open or restore always comes. Files that wait show as "waiting for Wi-Fi" and go by themselves once you're on Wi-Fi again, or once the hour has room. A new file that waits shows as a placeholder you can still open.

### Patch Changes

- Updated dependencies [d696201]
- Updated dependencies [d696201]
- Updated dependencies [d696201]
  - @oxidian/protocol@0.1.3
  - @oxidian/sync-client@0.1.3
  - @oxidian/access@0.1.3
  - @oxidian/content@0.1.3
  - @oxidian/filters@0.1.3
  - @oxidian/metadata@0.1.3
  - @oxidian/notes@0.1.3
  - @oxidian/paths@0.1.3
  - @oxidian/calendar@0.1.3
  - @oxidian/drawing@0.1.3

## 0.6.3

### Patch Changes

- a0af36a: Phones and tablets: drawing, writing or dragging sideways on a drawing, a PDF, a sheet or the calendar's ink pad no longer slides the sidebar out. Only the stroke moves.

## 0.6.2

### Patch Changes

- aa55014: A vault the phone app downloads before Obsidian opens it is taken as already synced when Oxidian joins with that vault's join code: files changed, moved or deleted elsewhere meanwhile are updated, moved or deleted on the phone, rather than copied or uploaded again. To match the list the phone app writes, Oxidian keeps a fingerprint of the join code it joined with (never the code itself).
- aa55014: When one of your phones makes a join link, or sets up link confirmation long after it was paired, your other devices say so, with how to unpair that phone if it wasn't you. A notice Oxidian doesn't know yet (from a newer server) no longer reads as if your recovery link had been used.
- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
  - @oxidian/protocol@0.1.2
  - @oxidian/sync-client@0.1.2
  - @oxidian/access@0.1.2
  - @oxidian/content@0.1.2
  - @oxidian/filters@0.1.2
  - @oxidian/metadata@0.1.2
  - @oxidian/notes@0.1.2
  - @oxidian/paths@0.1.2
  - @oxidian/calendar@0.1.2
  - @oxidian/drawing@0.1.2

## 0.6.1

### Patch Changes

- 738b1b9: Drawings: a text box sized to its text grows with what you type, instead of putting each letter on a line of its own.

## 0.6.0

### Minor Changes

- 252d56d: The colour pickers of spreadsheets (text colour, fill, borders, a tab's colour), drawings (line colour, fill, text colour, a text box's background, a line label's background, a mind map's colour) and charts (series colours, in sheets and notes) have three tabs: Vibrant, bright colours drawn solid; Faded, the theme's colours as before; and My Palette, your own colours. Add one with "Add colour…", which opens the system's colour picker, with the pipette after it, which takes any colour on the screen (where the system has one), or add the colour chosen now with its own swatch. Remove one with its × or Delete. The palette is kept in the plugin's settings, so it reaches your other devices; the colours a drawing's "Your colours" row kept are moved into it. The tab you last opened is the one shown next, in any picker. The fill has an opacity row like text and borders, dimmed until there is a fill. A cell with a solid fill and no text colour of its own gets black or white text, whichever reads on the fill as drawn in the theme shown, and a highlight in it is drawn solid. Copying cells as HTML carries their `#hex` colours to other apps.
  
  Until every device that syncs your settings has this version, an older one may drop My Palette when it saves its settings, and a colour removed from My Palette may come back from a drawing's old "Your colours".
- d1b3f86: Spreadsheets can hide their gridlines, their row numbers and column letters, and the formula bar, as Excel's View tab does: from the pane's "More options" menu, the cell menu's View submenu, a tab's menu, or the "Spreadsheet: toggle …" commands. Gridlines and headings are saved with each sheet, also in Excel files, and embeds in notes follow them; borders drawn on cells stay. Whether the formula bar shows is chosen once per vault on each device, for all its spreadsheets.

### Patch Changes

- fa2a791: Drawings shared live are now live while things are still in hand. Others' pointers glide instead of jumping, played back every frame about 150 ms behind and drawn through your own camera, so panning never lags. Strokes appear as they're drawn. Text appears as it's typed, including in a newly placed box and a frame's name. Moves, resizes, turns, new shapes and lines, line labels, mind-map ideas and the eraser show as they're dragged. Nothing is saved, added to undo or written to the note until the gesture ends, as before. A dragged shape doesn't jump back when it's dropped. A preview left by a device that drops out mid-gesture disappears within about 1.5 s. Two people may drag the same shape at once, and both devices end up with the same result. While a shape is being dragged, its pointer costs about 1.2 times the messages it did before, and a still pointer costs nothing.
  
  A preview that stops for a moment because of a network stall shows again once the other device is heard from. Opening a second pane of the same note no longer hides the second pane's previews from the others. A preview from another device that can't be drawn is left out for that person only, and everyone else's keep playing. A new embed, picture or PDF part in someone else's preview, or one pointed at a different address, is drawn as an empty box and never loaded; one the note already has is drawn as itself while it's moved or resized.
- 8350d5e: Creating, deleting or moving a file shows on your other devices within a second or two, as note edits already do, in more of the cases where it used to take up to a minute: a device whose connection dropped reconnects as soon as the network returns or Obsidian comes back to the front, and reads the server's changes every 10 seconds until it has; a change from another device is applied between files during a long sync instead of after all of them; and a file kept "On demand" that is deleted or moved goes to the server at once rather than at the next rescan. Files now sync several at a time (four on a computer, two on a phone), and new files go up in batches of up to 200, including many files made at once in the vault (a paste, a sync tool), which takes far fewer requests. A file just downloaded is no longer asked about again on the next sync.
- 828a1e0: New files reach the people you share them with in about a second instead of 30 seconds: notes made with their text (a paste, a template, a PDF's companion note, a drawing, a new spreadsheet) and attachments such as a pasted picture. A note you make empty is still held while you type its name and first words, so there's time to add `Private: true`, even when Oxidian reads it only after you've started typing, and renaming it or moving it to another folder starts the wait again; closing its tab shares it at once (switching it to Reading view, or to another note in the same tab, doesn't), and you can set how long it's held in the sharing settings ("Hold my new notes from others while I type their name": 30 seconds, 5 seconds or off). A pasted picture still waits for the embed in its note, so a picture pasted into a private note is never shown.
  
  This needs the server update that comes with this release; until your server has it, new files are held for 30 seconds as before. Devices still on an older Oxidian keep the 30-second hold for the files they make.
- 17612b6: A PDF's annotations past page 50 no longer go missing when another device joins a large companion note's parts back into one note and this device saves before the parts' removal reaches it. A save still waiting when the removal arrives no longer brings back what the join deleted, an edit made in a part just before the join reaches this device survives it while the PDF is open, an edit the other device made after seeing the joining device's edit is kept over it, and the joining device's own edits on a part's pages are kept when sync brings that part back. A page tool now refuses, before changing the PDF, while such a join is half here ("this PDF’s notes are still being joined on this device; try again once sync is done"). Known limits: deleted annotations can come back when a device that edited a part offline reconnects after a join, or when a device holds the joined note beside its old parts for more than 2 minutes (offline in between) and then saves; an annotation edited on both devices before a join, neither having seen the other's edit, can stay different on the two until either saves a change to that PDF; an annotation the other device set back to exactly its earlier copy, after seeing the joining device's edit, ends as the joining device's edit; an edit made in a part, the PDF closed and opened again before the join arrives, can give way to the join's copy of an earlier edit made there; and the joining device's own edits on a returning part's pages can give way to that part's copies, the same way, when its PDF was renamed in between or its local storage cleared.
- 5161bee: PDFs are live with the others who have them open. Everyone's pointer shows on the pages, smoothly, at the same place on the page however each device lays the pages out, with or without a companion note, and so does what they draw, type or drag as they do it, including an area being cleared or marked for redaction and text being selected to highlight, underline or strike through. An annotation reaches the others about as fast as the network allows, not 1.5 s after the last change and then a file sync that could take up to 30 s. While the companion note is open live, a change is saved as soon as it's made. Someone who may only read the annotations sees everything live and can't change anything. A companion note too big for one note (kept in parts) still syncs as files; everyone's pointers and what they have in hand stay live.
- 3082d2e: A PDF's annotations no longer go missing when another device splits a large companion note into parts and the parts reach this device before the shortened main note does. Every annotation past page 50 used to disappear from this device in that order.
- e00b80a: Resting the pointer on a choice in a picker (a colour, a tab, an opacity, an alignment, a border, in spreadsheets, drawings, charts and calendars) shows its name in Obsidian's tooltip, such as "Red", "60% opacity" or "Add colour…", and "Remove" on the × of a colour of one's own; a choice reached with the arrow keys shows its name at once. Hovering a choice no longer throws an error ("isShown is not a function", seen in Obsidian 1.15.1). A tap on a phone shows no name.
- 9c9998d: An edit made while offline is no longer kept twice, once in the note and once in a conflict copy, when the vault's folder starts over right after Oxidian stops (closing Obsidian, unpairing, an update). Stopping now also ends the timers that send note edits, so nothing is sent or saved after Oxidian has stopped.
- e78ed52: Swapping two files' names (through a temporary name) no longer leaves a conflict copy on your other devices: they now swap the two files cleanly, each keeping its history and sharing.
- Updated dependencies [8350d5e]
- Updated dependencies [4ab7a26]
- Updated dependencies [828a1e0]
- Updated dependencies [907fb04]
- Updated dependencies [9c9998d]
- Updated dependencies [e78ed52]
  - @oxidian/sync-client@0.1.1
  - @oxidian/protocol@0.1.1
  - @oxidian/content@0.1.1
  - @oxidian/notes@0.1.1
  - @oxidian/access@0.1.1
  - @oxidian/filters@0.1.1
  - @oxidian/metadata@0.1.1
  - @oxidian/paths@0.1.1
  - @oxidian/calendar@0.1.1
  - @oxidian/drawing@0.1.1

## 0.5.0

### Minor Changes

- 165abf6: A base can have `cssclasses`, as a note can, so a CSS snippet can style one base: at the top of the `.base` file for every view, or inside one view for only that view. They apply in the base's own tab, in `![[x.base]]` embeds and in `base` code blocks, and Obsidian keeps them when you change the base in its toolbar. Turn it off under Settings → Project Oxidian → Other plugins.

## 0.4.2

### Patch Changes

- 29b829c: The Bases toolbar now works on calendar views. Sort decides the order of events that start at the same time, and of all-day events on the same day. The properties picked under Properties show on an event's pop-up, one "name: value" line each, leaving out what the pop-up already shows. The Group button is gone while a calendar is the view, because a calendar can't show groups (Colour by does that job); it comes back when you switch to a table. Filter, Search and Limit work as before.
- c6669eb: A calendar view's Sort over a property that mixes yes/no values, numbers and text now orders those events the same way every time: yes/no first, then numbers, then text. Events with one kind of value sort as before. A Sort by a formula, or any property Bases reads as a number, now orders the numbers by size (2.25 before 2.5) rather than as text, and dates and durations by time.
- c717c76: The server reads a note's properties the way Obsidian 1.15.1 does, with the same YAML reader. A property holding a nested list or map (`meta:` with indented lines under it, `loc: {lat: 1}`), text over several lines, anchors and other YAML now read as in Obsidian; before, such a note was left out of every view on the phone. The frontmatter starts and ends where Obsidian finds it: `---` alone on the first line opens it, the first line starting with `---` closes it, and `...` doesn't. A note whose frontmatter isn't valid YAML (a property written twice, say) shows no properties, as in Obsidian, but still appears in views that don't ask about properties. A note with a property that is a markdown link with nothing between its brackets (`[x]()`) has nothing at all, as in Obsidian, whose reader gives up on it: no properties, and none of its tags or links, the body's included. Tags come from `tags` alone, as in Obsidian: not from `tag`, and a value with a space in it (`tags: a b`) gives no tag. A link in a property counts only when the whole value is one link.
  
  Sharing follows the same reading. A note whose frontmatter couldn't be read before was kept as it was; now it is shared by its properties and the sharing rules, as any other note, so one that says it is private is hidden, and one that was hidden only because it couldn't be read may open up, for a note already on the server only once you share it (below). A rule on tags stops matching a note whose tags came from `tag` or from a value with spaces. So a note written from now on with `--- ` (a space after the dashes) as its first line, `...` closing its frontmatter, or `tags: private work` is not private, as in Obsidian, which shows it no properties or tags. A note whose frontmatter isn't valid YAML, or that has nothing at all as above, keeps the access it had (a new one is shared with nobody), and opens up none of the pictures it embeds, as before.
  
  After the upgrade the server reads every note it already holds again, a few at a time, so notes left out of the phone's views before appear there without anyone editing them; no note's text is changed. Nobody made that change, so a note that turns out to be private is hidden from the others at once, and one that would now open up stays as strict as it was until you choose "Share as it is now" for it in the Sharing view (then it opens after the usual 30 seconds). That way a note the server kept private before the upgrade stays private, however it reads now: one written with `--- `, `...` or `tags: private work`, say, or one whose frontmatter it couldn't read and someone else edited. (A note kept on the server as a whole file, because it was too large to edit live when it was uploaded, is read again at its next upload.) A note that fails to be read again keeps what it had, is tried once more when the server next restarts, and after that waits for its next edit. A frontmatter too large or too tangled to read (over 64 KB, more than 200 anchors and aliases, nested over 256 deep, or an alias inside what it names) leaves its note out of views and shared with nobody new; before, the limit was 1 MB. The largest frontmatter in a real vault we measured was under 2 KB, and every edit to a note re-reads its frontmatter when the frontmatter itself changed, so the limit keeps typing in one quick; typing in the rest of the note no longer re-reads the frontmatter at all. Changing properties from the phone refuses an edit that would break the note's YAML or change a property it didn't name. A handwriting note's drawing goes after the frontmatter as Obsidian finds it, so it can no longer push a frontmatter (and its `private`) down. In Obsidian, the sharing rule preview, the placeholder kept of a note that is only on the server, and where a long note is cut into segments follow the same rules.
  
  Bases are read with the same YAML reader and limits, so a base and a note's frontmatter read alike: a large base (up to its 256 KB limit) takes about a second at most, where it could take most of a minute, a key written twice or more than 200 anchors and aliases are refused as in a note, YAML 1.1 types such as `!!timestamp` read as plain text, and a base with an alias inside what it names is kept without views instead of failing the whole upload it is part of.
- 48e0342: Oxidian now leaves a small note in each vault folder it syncs (`.oxidian/paired.json`, which never syncs) saying which server, vault and person it syncs it as, and removes it when the device unpairs or is removed. The phone app reads notes from a vault on the same phone only while that note names its own vault and person.
- 6665be1: Settings → Sync → Phone app no longer has "Folders the phone may see", and paired phones no longer have folder ticks. A phone may see whatever you may (sharing rules still apply) and downloads only what its calendar, widgets and chosen notes need. Pairing a phone with a server that hasn't been updated yet still works, but that server then shows the new phone only the Calendar folder until it is updated.

## 0.4.1

### Patch Changes

- 7945fb5: Calendar: the layout button stays in one place when you switch layouts, so a second click lands on it again.

## 0.4.0

### Minor Changes

- 8fc803a: A calendar in a base is now one view, **Calendar**, that switches between Day, Week, Month and Schedule from a button in its toolbar, keeping the date on screen. "Opens on" in the view's options sets the layout a new tab shows (Month by default), and each tab remembers the layout it was left on, across restarts. The old Month, Week and day, and Schedule views in every base are turned into Calendar views that open on the layout they were, keeping their names and options. Update Oxidian on every device together: an older Oxidian shows the new view as an unknown type.

## 0.3.1

### Patch Changes

- c85b389: A click on a `[[link]]` in a spreadsheet cell opens it again. Ctrl/Cmd-click, Ctrl/Cmd+Alt-click and a middle click open it in a new tab, a split or a window, as Obsidian does in notes.

## 0.3.0

### Minor Changes

- dcd56b3: A spreadsheet cell's maths is drawn as maths while it is typed, in the cell and in the formula bar, also beside text and in `=` formulas, and stays drawn when the caret leaves it.
