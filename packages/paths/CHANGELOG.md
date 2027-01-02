# @oxidian/paths

## 0.1.25

### Patch Changes

- Updated dependencies [f30e8e5]
  - @oxidian/protocol@0.7.13

## 0.1.24

### Patch Changes

- Updated dependencies [b6c25cf]
- Updated dependencies [8e3c9fe]
  - @oxidian/protocol@0.7.12

## 0.1.23

### Patch Changes

- 8a1f5eb: The `oxidian` program needs a fraction of the processor time for a look through a folder with some thousand files. Whether a file is left out (`.oxidianignore`, what is left out by itself, a project's build output) is found once for each folder, not again for every file below it. What is left out is the same as before.

## 0.1.22

### Patch Changes

- Updated dependencies [b41bbfd]
  - @oxidian/protocol@0.7.11

## 0.1.21

### Patch Changes

- Updated dependencies [ed6088f]
  - @oxidian/protocol@0.7.10

## 0.1.20

### Patch Changes

- Updated dependencies [22b478f]
  - @oxidian/protocol@0.7.9

## 0.1.19

### Patch Changes

- Updated dependencies [df92d3d]
- Updated dependencies [cb47659]
  - @oxidian/protocol@0.7.8

## 0.1.18

### Patch Changes

- Updated dependencies [bf6ab25]
- Updated dependencies [e9d9893]
- Updated dependencies [9947a52]
  - @oxidian/protocol@0.7.7

## 0.1.17

### Patch Changes

- Updated dependencies [603275e]
  - @oxidian/protocol@0.7.6

## 0.1.16

### Patch Changes

- Updated dependencies [ae99d48]
  - @oxidian/protocol@0.7.5

## 0.1.15

### Patch Changes

- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
  - @oxidian/protocol@0.7.4

## 0.1.14

### Patch Changes

- Updated dependencies [b9315a7]
  - @oxidian/protocol@0.7.3

## 0.1.13

### Patch Changes

- Updated dependencies [9fb4b89]
  - @oxidian/protocol@0.7.2

## 0.1.12

### Patch Changes

- Updated dependencies [4713d0b]
  - @oxidian/protocol@0.7.1

## 0.1.11

### Patch Changes

- Updated dependencies [914ad68]
  - @oxidian/protocol@0.7.0

## 0.1.10

### Patch Changes

- Updated dependencies [068e652]
  - @oxidian/protocol@0.6.0

## 0.1.9

### Patch Changes

- Updated dependencies [384d2c5]
  - @oxidian/protocol@0.5.0

## 0.1.8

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

## 0.1.7

### Patch Changes

- Updated dependencies [c23ce24]
  - @oxidian/protocol@0.4.0

## 0.1.6

### Patch Changes

- ed7e330: AI access: you can let an access use hidden folders you choose, such as `.scratch`. Folders whose name starts with a dot stay closed until you add one in the access's settings, by its name (every folder of that name inside the access's folders) or by its place. Chats may then do there what they may do in the folder around it, with everything in it except login files known by their name (`.env`, `*.pem`…) and the settings of Obsidian and Git. Other programs run what is in some of these folders, such as `.claude` and `.vscode`, by themselves: add those only for chats you'd let run commands on your computer, and on those of people you share the folder with. One at the very top of the vault can't be given. You can have the files there kept exactly as they were written, and a lane can be put in one. It needs this version of your server and of the program the agent runs; older ones go on as they were.
- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
  - @oxidian/protocol@0.3.0

## 0.1.5

### Patch Changes

- Updated dependencies [004fec4]
  - @oxidian/protocol@0.2.0

## 0.1.4

### Patch Changes

- 8fa5439: AI agents: `oxidian`, the program an agent runs. It lists what is in the vault, downloads only the folders it's asked for, keeps them in step as ordinary files, and says for certain when everything it made is on the server. Logins, half-written files and build output stay out of the vault, and deleting many files at once has to be confirmed. The engine can leave files alone, hold back what may not go up, and keep a folder's files exact.
- Updated dependencies [8fa5439]
  - @oxidian/protocol@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [d696201]
- Updated dependencies [d696201]
- Updated dependencies [d696201]
  - @oxidian/protocol@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
  - @oxidian/protocol@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [8350d5e]
- Updated dependencies [828a1e0]
- Updated dependencies [907fb04]
  - @oxidian/protocol@0.1.1
