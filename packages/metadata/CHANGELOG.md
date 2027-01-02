# @oxidian/metadata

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

- 9380b2a: A line in a drawing that Oxidian can't read stays in the note as it is, also when its data is nested far too deep: whatever else was drawn beside such a line couldn't be saved. If it is the line with the drawing's own settings, those that can be read still count. The same goes for handwriting from the phone. What a drawing shows is read alike in the plugin and on the server.
  
  A copy nested that deep isn't pasted into a drawing as shapes any more.
- b2531b1: The server refuses a request of Oxidian's apps whose data is nested deeper than they ever send it, before it does anything with it. A filter can still have hundreds of groups in one another.
- ca9e277: A line in a spreadsheet whose data is nested far too deep stays in the note as it is, like any other line that Oxidian can't read. One such line kept everything else in the spreadsheet from being saved, and what was typed from reaching the others. A spreadsheet of a newer version is still only read, also if it's the line that says so. What a spreadsheet shows is read alike in the plugin and on the server.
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

- Updated dependencies [8350d5e]
- Updated dependencies [828a1e0]
- Updated dependencies [907fb04]
  - @oxidian/protocol@0.1.1
