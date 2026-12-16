# Emphasis as Obsidian shows it

What Obsidian 1.15.1 formats, measured in the isolated test Obsidian on 2026-12-11. Reading view was measured with its own renderer (`MarkdownRenderer.render`, the result read from the DOM). Live Preview was measured with each case on its own line of a note, the cursor elsewhere, and the `cm-strong`, `cm-em`, `cm-strikethrough` and `cm-highlight` marks read from the editor.

`emphasis.ts` and `inline.ts` follow **Reading view**. It is what the page shows, and the scan follows it everywhere else too (see `blocks.ts`), except for the three deliberate deviations described below the table. Live Preview disagrees on several of these cases, noted in the third column.

The cases sit in a code block so that the plugin, running in this vault, reads none of them as assignments.

```example
input                           Reading view                         Live Preview
x 2 ** 3 ** 4                   bold " 3 "                           plain
x a**b**c                       bold "b"                             bold "b"
x a ** b**                      bold " b"                            plain
x **a **                        bold "a "                            bold "a **"
x a**b                          plain (no partner)                   bold "b" (sic)
x "a **b** c"                   bold "b"                             bold "b"
x a__b__c                       bold "b"                             plain
x 2 __ 3 __ 4                   bold " 3 "                           plain
$t = $my__a + $my__b            bold "a + $my"                       plain
x my__a my__b                   bold "a my"                          plain
x foo__bar baz__qux             bold "bar baz"                       plain
x a__b                          plain                                -
x __a__b                        bold "a"                             -
x a__b__                        bold "b"                             -
x my_a my_b                     plain                                plain
x a_b_c                         plain                                plain
x a_b_                          italic "b"                           plain
x _a_b                          plain                                italic "a_b"
x a _b_ c                       italic "b"                           italic "b"
x 2 * 3 * 4                     italic " 3 "                         plain
x a*b*c                         italic "b"                           italic "b"
x a * b                         plain                                -
x 1 ~~ 2 ~~ 3                   plain                                plain
x ~~a ~~ b                      plain                                struck "a ~~ b"
x a ~~ b~~                      plain                                plain
x a~~b~~c                       struck "b"                           struck "b"
x 2 == 3 == 4                   plain                                plain
x ==a == b                      plain                                highlight "a == b"
x a ==b==                       highlight "b"                        highlight "b"
x a==b==c                       highlight "b"                        highlight "b"
x \**a**                        plain "**a**"                        italic "a**"
$c = **1+2+3** =                bold "1+2+3"                         bold "1+2+3"

Bold or italics against inline maths, Reading view:
**Area $w*h$**                  bold, holding maths "w*h"            bold "Area ", then maths "w*h"
** Area $w*h$ **                bold, holding maths "w*h"            -
**x $a*b$ y**                   bold, holding maths "a*b"            -
*a $x*y$ b*                     italic "a $x", then text "y$ b*"     italic, maths "x ∗ y"
**a $x**y$ b**                  bold "a $x", then text "y$ b**"      -
_draft text $x_{1}$ more_       italic "draft text $x", no maths     italic, maths
**x $a = 1** `$b`               bold "x $a = 1", then code           -
__$a = 1__ `$b`                 bold "$a = 1", then code             -
**$a = 1** and **$b = 2**       bold, and bold                       maths across them
** x $a = 1 ** `$b`             bold " x $a = 1 ", then code         maths across them
x * a $b = 1 * `$c`             italic " a $b = 1 ", then code       -
**$a = 1* `$b`                  "*", italic "$a = 1", then code      -
_x $a = 1_ `$b`                 italic "x $a = 1", then code         -
$a = 1** `$b`                   maths "a = 1** `"                    -
**$a = 1 `$b` **                bold, holding maths "a = 1 `"        -
snake_case $a_b = 1$ c          maths "a_b = 1"                      -
```

## The model these give (Reading view)

- **`*` runs, and `__` runs.** A run opens unless it touches text only on its left, and closes unless it touches text only on its right. `2 ** 3 ** 4`, `a__b__c` and `$my__a + $my__b` are therefore bold.
- **A single `_`.** It opens on the same terms, but closes only before a space, a punctuation mark or the end of the line. So `a_b_c` and `my_a my_b` are plain, while `a_b_` is italic.
- **`~~` and `==`.** They open only when touching text on their right, and close only when touching it on their left. So `1 ~~ 2 ~~ 3` and `==a == b` are plain.
- **CommonMark's rule of 3 holds.** When a run that can both open and close meets another run, their lengths may not add up to a multiple of 3. That is why the `*` in `**Area $w*h$**` closes no `**`, while the `*` in `**$a = 1* …` does.
- **Maths never runs past where formatting opened before its `$` closes.**

## Two deliberate deviations: a `$name` and a string are each one token

Both deviations are the coordinator's decisions, made on 2026-12-11 on one principle: never silently lose a variable because of how a name or a text is spelt, even where Reading view draws it differently.

### A `$name` is one token

When `hasEmphasis` judges an assignment, a variable (`$name`, or `\$name` as auto-escape types it) is read as one token. Marker characters inside a name count toward no formatting.

So `$t = $my__a + $my__b` assigns, in a note and in a spreadsheet cell, although Reading view shows it bolded between the two `__`. Live Preview, where the line is typed, shows it plain.

### A closed string literal is one token

A string that closes on its line (`"…"`, with `""` for a quote inside, as formulas write it) is read as one token as well. A bold assignment's closing marker is also looked for outside strings (`scan.ts`).

So `$x = "**"&A1&"**"`, `$x = IF(A1=1,"__x__","y")` and `**$x = "**"&A1&"**"**` assign in a note and in a cell, although Reading view bolds the text between the quoted markers (`x "a **b** c"` in the table above).

A quote that never closes on its line is a plain character, so `$x = "**1** + 2` is still formatted text.

### Where the measured model still holds

Outside names and strings, the measured model holds. `$t = a__b__c` and `$x = **A1** & "x"` are still formatted text, and assign nothing.

Tests for every case are in `emphasis.test.ts`. Inline maths (`inline.ts`) is unaffected by these two: a `$` there opens maths, and Reading view's maths is what counts, but for the third deviation below.

## A third deliberate deviation: a plain assignment line's `$` pairs only within its line

This one is Arthur's ruling of 2026-12-16: any statement written as a plain assignment line declares, as a bold one does. It is the same principle as the two above.

Reading view pairs a `$` with the next one across the lines of a paragraph. Live Preview, where notes are written, reads maths within a line. So in the lines below, Reading view draws one formula from the first `$` to the second, and neither line is an assignment there. Live Preview shows an assignment and then maths, or two assignments.

```example
$a = 2
$a^2+2=$

$a = 1
$b = 2

Rent was $500 last year
$rent = 650
```

So the `$` that starts a plain assignment line (after list, quote, task and heading markers) opens maths only if it closes on that line, and closes no maths opened on an earlier line (`inline.ts` `withinLine`, `scan.ts` `inlineMathsAndCode`). Each line above that is written as an assignment declares, and the maths on the next line asks for its answer.

Where Reading view draws things still follows Reading view: whether a `{{…}}` is shown, and which drawn formula an answer goes beside (`Scan.drawnMaths`). Reading view still draws the formula across the lines, and no answer goes beside it, while the paragraph's other maths keep theirs. Typed with auto-escape on, a `$` starting the paragraph's next line is written `\$` (`escape.ts`), so Reading view draws no formula across the lines there. Tests: `blocks.test.ts` "two assignment lines in a row", `plain-assignments.test.ts`, `embed-answers.test.ts` and `reading-view-maths.test.ts`.
