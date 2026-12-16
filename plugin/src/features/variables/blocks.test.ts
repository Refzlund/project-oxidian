import { describe, expect, test } from 'bun:test'
import { readBlocks } from './blocks'
import { scan } from './scan'

/*
	Where a note's lines stand, as Obsidian's Reading view reads them. Every expectation here was measured
	on Obsidian's own parser (the HTML it makes from the note, 2026-12-10); the comment on a case says what
	it showed where that isn't plain from the case. A false assignment is written into the note's
	`variables` property on save, so a line Obsidian shows as code, HTML, a table or maths assigns nothing.
*/

/** Each assignment as `name=expression@source`. */
const names = (text: string) => scan(text).assignments.map((a) => `${a.name}=${a.expression}@${a.source}`)
const lines = (...l: string[]) => l.join('\n')

describe('code blocks inside quotes, callouts and lists', () => {
	test('a code block in a callout is code', () => {
		expect(names(lines('> [!example]', '> ```powershell', '> $path = "C:\\Tools"', '> ```'))).toEqual([])
		expect(names(lines('> ```sh', '> **$x = 1** and `$y = 2`', '> ```', '$z = 3'))).toEqual(['z=3@plain'])
		expect(names(lines('> > ```sh', '> > $p = 1', '> > ```', '> $q = 2'))).toEqual(['q=2@plain'])
		expect(names(lines('>```sh', '>$p = 1', '>```'))).toEqual([])
	})

	test('a plain one in a callout assigns, line by line, as at the top level', () => {
		expect(names(lines('> [!example]', '> ```', '> $p = 1', '> not one', '> ```'))).toEqual(['p=1@block'])
		expect(names(lines('> ```md', '> > $p = 1', '> ```'))).toEqual([])
		expect(names(lines('> ~~~txt', '>   $p = 1', '> ~~~'))).toEqual(['p=1@block'])
		const [a] = scan(lines('> ```', '> $p = 1', '> ```')).assignments
		expect(a.start).toBe('> ```\n> '.length)
	})

	test('a code block under a list item is code', () => {
		expect(names(lines('- step', '    ```sh', '    $x = 1', '    ```'))).toEqual([])
		expect(names(lines('- step', '  ```sh', '  $x = 1', '  ```'))).toEqual([])
		expect(names(lines('- a', '  - b', '      ```sh', '      $x = 1', '      ```'))).toEqual([])
		expect(names(lines('- ```sh', '  $x = 1', '  ```'))).toEqual([])
		expect(names(lines('1. step', '   ```', '   $x = 1', '   ```'))).toEqual(['x=1@block'])
		// Tabs reach the next multiple of four columns, also when a list item uses part of one.
		expect(names(lines('- a', '\t- b', '\t\t```sh', '\t\t$x = 1', '\t\t```'))).toEqual([])
		expect(names(lines('-\ta', '\t```sh', '\t$x = 1', '\t```'))).toEqual([])
		// Item b's text starts at column 6 (its `-` at 4), so 8 columns is a paragraph and 10 is code.
		expect(names(lines('- a', '\t- b', '', '\t    $x = 1'))).toEqual(['x=1@plain'])
		expect(names(lines('- a', '\t- b', '', '\t      $x = 1'))).toEqual([])
	})

	test('quotes and list items nest in any order', () => {
		// `~~~` as well as backticks: a code span can't hide a `~~~` block's text from these cases.
		expect(names(lines('- > ```sh', '  > $x = 1', '  > ```'))).toEqual([])
		expect(names(lines('- > ~~~sh', '  > $x = 1', '  > ~~~'))).toEqual([])
		expect(names(lines('- a', '  - b', '    > ~~~sh', '    > $x = 1', '    > ~~~'))).toEqual([])
		expect(names(lines('- a', '  - b', '    > ```sh', '    > **$x = 1** `$y = 2`', '    > ```'))).toEqual([])
		expect(names(lines('- a', '  - b', '    > ~~~sh', '    > **$x = 1** `$y = 2`', '    > ~~~'))).toEqual([])
		expect(names(lines('> - > ~~~sh', '>   > $x = 1', '>   > ~~~', '> $y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('- > ~~~', '  > $x = 1', '  > ~~~'))).toEqual(['x=1@block'])
	})

	test("a list item's text starts one to four columns after its marker", () => {
		expect(names(lines('-   a', '', '      $x = 1'))).toEqual(['x=1@plain'])
		expect(names(lines('10. a', '', '       $x = 1'))).toEqual(['x=1@plain'])
		expect(names(lines('   - a', '', '       $x = 1'))).toEqual(['x=1@plain'])
		// Five spaces after the marker: the text starts after one, and the rest is an indented code block.
		expect(names('-      $x = 1')).toEqual([])
	})

	test('a quote goes on at any indentation, and a tab after its > makes indented code', () => {
		expect(names(lines('> ```sh', '    > $x = 1', '> ```'))).toEqual([])
		expect(names(lines('>\t$a = 1', '>\t$b = 2'))).toEqual([])
		expect(names('>\t$a = 1')).toEqual([])
	})

	test('a block left unclosed takes lines leaving its container that start no block of their own', () => {
		// Obsidian, unlike CommonMark, showed `after $q = 2` and `$y = 2` inside the code block.
		expect(names(lines('> ```', '> $p = 1', 'after $q = 2'))).toEqual(['p=1@block'])
		expect(names(lines('- step', '  ```sh', '  $x = 1', '$y = 2', '  ```'))).toEqual([])
		// A blank line ends the quote, and a fence ends it and opens a block of its own.
		expect(names(lines('> ```sh', '> $p = 1', '', '$q = 2'))).toEqual(['q=2@plain'])
		expect(names(lines('> ```sh', '> $p = 1', '```', '$q = 2'))).toEqual(['q=2@block'])
		// A new list item or a heading leaves the list, and the block ends there.
		expect(names(lines('- step', '  ```sh', '  $x = 1', '- $y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('- step', '  ```sh', '  $x = 1', '# $y = 2'))).toEqual(['y=2@plain'])
	})

	test("a closing fence is counted from its container, and matches the opening one's kind and length", () => {
		expect(names(lines('- step', '    ```sh', '    $x = 1', '    ```', '$y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('````', '```', '$x = 1', '````', '$y = 2'))).toEqual(['x=1@block', 'y=2@plain'])
		expect(names(lines('~~~sh', '```', '$x = 1', '~~~', '$y = 2'))).toEqual(['y=2@plain'])
		// A longer run closes it too.
		expect(names(lines('~~~', '$x = 1', '~~~~', '$y = 2'))).toEqual(['x=1@block', 'y=2@plain'])
	})

	test('a fence needs its marker at most three spaces into its container', () => {
		// Four spaces after `> ` make an indented code block holding "```sh"; the next line is a paragraph.
		expect(names(lines('>     ```sh', '> $p = 1'))).toEqual(['p=1@plain'])
		expect(names(lines('```sh', '$x = 1', '    ```', '$y = 2', '```', '$z = 3'))).toEqual(['z=3@plain'])
		// A backtick fence's info can't hold a backtick, so this is no fence.
		expect(names(lines('``` a`b', '$x = 1'))).toEqual(['x=1@plain'])
	})
})

describe('indented code blocks', () => {
	test('four spaces or a tab, where no paragraph goes on', () => {
		expect(names(lines('para', '', '    $x = 1', '', 'after'))).toEqual([])
		expect(names(lines('para', '', '\t$x = 1'))).toEqual([])
		expect(names(lines('# h', '    $x = 1'))).toEqual([])
		expect(names(lines('> para', '>', '>     $x = 1'))).toEqual([])
		// The blank line ends the quote and its list; the next `>` starts a new quote.
		expect(names(lines('> - a', '', '>     $x = 1'))).toEqual([])
		expect(names(lines('- a', '', 'para', '', '    $x = 1'))).toEqual([])
	})

	test("in a list, counted from the item's text", () => {
		expect(names(lines('- item', '', '      $x = 1'))).toEqual([])
		expect(names(lines('- item', '', '    $x = 1'))).toEqual(['x=1@plain'])
	})

	test('going on with a paragraph, an indented line is its text', () => {
		expect(names(lines('para', '    $x = 1'))).toEqual(['x=1@plain'])
	})
})

describe('raw HTML blocks', () => {
	test('<pre> and its kind run to the closing tag, blank lines and all', () => {
		expect(names(lines('<pre>', '$x = 1', '', '$y = 2', '</pre>', '$z = 3'))).toEqual(['z=3@plain'])
		expect(names(lines('<script>', '$x = 1', '</script>'))).toEqual([])
		expect(names(lines('<pre>a</pre>', '$x = 1'))).toEqual(['x=1@plain'])
	})

	test('others run to a blank line, and nothing in them assigns, bold included', () => {
		expect(names(lines('<div>', '$x = 1', '</div>'))).toEqual([])
		expect(names(lines('<div>', '**$x = 1** `$y = 2`', '</div>'))).toEqual([])
		expect(scan(lines('<div>', '**$x + 1 = 3**', '</div>')).equations).toEqual([])
		expect(names(lines('<DIV class="x">', '$x = 1', '', '$y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('<div>$x = 1</div>', '$y = 2'))).toEqual([])
		expect(names(lines('<details>', '<summary>s</summary>', '$x = 1', '</details>', '', '$y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('> <div>', '> $x = 1', '', '$y = 2'))).toEqual(['y=2@plain'])
	})

	test('<?…?>, <!X…> and <![CDATA[…]]> run to their closer, even from the middle of a paragraph', () => {
		expect(names(lines('<?php', '$x = 1;', '?>', '$y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('<!DOCTYPE html', '$x = 1', '>', '$y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('<![CDATA[', '$x = 1', ']]>', '$y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('text', '<?php', '$x = 1;', '?>'))).toEqual([])
		expect(names(lines('text', '<!X', '$x = 1', '>'))).toEqual([])
		expect(names(lines('text', '<![CDATA[', '$x = 1', ']]>'))).toEqual([])
		expect(names(lines('<?php', '$x = 1'))).toEqual([])
		// The rest of the closer's line is raw HTML too: Obsidian shows `**` there as is.
		expect(names('<!-- c --> **$x = 1**')).toEqual([])
		expect(names('<?php ?> **$x = 1**')).toEqual([])
	})

	test('a lone tag starts one, but not in the middle of a paragraph; <div> does', () => {
		expect(names(lines('<span>', '$x = 1'))).toEqual([])
		expect(names(lines('text', '<span>', '$x = 1'))).toEqual(['x=1@plain'])
		expect(names(lines('text', '<div>', '$x = 1'))).toEqual([])
	})
})

describe('comments', () => {
	test('a %% starting a line hides everything up to the next %%, or the whole rest of the note', () => {
		expect(names(lines('%%', '$x = 1'))).toEqual([])
		expect(names(lines('%% note', '$x = 1', 'b %%', '$y = 2'))).toEqual(['y=2@plain'])
		expect(names(lines('text', '%%', '$x = 1'))).toEqual([])
		expect(names(lines('> %%', '> $x = 1', '', '$y = 2'))).toEqual([])
		expect(names(lines('- a', '  %%', '$x = 1'))).toEqual([])
		// Even when a `%%` earlier in a line has no closing `%%` on that line.
		expect(names(lines('a %% b', '%%', '$x = 1'))).toEqual([])
	})

	test('a %% comment closed on its own line goes on with the paragraph', () => {
		// Reading view: `cost <maths>5 {{z}}⏎% c %⏎</maths>y`, so the `$` of `$y` closes maths opened at `$5`,
		// and the `{{z}}` inside it isn't drawn (`Reference.hidden`). A blank line ends the paragraph instead.
		const hidden = (text: string) => scan(text).references.map((r) => !!r.hidden)
		expect(hidden(lines('cost $5 {{z}}', '%% c %%', '$y'))).toEqual([true])
		expect(hidden(lines('cost $5 {{z}}', '', '$y'))).toEqual([false])
		// An assignment line there declares all the same, as Live Preview shows it (see "two assignment lines in a row").
		expect(names(lines('cost $5', '%% c %%', '$x = 1'))).toEqual(['x=1@plain'])
		expect(names(lines('a', '%% c %%', '$x = 1'))).toEqual(['x=1@plain'])
	})

	test('one later in a line closes at the next %%, or is text', () => {
		expect(names(lines('a %%', '$x = 1'))).toEqual(['x=1@plain'])
		// Obsidian shows this `$x = 1`; read as a comment, it assigns less, which is the safe side.
		expect(names(lines('text %% open', '$x = 1', 'close %% text'))).toEqual([])
		expect(names(lines('text %% c', '$x = 1', 'end %%', '', '$y = 2'))).toEqual(['y=2@plain'])
		expect(names('$x = 3 %% why %%')).toEqual([])
		expect(names(lines('```', '%%', '```', '$x = 1'))).toEqual(['x=1@plain'])
	})
})

describe('tables', () => {
	test('a table without outer pipes: header, delimiter row and rows holding a |', () => {
		expect(names(lines('a | b', '--|--', '$x = 1 | 2'))).toEqual([])
		expect(names(lines('$x = 1 | b', '-|-', 'c | d'))).toEqual([])
		expect(names(lines('a | b | c', '--|--', '$x = 1 | 2'))).toEqual([])
		expect(names(lines('> a | b', '> --|--', '> $x = 1 | 2'))).toEqual([])
		expect(names(lines('# h', 'a | b', '--|--', '$x = 1 | 2'))).toEqual([])
		expect(names(lines('- a', '', 'a | b', '--|--', '$x = 1 | 2'))).toEqual([])
		// The delimiter row and rows may leave the header's quote.
		expect(names(lines('> a | b', '--|--', '$x = 1 | 2'))).toEqual([])
	})

	test('it ends at a blank line or a line without a |', () => {
		expect(names(lines('a | b', '--|--', '$x = 1'))).toEqual(['x=1@plain'])
		expect(names(lines('a | b', '--|--', 'c | d', '', '$x = 1'))).toEqual(['x=1@plain'])
	})

	test("it can't interrupt a paragraph, and needs a | in its header and delimiter row", () => {
		expect(names(lines('intro', 'a | b', '--|--', '$x = 1 | 2'))).toEqual(['x=1 | 2@plain'])
		expect(names(lines('a', '--|--', '$x = 1 | 2'))).toEqual(['x=1 | 2@plain'])
		// `---` under a line makes it a heading.
		expect(names(lines('a | b', '---', '$x = 1 | 2'))).toEqual(['x=1 | 2@plain'])
	})

	test('a bold assignment in a cell still assigns', () => {
		expect(names(lines('a | b', '--|--', '**$x = 1** | 2'))).toEqual(['x=1@bold'])
	})
})

describe('two assignment lines in a row both declare, as Live Preview shows them', () => {
	/*
		→ NOTE: unlike the rest of this file, these are a rule and not Reading view's reading. Reading view draws
		  `$a = 1⏎$b = 2` as `<p><span class="math">a = 1⏎</span>b = 2</p>`, and until 2026-12-16 neither line
		  assigned. Notes are written in Live Preview, which reads maths within a line and shows two assignments,
		  and Arthur's rule is that any `$a = 2` line declares: so a plain assignment line's `$` pairs with no `$`
		  on another line, either way (`inlineMathsAndCode`). Where Reading view draws a `{{…}}` is unchanged.
	*/
	test("the second line's $ no longer closes maths opened by the first", () => {
		const both = ['a=1@plain', 'b=2@plain']
		expect(names(lines('$a = 1', '$b = 2'))).toEqual(both)
		expect(names(lines('$a = 1 ', '$b = 2'))).toEqual(both)
		expect(names(lines('$a = 1', '$b = 2', '$c = 3'))).toEqual([...both, 'c=3@plain'])
		expect(names(lines('> $a = 1', '> $b = 2'))).toEqual(both)
		expect(names(lines('> $a = 1', '$b = 2'))).toEqual(both)
		expect(names(lines('- $a = 1', '$b = 2'))).toEqual(both)
		expect(names(lines('- [x] $a = 1', '  $b = 2'))).toEqual(both)
		expect(names(lines('- a', '', '  $a = 1', '  $b = 2'))).toEqual(both)
		expect(names(lines('intro', '$a = 1', '$b = 2'))).toEqual(both)
		expect(names(lines('$a = x', '\\$b = y$'))).toEqual(['a=x@plain', 'b=y$@plain'])
		// A quote's `>` may be indented any amount; a list item's indentation, a lazy line's included, is dropped.
		expect(names(lines('> $a = 1', '        > $b = 2'))).toEqual(both)
		expect(names(lines('- $a = 1', ' $b = 2'))).toEqual(both)
		expect(names(lines('- $a = 1', '\t$b = 2'))).toEqual(both)
		expect(names(lines('-\t$a = 1', '\t$b = 2'))).toEqual(both)
		// A list item numbered other than 1 can't interrupt a paragraph, so it goes on with it.
		expect(names(lines('$a = 1', '2. x$'))).toEqual(['a=1@plain'])
		// Maths on the next line is maths of its own, which asks (Arthur's note, `plain-assignments.test.ts`).
		expect(names(lines('$a = 2', '$a^2+2=$'))).toEqual(['a=2@plain'])
		expect(names(lines('$a = 1', '$E = mc^2$'))).toEqual(['a=1@plain'])
	})

	test("nor does an assignment line's $ close maths opened on an earlier line", () => {
		expect(names(lines('Price is $p', '$b = 2'))).toEqual(['b=2@plain'])
		expect(names(lines('$x + 1', '$b = 2'))).toEqual(['b=2@plain'])
		// A line holding code is prose, not an assignment; the line after it still is one.
		expect(names(lines('$a = 1 `x`', '$b = 2'))).toEqual(['b=2@plain'])
		// A `%%` comment closed on its line is part of the paragraph; the `$` after it isn't the line's start.
		expect(names(lines('%% c %% $x = 1', '$y = 2'))).toEqual(['y=2@plain'])
	})

	test('a {{…}} is still drawn where Reading view draws it', () => {
		// Reading view draws this `{{z}}` inside the formula, so the page's `{{…}}` are paired without it.
		const text = lines('$a = 1 {{z}}', '$b = 2')
		expect(names(text)).toEqual(['a=1 {{z}}@plain', 'b=2@plain'])
		expect(scan(text).references.map((r) => !!r.hidden)).toEqual([true])
		// Its page too: a footnote referred to only inside that formula is listed nowhere, nor is its `{{…}}`.
		const footnote = scan(lines('Rent $500 [^n]', '$rent = 650', '', '[^n]: costs {{y}}'))
		expect(footnote.references.map((r) => [!!r.hidden, r.footnote ?? null])).toEqual([[true, null]])
	})

	test('bold and links on the line before read as Live Preview shows them', () => {
		// Reading view draws `500 **\$x = 3**⏎` as maths; Live Preview shows bold, so it assigns.
		expect(names(lines('Rent $500 **\\$x = 3**', '$rent = 650'))).toEqual(['x=3@bold', 'rent=650@plain'])
		// Live Preview shows a link there, and a statement in its destination is shown nowhere (as `page.ts` reads it).
		// (One literal: the note-syntax differential reads every literal as a note, and its old copy predates that rule.)
		expect(names('Rent $500 [t](**\\$x=3**)\n$rent = 650')).toEqual(['rent=650@plain'])
	})

	test('maths within one line is read as before', () => {
		// `($` closes maths begun by the line's own `$`, so this line still shows as maths and assigns nothing.
		expect(names(lines('$y = ROUND($a, 2)', '$b = 2'))).toEqual(['b=2@plain'])
		// A line that isn't an assignment still pairs its `$` across lines with one that isn't either.
		const text = lines('cost $5', '$y and more')
		expect(scan(text).maths?.map((m) => text.slice(m.from, m.to))).toEqual(['$5\n$'])
	})

	test("lines whose $ can't pair stay assignments", () => {
		expect(names(lines('$a = 1', '\\$b = 2'))).toEqual(['a=1@plain', 'b=2@plain'])
		expect(names(lines('$a = 1', '$5 = 2'))).toEqual(['a=1@plain'])
		expect(names(lines('$a = 1', 'price $b = 2'))).toEqual(['a=1@plain'])
		expect(names(lines('$E = mc^2$', '$b = 2'))).toEqual(['b=2@plain'])
		// A space before the `$` keeps it from closing; Obsidian keeps a going-on line's indentation.
		expect(names(lines('$a = 1', '  $b = 2'))).toEqual(['a=1@plain', 'b=2@plain'])
		expect(names(lines('- $a = 1', '    $b = 2'))).toEqual(['a=1@plain', 'b=2@plain'])
		expect(names(lines('- $a = 1', '\t\t$b = 2'))).toEqual(['a=1@plain', 'b=2@plain'])
		// A `$` inside backticks closes maths begun before them; the line after is left alone.
		expect(names(lines('$a = 1 `$`', '$b = 2'))).toEqual(['b=2@plain'])
	})

	test('a new block starts new maths', () => {
		const apart = ['a=1@plain', 'b=2@plain']
		expect(names(lines('$a = 1', '', '$b = 2'))).toEqual(apart)
		expect(names(lines('- $a = 1', '- $b = 2'))).toEqual(apart)
		expect(names(lines('# $a = 1', '$b = 2'))).toEqual(apart)
		expect(names(lines('> $a = 1', '> > $b = 2'))).toEqual(apart)
		expect(names(lines('$a = 1', '1. $b = 2'))).toEqual(apart)
		expect(names(lines('$a = 1', '***', '$b = 2'))).toEqual(apart)
		expect(names(lines('$a = 1', '%%', 'c', '%%', '$b = 2'))).toEqual(apart)
		expect(names(lines('$a = 1', '$$', 'x', '$$', '$b = 2'))).toEqual(apart)
		expect(names(lines('$a = 1', '<!--', 'c', '-->', '$b = 2'))).toEqual(apart)
	})

	test('a code span across lines is code', () => {
		expect(names(lines('text `a', '$x = 1', 'b` more'))).toEqual([])
		// Six spaces under `- ` go on with the item's paragraph, so the backticks make a code span.
		expect(names(lines('- step', '      ```sh', '      $x = 1', '      ```'))).toEqual([])
	})
})

describe('readBlocks', () => {
	test('a line of 10,000 list markers takes no time', () => {
		const started = performance.now()
		readBlocks(`${'- '.repeat(10000)}x`)
		expect(performance.now() - started).toBeLessThan(300)
	})

	test("a paragraph's lines lose their container, and a going-on line keeps its own indentation", () => {
		const text = lines('> - [ ] $a = 1', '>   $b', '', '- x', '  y', 'z')
		const paragraphs = readBlocks(text).paragraphs.map((p) => p.map((s) => text.slice(s.from, s.to)))
		expect(paragraphs).toEqual([['$a = 1', '$b'], ['x', 'y', 'z']])
	})

	test('frontmatter is code, closed or not, and `...` closes it as YAML allows', () => {
		expect(readBlocks(lines('---', 'a: 1', '---', 'b')).code).toEqual([{ from: 0, to: 12 }])
		expect(readBlocks(lines('---', 'a: 1')).code).toEqual([{ from: 0, to: 8 }])
		expect(names(lines('---', 'a: 1', '...', '$x = 1'))).toEqual(['x=1@plain'])
	})
})
