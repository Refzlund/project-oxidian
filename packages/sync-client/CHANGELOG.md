# @oxidian/sync-client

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
