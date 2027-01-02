# @oxidian/content

## 0.1.24

### Patch Changes

- Updated dependencies [f30e8e5]
  - @oxidian/protocol@0.7.13

## 0.1.23

### Patch Changes

- Updated dependencies [b6c25cf]
- Updated dependencies [8e3c9fe]
  - @oxidian/protocol@0.7.12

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

- 09518ec: Programs that ask Oxidian whether files are on the server (docs/sync-status.md) hear it much sooner when they ask about many files.
  
  - A question about one file no longer waits until a question about hundreds is through.
  - Files that haven't changed since they were last read for a question aren't read again. The server is still asked about them each time.
  - While files are still being read, the answer already tells what was found, and `checked` says how many files were looked at.
- Updated dependencies [22b478f]
  - @oxidian/protocol@0.7.9

## 0.1.19

### Patch Changes

- 6d1d321: Drawings: several people can change a drawing with Windows line endings at the same moment without losing a shape.
  
  - Such a note was saved by another program on Windows. Two people who made their first change to it at once could lose a shape, seldom, and more often if the note had no texts yet or had line endings of both kinds.
  - When a program saves an open drawing with Windows line endings, what somebody else changes at that moment stays.
  - Everybody in the drawing needs this version for that. When two people make the very first change to such a note at once, one of the two changes may still not be shown.
- Updated dependencies [df92d3d]
- Updated dependencies [cb47659]
  - @oxidian/protocol@0.7.8

## 0.1.18

### Patch Changes

- 7521d1d: Drawings: a shape that several people change at the same moment no longer disappears for all of them.
  
  - Two people who moved, resized or typed in the same shape at once could see it vanish a moment later, though nobody had deleted it. Now one of the two changes is shown, the same one for everybody.
  - When both had written words in it, only one person's words are shown. The other person is told so.
  - Whoever opens the drawing while words are hidden in it is told as well. So is whoever changes the shape in a way that takes those words out of the note.
  - The notice shows the hidden words, and you can copy them. Now and then it comes twice. It doesn't come if you wrote the words and then closed and opened the drawing again before the other person's change reached you.
  - When one deletes a shape while another changes it, it stays, as it was changed.
  - This is for drawings opened as a note of their own. Everybody in the drawing needs this version. It's rarer as soon as one of them has it. (In a note with Windows line endings it can still happen, seldom.)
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

- ae99d48: When a spreadsheet or a drawing is open in its own tab and another program saves its file while you or somebody else works in it, everything stays: the cells that were typed, the shapes that were drawn, and what the program wrote. A few cells in a row used to go now and then, for everyone. It's the same without a sync server. Only where both change the same cell, one of the two is kept.
  
  The file of a spreadsheet or a drawing is no longer empty for a moment as it's saved on a computer, so a program that reads it just then finds all of it.
  
  One case is left. Cells that a program took out by saving an older text are put back some milliseconds later. When it changes the file again before that, they are gone for good: a script that fills a sheet in a quick loop can take out everything that was typed in that moment, not just a cell or two.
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

- Updated dependencies [b96acf8]
  - @oxidian/protocol@0.4.1

## 0.1.7

### Patch Changes

- Updated dependencies [c23ce24]
  - @oxidian/protocol@0.4.0

## 0.1.6

### Patch Changes

- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
  - @oxidian/protocol@0.3.0

## 0.1.5

### Patch Changes

- Updated dependencies [004fec4]
  - @oxidian/protocol@0.2.0

## 0.1.4

### Patch Changes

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

- 4ab7a26: Edits a device hadn't sent yet when a large note's segments were split, joined or rebuilt by another device or the server are moved onto the new segments instead of being lost without a word. Edits to neighbouring lines no longer make a conflict copy; only both devices changing the same line does. A spreadsheet's cells and a drawing's shapes are moved whole lines at a time, prose letter by letter. The server keeps each replaced segment readable for 30 days so a device can merge against it.
- Updated dependencies [8350d5e]
- Updated dependencies [828a1e0]
- Updated dependencies [907fb04]
  - @oxidian/protocol@0.1.1
