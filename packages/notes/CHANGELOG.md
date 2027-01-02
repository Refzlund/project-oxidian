# @oxidian/notes

## 0.1.24

### Patch Changes

- Updated dependencies [f30e8e5]
  - @oxidian/protocol@0.7.13
  - @oxidian/content@0.1.24
  - @oxidian/metadata@0.1.24

## 0.1.23

### Patch Changes

- Updated dependencies [b6c25cf]
- Updated dependencies [8e3c9fe]
  - @oxidian/protocol@0.7.12
  - @oxidian/content@0.1.23
  - @oxidian/metadata@0.1.23

## 0.1.22

### Patch Changes

- f6d1e1a: A shape, a cell or a mark on a PDF no longer disappears for everybody when it's changed in two places at the same moment: where the drawing, spreadsheet or PDF is open, and by another program that saves the file, an earlier version that is restored, an agent, or handwriting on a phone. The same goes for a drawing or spreadsheet that you edit where another note shows it, or in its own note opened as Markdown. One of the two changes is shown, the same one for all of you. The other isn't, even if it was about something else of that shape, and you may not be told.
  
  A drawing in a note with Windows line endings no longer reads as empty when two people change it at the same moment, one of them before sync has opened the note.
  
  Update Oxidian on all devices, and the server: with an older version on one side, a shape can still disappear that way. So it can when somebody types in the lines of the drawing or spreadsheet itself, in the note opened as Markdown.
- Updated dependencies [9380b2a]
- Updated dependencies [b41bbfd]
- Updated dependencies [b2531b1]
- Updated dependencies [ca9e277]
  - @oxidian/metadata@0.1.22
  - @oxidian/protocol@0.7.11
  - @oxidian/content@0.1.22

## 0.1.21

### Patch Changes

- Updated dependencies [ed6088f]
  - @oxidian/protocol@0.7.10
  - @oxidian/content@0.1.21
  - @oxidian/metadata@0.1.21

## 0.1.20

### Patch Changes

- 22b478f: When two people mark the same PDF for the first time, at the same moment or while one of them is offline, everybody's marks now end up in one annotations note. Until now each of them got a note of their own and didn't see the other's marks. The first annotations note of a PDF also reaches the others at once, without the second that a new note waits, and a mark that somebody deleted meanwhile stays deleted.
  
  That is so when everybody may change the later one. Otherwise they stay two, as do two that belong to different versions of the PDF. Oxidian may still say that it made a conflict copy, an older one or when the PDF was moved meanwhile: that copy goes away by itself, and its marks are in the note. It stays when it has another version of a mark than the first note.
  
  Very many marks drawn on a PDF while offline (about a megabyte of them) now all go in when the connection is back, with the PDF still open once Oxidian itself is updated too. Until now the server refused them, and they were only in a file in `.oxidian/unsaved`.
- Updated dependencies [09518ec]
- Updated dependencies [22b478f]
  - @oxidian/content@0.1.20
  - @oxidian/protocol@0.7.9
  - @oxidian/metadata@0.1.20

## 0.1.19

### Patch Changes

- 6d1d321: Drawings: several people can change a drawing with Windows line endings at the same moment without losing a shape.
  
  - Such a note was saved by another program on Windows. Two people who made their first change to it at once could lose a shape, seldom, and more often if the note had no texts yet or had line endings of both kinds.
  - When a program saves an open drawing with Windows line endings, what somebody else changes at that moment stays.
  - Everybody in the drawing needs this version for that. When two people make the very first change to such a note at once, one of the two changes may still not be shown.
- Updated dependencies [6d1d321]
- Updated dependencies [df92d3d]
- Updated dependencies [cb47659]
  - @oxidian/content@0.1.19
  - @oxidian/protocol@0.7.8
  - @oxidian/metadata@0.1.19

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
- Updated dependencies [7521d1d]
- Updated dependencies [e9d9893]
- Updated dependencies [9947a52]
  - @oxidian/protocol@0.7.7
  - @oxidian/content@0.1.18
  - @oxidian/metadata@0.1.18

## 0.1.17

### Patch Changes

- Updated dependencies [603275e]
  - @oxidian/protocol@0.7.6
  - @oxidian/content@0.1.17
  - @oxidian/metadata@0.1.17

## 0.1.16

### Patch Changes

- Updated dependencies [ae99d48]
- Updated dependencies [ae99d48]
  - @oxidian/content@0.1.16
  - @oxidian/protocol@0.7.5
  - @oxidian/metadata@0.1.16

## 0.1.15

### Patch Changes

- Updated dependencies [48f6d6b]
- Updated dependencies [48f6d6b]
  - @oxidian/protocol@0.7.4
  - @oxidian/content@0.1.15
  - @oxidian/metadata@0.1.15

## 0.1.14

### Patch Changes

- Updated dependencies [b9315a7]
  - @oxidian/protocol@0.7.3
  - @oxidian/content@0.1.14
  - @oxidian/metadata@0.1.14

## 0.1.13

### Patch Changes

- Updated dependencies [9fb4b89]
  - @oxidian/protocol@0.7.2
  - @oxidian/content@0.1.13
  - @oxidian/metadata@0.1.13

## 0.1.12

### Patch Changes

- Updated dependencies [4713d0b]
  - @oxidian/protocol@0.7.1
  - @oxidian/content@0.1.12
  - @oxidian/metadata@0.1.12

## 0.1.11

### Patch Changes

- Updated dependencies [914ad68]
  - @oxidian/protocol@0.7.0
  - @oxidian/content@0.1.11
  - @oxidian/metadata@0.1.11

## 0.1.10

### Patch Changes

- Updated dependencies [068e652]
  - @oxidian/protocol@0.6.0
  - @oxidian/content@0.1.10
  - @oxidian/metadata@0.1.10

## 0.1.9

### Patch Changes

- Updated dependencies [384d2c5]
  - @oxidian/protocol@0.5.0
  - @oxidian/content@0.1.9
  - @oxidian/metadata@0.1.9

## 0.1.8

### Patch Changes

- Updated dependencies [b96acf8]
  - @oxidian/protocol@0.4.1
  - @oxidian/content@0.1.8
  - @oxidian/metadata@0.1.8

## 0.1.7

### Patch Changes

- Updated dependencies [c23ce24]
  - @oxidian/protocol@0.4.0
  - @oxidian/content@0.1.7
  - @oxidian/metadata@0.1.7

## 0.1.6

### Patch Changes

- Updated dependencies [ed7e330]
- Updated dependencies [ed7e330]
  - @oxidian/protocol@0.3.0
  - @oxidian/content@0.1.6
  - @oxidian/metadata@0.1.6

## 0.1.5

### Patch Changes

- Updated dependencies [004fec4]
  - @oxidian/protocol@0.2.0
  - @oxidian/content@0.1.5
  - @oxidian/metadata@0.1.5

## 0.1.4

### Patch Changes

- Updated dependencies [8fa5439]
  - @oxidian/protocol@0.1.4
  - @oxidian/content@0.1.4
  - @oxidian/metadata@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [d696201]
- Updated dependencies [d696201]
- Updated dependencies [d696201]
  - @oxidian/protocol@0.1.3
  - @oxidian/content@0.1.3
  - @oxidian/metadata@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
- Updated dependencies [aa55014]
  - @oxidian/protocol@0.1.2
  - @oxidian/content@0.1.2
  - @oxidian/metadata@0.1.2

## 0.1.1

### Patch Changes

- 4ab7a26: Edits a device hadn't sent yet when a large note's segments were split, joined or rebuilt by another device or the server are moved onto the new segments instead of being lost without a word. Edits to neighbouring lines no longer make a conflict copy; only both devices changing the same line does. A spreadsheet's cells and a drawing's shapes are moved whole lines at a time, prose letter by letter. The server keeps each replaced segment readable for 30 days so a device can merge against it.
- Updated dependencies [8350d5e]
- Updated dependencies [4ab7a26]
- Updated dependencies [828a1e0]
- Updated dependencies [907fb04]
  - @oxidian/protocol@0.1.1
  - @oxidian/content@0.1.1
  - @oxidian/metadata@0.1.1
