# @oxidian/cli

## 0.5.30

### Patch Changes

- Updated dependencies [f30e8e5]
  - @oxidian/protocol@0.7.13
  - @oxidian/sync-client@0.6.28
  - @oxidian/access@0.1.25
  - @oxidian/content@0.1.24
  - @oxidian/paths@0.1.25

## 0.5.29

### Patch Changes

- cb16940: `oxidian join` in a folder that is joined already answers at once while an `oxidian add` still brings files there: it waited until all of them were here, minutes for a large folder, and then started the background process anew. That process now simply goes on, unless something about the folder changes: a new key, other rights, another version of the program, another proxy to reach the server by, or an option that says so.
- d9b22c5: A note is no longer deleted along with words that whoever deletes it never saw. When somebody wrote in a note, and it was deleted on another device or by an `oxidian` program in the seconds before that was told there, the note went for everybody, and what had just been written was only left in the trash and in the note's kept versions, with nobody told. Now the server compares: with words in the note that the deleting device doesn't have, the note stays, comes back there with them, and can be deleted again by whoever still means it. The same goes for a note that is deleted while it is still being opened. What was read on the screen goes with the first delete, and what only took words out doesn't keep a note. `oxidian flush` names, once, each file that is here again as somebody changed it before it was deleted, and where it is now: it said "done". The `delete` tool of an access takes `expect`, the version it read, as `write` does. Without it, and from a phone's widget or a device that isn't updated yet, a delete is refused once where somebody has just written in the note.
- Updated dependencies [d9b22c5]
  - @oxidian/sync-client@0.6.27

## 0.5.28

### Patch Changes

- b6c25cf: `oxidian add` on a machine that joined a vault, and a device that keeps a folder again, now get many notes and small files with one request, up to 200 notes or 32 files, where each took a request of its own. Where each answer takes a quarter of a second, a folder of 400 small files comes down in about 2 seconds instead of 100. On a slow line fewer come at once, so that a phone that is open for a few seconds only gets on with it each time. An older server that doesn't know the question for many notes gives them one by one, as before.
- 5a5251b: `oxidian add` fetches a folder of many small files up to eight times as fast: it fetches eight files at a time, where it waited for each one's answer before it asked for the next. In Obsidian, a folder that a device keeps again comes back several files at a time as well, up to four times as fast on a computer and twice on a phone. A file that takes a while on the line there is still comes by itself, so that also a device that is open for a moment only gets on with it each time. When the connection breaks off, or the server's request limit is reached, nothing more is asked for until the next try, which fetches just the files that are still missing. Files that only the server fails over, or that something on the way to it holds back, keep none of the others from coming, however many they are. A new file at the place of one that others have just moved away is no longer written over the one that is still here.
- Updated dependencies [b6c25cf]
- Updated dependencies [8e3c9fe]
- Updated dependencies [5a5251b]
  - @oxidian/protocol@0.7.12
  - @oxidian/sync-client@0.6.26
  - @oxidian/access@0.1.24
  - @oxidian/content@0.1.23
  - @oxidian/paths@0.1.24

## 0.5.27

### Patch Changes

- 8149de6: Where others write all the time, the `oxidian` program answers `flush` again, and Oxidian goes through a large vault as quickly as in a quiet one. While it went through its files it read what was new in the vault before every single one of them, also before those it had nothing to send of; with a server that takes its time that made minutes of seconds, and everything else waited behind it. Now it reads what is new before each file that it sends something of, and goes over the others at once, also over those that something still writes to and that have to wait for that. New files that go up together have one such read for every twenty of them, and one before they are there for others. If what is new can't be read, no new, moved or deleted file is sent until it can, nor a changed one that isn't a note, and each of them says why. They go as soon as it's read. What you write in notes that the vault has still goes, as it's joined with what others wrote there.
  
  `flush` no longer waits until there is nothing at all left to do, which never came. It waits for its own look at the files, and then for as long as `--wait` says, or a few seconds. If something is still on its way then, because files here are written to all the time, it says that it isn't done, and names the files that it knows of. It says that it's done only when its own look went over every file, nothing else is waiting here, and the server has answered for each of them.
- Updated dependencies [8149de6]
  - @oxidian/sync-client@0.6.25

## 0.5.26

### Patch Changes

- dc0be14: A workspace's new machine is ready much sooner in a vault with a long history, and many of them joining at once hold up everybody else less. In an empty folder, `oxidian` used to read all that ever happened in the vault before it did anything else: with 20,000 changes, over a slow line, that took 18 seconds. Now it begins with the vault as it is, which takes 2 seconds there (7 for a workspace that may see Private files, as the server then looks through the changes for it). It learns of whatever happens from then on, as before. With `--use-existing`, or when there are files in the folder by then, it still reads everything. The server has to be updated too.
- Updated dependencies [dc0be14]
  - @oxidian/sync-client@0.6.24

## 0.5.25

### Patch Changes

- 8a1f5eb: The `oxidian` program needs a fraction of the processor time for a look through a folder with some thousand files. Whether a file is left out (`.oxidianignore`, what is left out by itself, a project's build output) is found once for each folder, not again for every file below it. What is left out is the same as before.
- Updated dependencies [8a1f5eb]
  - @oxidian/paths@0.1.23
  - @oxidian/access@0.1.23
  - @oxidian/sync-client@0.6.23

## 0.5.24

### Patch Changes

- 5b2c352: When a folder is kept on a device again and the server fails while its files come down, Oxidian says so until they are here: "Sync incomplete: 20 files haven't come down yet" in Obsidian, "Not here yet: 20 files" in the answer of `oxidian status`. Until now both said that everything was in sync, though files were missing. As before, they are tried again by themselves, every minute.
- Updated dependencies [5b2c352]
- Updated dependencies [4a3ce62]
  - @oxidian/sync-client@0.6.22

## 0.5.23

### Patch Changes

- 4242376: `oxidian add` no longer asks for a file to be moved back or removed that others moved. When somebody renamed a file or a folder in the vault while `add` ran, it said that the vault didn't have the file at its new place yet, and to move it back or remove it there: whoever did that undid the rename, or deleted the file, for everyone. Now `add` looks again at what changed while it ran, and a file that is within what was asked for isn't mentioned. Of any other it says where it is, and of a folder whose files others all moved to one place, that this place has to be added for what comes there later. With `--json` these are under `movedOrDeleted`, beside `missing`; `downloaded` has files by the names they have by now.
  
  `add` ends with exit code 0 only when all that the vault has by then below what was asked for is on this machine, less what this machine leaves out. A file that others deleted meanwhile is no failure any more. One that they moved to where this machine keeps nothing, before it came down, still is, with where it is. So is something asked for that the workspace can't see any more.
  
  Of a file that was moved on this machine and that the vault didn't take, `add`, `flush` and `status` name the place where the vault has it now. They said "Move it back", which undid a rename that others had made since.
- Updated dependencies [4242376]
  - @oxidian/sync-client@0.6.21

## 0.5.22

### Patch Changes

- Updated dependencies [b8b734c]
- Updated dependencies [b41bbfd]
- Updated dependencies [e71a1b0]
- Updated dependencies [815c23d]
- Updated dependencies [f6d1e1a]
- Updated dependencies [0dbc59f]
  - @oxidian/sync-client@0.6.20
  - @oxidian/protocol@0.7.11
  - @oxidian/access@0.1.22
  - @oxidian/content@0.1.22
  - @oxidian/paths@0.1.22

## 0.5.21

### Patch Changes

- 305ab77: Files that something wrote again just as they were (a folder copied over itself, a backup put back, a tool that writes all its files anew) are read and compared with the server once. Until now that was done again every time sync looked through the vault, for good: with many such files the `oxidian` program was busy for minutes at a time, and every `oxidian flush` waited for it. Notes were never affected.
- Updated dependencies [305ab77]
  - @oxidian/sync-client@0.6.19

## 0.5.20

### Patch Changes

- Updated dependencies [ed6088f]
  - @oxidian/protocol@0.7.10
  - @oxidian/sync-client@0.6.18
  - @oxidian/access@0.1.21
  - @oxidian/content@0.1.21
  - @oxidian/paths@0.1.21

## 0.5.19

### Patch Changes

- Updated dependencies [c9533de]
- Updated dependencies [2c9e91b]
  - @oxidian/sync-client@0.6.17

## 0.5.18

### Patch Changes

- Updated dependencies [09518ec]
- Updated dependencies [7ea3a64]
- Updated dependencies [22b478f]
  - @oxidian/sync-client@0.6.16
  - @oxidian/content@0.1.20
  - @oxidian/protocol@0.7.9
  - @oxidian/access@0.1.20
  - @oxidian/paths@0.1.20

## 0.5.17

### Patch Changes

- Updated dependencies [6d1d321]
- Updated dependencies [df92d3d]
- Updated dependencies [df92d3d]
- Updated dependencies [cb47659]
- Updated dependencies [49bbef6]
- Updated dependencies [afe8cc6]
- Updated dependencies [a3ac2b6]
- Updated dependencies [9d3c3df]
- Updated dependencies [bcc3014]
- Updated dependencies [b52fd96]
  - @oxidian/content@0.1.19
  - @oxidian/access@0.1.19
  - @oxidian/protocol@0.7.8
  - @oxidian/sync-client@0.6.15
  - @oxidian/paths@0.1.19

## 0.5.16

### Patch Changes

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
  - @oxidian/content@0.1.18
  - @oxidian/access@0.1.18
  - @oxidian/paths@0.1.18

## 0.5.15

### Patch Changes

- Updated dependencies [b4f9a6a]
- Updated dependencies [af8ed34]
  - @oxidian/sync-client@0.6.13

## 0.5.14

### Patch Changes

- Updated dependencies [603275e]
  - @oxidian/protocol@0.7.6
  - @oxidian/access@0.1.17
  - @oxidian/content@0.1.17
  - @oxidian/paths@0.1.17
  - @oxidian/sync-client@0.6.12

## 0.5.13

### Patch Changes

- Updated dependencies [3fbbaed]
  - @oxidian/sync-client@0.6.11

## 0.5.12

### Patch Changes

- Updated dependencies [0afd9e9]
- Updated dependencies [b51ce75]
  - @oxidian/sync-client@0.6.10

## 0.5.11

### Patch Changes

- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
  - @oxidian/sync-client@0.6.9
  - @oxidian/content@0.1.16
  - @oxidian/protocol@0.7.5
  - @oxidian/access@0.1.16
  - @oxidian/paths@0.1.16

## 0.5.10

### Patch Changes

- Updated dependencies [473720c]
- Updated dependencies [7f5298e]
- Updated dependencies [1ea1431]
  - @oxidian/sync-client@0.6.8

## 0.5.9

### Patch Changes

- 48f6d6b: `oxidian status --json` says as `closedToOthers` whether every folder that an access with Private files may write in is closed to everybody else. The server is asked each time, and it holds for that moment: you may open a folder at any time. It's left out when that isn't known, as with an older server.
- 48f6d6b: An AI on a machine of its own can delete or rename a note that it copied into a folder of exact files before. Until now the copy was taken for the note, moved there, which isn't possible, and the note stayed in the vault.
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
  - @oxidian/paths@0.1.15

## 0.5.8

### Patch Changes

- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
- Updated dependencies [d80d1d8]
  - @oxidian/sync-client@0.6.6

## 0.5.7

### Patch Changes

- Updated dependencies [b9315a7]
- Updated dependencies [b9315a7]
- Updated dependencies [b9315a7]
  - @oxidian/sync-client@0.6.5
  - @oxidian/protocol@0.7.3
  - @oxidian/access@0.1.14
  - @oxidian/content@0.1.14
  - @oxidian/paths@0.1.14

## 0.5.6

### Patch Changes

- Updated dependencies [c9ccd40]
  - @oxidian/sync-client@0.6.4

## 0.5.5

### Patch Changes

- Updated dependencies [9fb4b89]
  - @oxidian/sync-client@0.6.3
  - @oxidian/protocol@0.7.2
  - @oxidian/access@0.1.13
  - @oxidian/content@0.1.13
  - @oxidian/paths@0.1.13

## 0.5.4

### Patch Changes

- Updated dependencies [ead9531]
  - @oxidian/sync-client@0.6.2

## 0.5.3

### Patch Changes

- Updated dependencies [4713d0b]
  - @oxidian/protocol@0.7.1
  - @oxidian/sync-client@0.6.1
  - @oxidian/access@0.1.12
  - @oxidian/content@0.1.12
  - @oxidian/paths@0.1.12

## 0.5.2

### Patch Changes

- Updated dependencies [914ad68]
- Updated dependencies [914ad68]
  - @oxidian/sync-client@0.6.0
  - @oxidian/protocol@0.7.0
  - @oxidian/access@0.1.11
  - @oxidian/content@0.1.11
  - @oxidian/paths@0.1.11

## 0.5.1

### Patch Changes

- Updated dependencies [068e652]
  - @oxidian/protocol@0.6.0
  - @oxidian/sync-client@0.5.0
  - @oxidian/access@0.1.10
  - @oxidian/content@0.1.10
  - @oxidian/paths@0.1.10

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

### Patch Changes

- Updated dependencies [384d2c5]
  - @oxidian/protocol@0.5.0
  - @oxidian/sync-client@0.4.0
  - @oxidian/access@0.1.9
  - @oxidian/content@0.1.9
  - @oxidian/paths@0.1.9

## 0.4.6

### Patch Changes

- 167d1f9: `oxidian add` with many paths asks the server for its list of files once, not once for each path, and `oxidian drop` no longer asks for it for each path either. A folder with a Git repository in it that was taken off a device comes back when it's kept again, without a restart. In a big vault, an agent's computer that joins no longer keeps everybody else waiting.
- Updated dependencies [167d1f9]
- Updated dependencies [167d1f9]
  - @oxidian/sync-client@0.3.5

## 0.4.5

### Patch Changes

- Updated dependencies [5b21494]
- Updated dependencies [5b21494]
  - @oxidian/sync-client@0.3.4

## 0.4.4

### Patch Changes

- Updated dependencies [cc8730c]
- Updated dependencies [cc8730c]
  - @oxidian/sync-client@0.3.3

## 0.4.3

### Patch Changes

- Updated dependencies [6bd95f9]
  - @oxidian/sync-client@0.3.2

## 0.4.2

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
  - @oxidian/sync-client@0.3.1

## 0.4.1

### Patch Changes

- Updated dependencies [c23ce24]
  - @oxidian/protocol@0.4.0
  - @oxidian/sync-client@0.3.0
  - @oxidian/access@0.1.7
  - @oxidian/content@0.1.7
  - @oxidian/paths@0.1.7

## 0.4.0

### Minor Changes

- 56fe33c: The `oxidian` program: when many files are missing in a folder it keeps, it deletes none of them in the vault until that's said to be meant. That can be said for single files now: `oxidian flush --allow-delete <file>…` deletes the ones you name and no others, also when one more has gone missing since. `oxidian status` names the files that are missing, where it only gave their number. `--allow-deletes` still deletes all of them.

### Patch Changes

- Updated dependencies [56fe33c]
- Updated dependencies [56fe33c]
  - @oxidian/sync-client@0.2.3

## 0.3.0

### Minor Changes

- ed7e330: AI access: you can let an access use hidden folders you choose, such as `.scratch`. Folders whose name starts with a dot stay closed until you add one in the access's settings, by its name (every folder of that name inside the access's folders) or by its place. Chats may then do there what they may do in the folder around it, with everything in it except login files known by their name (`.env`, `*.pem`…) and the settings of Obsidian and Git. Other programs run what is in some of these folders, such as `.claude` and `.vscode`, by themselves: add those only for chats you'd let run commands on your computer, and on those of people you share the folder with. One at the very top of the vault can't be given. You can have the files there kept exactly as they were written, and a lane can be put in one. It needs this version of your server and of the program the agent runs; older ones go on as they were.

### Patch Changes

- ed7e330: `oxidian flush` no longer waits up to 10 seconds longer than it has to when another one of the same folder ends first.
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
  - @oxidian/protocol@0.3.0
  - @oxidian/paths@0.1.6
  - @oxidian/access@0.1.6
  - @oxidian/sync-client@0.2.2
  - @oxidian/content@0.1.6

## 0.2.1

### Patch Changes

- Updated dependencies [f4037a8]
  - @oxidian/sync-client@0.2.1

## 0.2.0

### Minor Changes

- 004fec4: AI access: the program an agent runs tells your server which chat it works for, so you can see what each chat made. Where several work in one folder on one computer, you see which few it can have been. Claude Code, Codex, GitHub Copilot CLI and OpenCode say it by themselves; any other agent can with `--chat`. Opening a lane now answers where its files are, and the program's messages no longer speak of an end or a limit your access doesn't have.

### Patch Changes

- 004fec4: The program an agent runs: a file that was deleted in the vault, and that the agent moved twice in the same moment, is recognised at its last place too. It was held back there as a new file until somebody looked at it.
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
  - @oxidian/sync-client@0.2.0
  - @oxidian/protocol@0.2.0
  - @oxidian/access@0.1.5
  - @oxidian/content@0.1.5
  - @oxidian/paths@0.1.5

## 0.1.2

### Patch Changes

- 8daca1c: AI agents: steadier where their work and people's meet.
  
  - What you delete, move or close stays that way on an agent's computer too, also after its program was interrupted.
  - What you write in a file an agent has just made is kept.
  - What an agent deletes soon after it reached its computer, or after somebody moved it there, stays deleted. Before, it could come back for everyone.
  - A file that somebody changed or renamed before the agent's deletion got through still comes back. If it was renamed, it has its new name, and the agent is told so.

## 0.1.1

### Patch Changes

- 8fa5439: AI agents: `oxidian`, the program an agent runs. It lists what is in the vault, downloads only the folders it's asked for, keeps them in step as ordinary files, and says for certain when everything it made is on the server. Logins, half-written files and build output stay out of the vault, and deleting many files at once has to be confirmed. The engine can leave files alone, hold back what may not go up, and keep a folder's files exact.
- Updated dependencies [8fa5439]
  - @oxidian/sync-client@0.1.11
  - @oxidian/protocol@0.1.4
  - @oxidian/paths@0.1.4
  - @oxidian/access@0.1.4
  - @oxidian/content@0.1.4
