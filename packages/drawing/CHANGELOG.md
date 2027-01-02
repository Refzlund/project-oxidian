# @oxidian/drawing

## 0.2.21

### Patch Changes

- @oxidian/content@0.1.24
  - @oxidian/metadata@0.1.24

## 0.2.20

### Patch Changes

- @oxidian/content@0.1.23
  - @oxidian/metadata@0.1.23

## 0.2.19

### Patch Changes

- 9380b2a: A line in a drawing that Oxidian can't read stays in the note as it is, also when its data is nested far too deep: whatever else was drawn beside such a line couldn't be saved. If it is the line with the drawing's own settings, those that can be read still count. The same goes for handwriting from the phone. What a drawing shows is read alike in the plugin and on the server.
  
  A copy nested that deep isn't pasted into a drawing as shapes any more.
- Updated dependencies [9380b2a]
- Updated dependencies [b2531b1]
- Updated dependencies [ca9e277]
  - @oxidian/metadata@0.1.22
  - @oxidian/content@0.1.22

## 0.2.18

### Patch Changes

- @oxidian/content@0.1.21
  - @oxidian/metadata@0.1.21

## 0.2.17

### Patch Changes

- Updated dependencies [09518ec]
  - @oxidian/content@0.1.20
  - @oxidian/metadata@0.1.20

## 0.2.16

### Patch Changes

- 6d1d321: Drawings: several people can change a drawing with Windows line endings at the same moment without losing a shape.
  
  - Such a note was saved by another program on Windows. Two people who made their first change to it at once could lose a shape, seldom, and more often if the note had no texts yet or had line endings of both kinds.
  - When a program saves an open drawing with Windows line endings, what somebody else changes at that moment stays.
  - Everybody in the drawing needs this version for that. When two people make the very first change to such a note at once, one of the two changes may still not be shown.
- Updated dependencies [6d1d321]
  - @oxidian/content@0.1.19
  - @oxidian/metadata@0.1.19

## 0.2.15

### Patch Changes

- 7521d1d: Drawings: a shape that several people change at the same moment no longer disappears for all of them.
  
  - Two people who moved, resized or typed in the same shape at once could see it vanish a moment later, though nobody had deleted it. Now one of the two changes is shown, the same one for everybody.
  - When both had written words in it, only one person's words are shown. The other person is told so.
  - Whoever opens the drawing while words are hidden in it is told as well. So is whoever changes the shape in a way that takes those words out of the note.
  - The notice shows the hidden words, and you can copy them. Now and then it comes twice. It doesn't come if you wrote the words and then closed and opened the drawing again before the other person's change reached you.
  - When one deletes a shape while another changes it, it stays, as it was changed.
  - This is for drawings opened as a note of their own. Everybody in the drawing needs this version. It's rarer as soon as one of them has it. (In a note with Windows line endings it can still happen, seldom.)
- Updated dependencies [7521d1d]
  - @oxidian/content@0.1.18
  - @oxidian/metadata@0.1.18

## 0.2.14

### Patch Changes

- @oxidian/metadata@0.1.17

## 0.2.13

### Patch Changes

- @oxidian/metadata@0.1.16

## 0.2.12

### Patch Changes

- @oxidian/metadata@0.1.15

## 0.2.11

### Patch Changes

- @oxidian/metadata@0.1.14

## 0.2.10

### Patch Changes

- @oxidian/metadata@0.1.13

## 0.2.9

### Patch Changes

- @oxidian/metadata@0.1.12

## 0.2.8

### Patch Changes

- @oxidian/metadata@0.1.11

## 0.2.7

### Patch Changes

- @oxidian/metadata@0.1.10

## 0.2.6

### Patch Changes

- @oxidian/metadata@0.1.9

## 0.2.5

### Patch Changes

- @oxidian/metadata@0.1.8

## 0.2.4

### Patch Changes

- @oxidian/metadata@0.1.7

## 0.2.3

### Patch Changes

- @oxidian/metadata@0.1.6

## 0.2.2

### Patch Changes

- @oxidian/metadata@0.1.5

## 0.2.1

### Patch Changes

- @oxidian/metadata@0.1.4

## 0.2.0

### Minor Changes

- 2fe9d62: PDFs: move a part of the page. Drag over anything on a page with *Move part of the page* (key 7) and it becomes a piece you can put anywhere, on another page too, its original covered in the paper's colour or, if you like, shown as well. Its text can still be selected, found and highlighted where it is now, and it is in the copies you save, print and embed.
  
  What you mark with *Redact* on a moved part is removed from where it came from too, with the rest of any letter the part cut through. A redacted copy always names the page to check when you marked something on a moved part.
- 5282232: In drawings and PDFs, pick any size. *Text size* offers smaller sizes (8, 10 and 12) and has a field for any other, such as 9.5; *Line width* and *Pen size* have one too, for lines as thin as 0.25. *Line style* has a new choice, *Ends and corners*: rounded, as before, or square, where a line stops exactly where you drew it to (an arrow's head stays rounded). New text in a PDF starts at 12 instead of 20, closer to the size forms are printed in.
  
  Text and shapes now keep their colours and opacity apart: fading a line no longer fades the next text you write, or a text selected with it. A text's opacity can be set wherever its colour can, also while some of its words are selected (it is then for the whole text), and it fades coloured words, links and emojis too. Fading several things at once keeps each one's own colour.
  
  In a saved copy of a PDF, faded lines and text let the page show through them as they do in Oxidian, dotted lines have round dots, and coloured words no longer show their `~={red}` marks. PDFs shown in notes draw dashed and dotted lines as such.

## 0.1.3

### Patch Changes

- @oxidian/metadata@0.1.3

## 0.1.2

### Patch Changes

- @oxidian/metadata@0.1.2

## 0.1.1

### Patch Changes

- @oxidian/metadata@0.1.1
