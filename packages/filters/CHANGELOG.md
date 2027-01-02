# @oxidian/filters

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

- Updated dependencies [22b478f]
  - @oxidian/protocol@0.7.9

## 0.1.19

### Patch Changes

- bb0bc2a: A base with very many formulas that read one another is worked out much faster: all of them are looked through once, not again for every formula and file.
- df92d3d: A filter may be 500,000 characters long: thousands of files or folders. Until now one written as one text could be 4000, and one of groups had no end. The filters of all your sharing rules together may be 1,000,000. A longer one is refused when it's saved.
- 1fb4eac: A long row of parts in one filter or formula (`a || b || c`, of any length) is always read. Only what stands inside something else has an end: more than 500 groups (`and`, `or`, `not`), or several hundred brackets, lists or functions, one inside the other. A sharing rule with more is refused when you save it, and says so. In a calendar view, a filter with more groups is refused as a whole; a part with too many brackets, lists or functions is listed as skipped, and a base's formula has no value.
- 6569439: In a calendar view's filter or a base's formula, a regular expression longer than 1000 characters, or with groups nested more than 100 deep, is taken as one that can't be read: that part of the filter is listed as skipped, and the formula has no value. All of them in one filter, or in one base's formulas, may take 10,000 characters together, and one with the `u` flag counts more for each `\p{…}`, `\W` and the like; those past that are skipped too.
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
