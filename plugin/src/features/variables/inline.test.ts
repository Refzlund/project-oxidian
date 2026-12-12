import { describe, expect, test } from 'bun:test'
import { inlineSpans, lineCodeSpans, wholeMaths } from './inline'

/** The pattern `lineCodeSpans` replaces (cubic in a run of backticks): it must find exactly the same spans. */
const pattern = /(`+)((?:(?!\1)[^\n])+?)\1/g
const byPattern = (text: string) => [...text.matchAll(pattern)].map((m) => ({ from: m.index, to: m.index + m[0].length, content: m[2] }))

describe('lineCodeSpans', () => {
	test('finds what the old pattern found, including its odd cases', () => {
		const cases = ['`$a = 1`', 'a ``b`c`` d', '`a ``  ` `', ' ``a` `\n` `a', '```\na ```a`\n', '````x``', '`a\nb`', '``']
		for (const text of cases) expect(lineCodeSpans(text)).toEqual(byPattern(text))
	})

	test('on many random lines of backticks, spaces and line breaks', () => {
		// A fixed seed, so a failure reproduces.
		let seed = 12345
		const random = () => {
			seed = (seed * 1103515245 + 12345) % 2147483648
			return seed / 2147483648
		}
		const alphabet = '```` a\n$'
		for (let n = 0; n < 5000; n++) {
			let text = ''
			const length = 1 + Math.floor(random() * 20)
			for (let i = 0; i < length; i++) text += alphabet[Math.floor(random() * alphabet.length)]
			expect(lineCodeSpans(text)).toEqual(byPattern(text))
		}
	})

	test('a long run of backticks takes no time', () => {
		const started = performance.now()
		lineCodeSpans(`${'`'.repeat(5000)}a`)
		expect(performance.now() - started).toBeLessThan(200)
	})
})

describe('inlineSpans', () => {
	test('maths, and code spans closed by a run of the same length', () => {
		const text = '$a$ `b `` c` d'
		expect(inlineSpans(text).map((s) => text.slice(s.from, s.to))).toEqual(['$a$', '`b `` c`'])
	})
})

describe('inlineSpans and bold or italics, as measured in Obsidian', () => {
	const maths = (text: string) => inlineSpans(text).map((s) => text.slice(s.from, s.to))

	test('maths never runs past the end of bold or italics opened before its $', () => {
		// `<strong>x $a = 1</strong> <code>$b</code>`, `*<em>$a = 1</em> <code>$b</code>`
		expect(maths('**x $a = 1** `$b`')).toEqual(['`$b`'])
		expect(maths('**$a = 1* `$b`')).toEqual(['`$b`'])
		expect(maths('__$a = 1__ `$b`')).toEqual(['`$b`'])
		expect(maths('**$a = 1** and **$b = 2**')).toEqual([])
	})

	test('it runs across bold opened inside it, or closed after it, or a ** that opens nothing', () => {
		// `<strong><maths>a = 1 `</maths>b` </strong>`, `x <maths>a = 1** `</maths>b``
		expect(maths('**$a = 1 `$b` **')).toEqual(['$a = 1 `$'])
		expect(maths('x $a = 1** `$b`')).toEqual(['$a = 1** `$'])
		expect(maths('see $y + **\\$x = 3**$')).toEqual(['$y + **\\$x = 3**$'])
		// `_` inside a word is no italics.
		expect(maths('snake_case $a_b = 1$ c')).toEqual(['$a_b = 1$'])
	})

	test('a run closes bold or italics only as CommonMark’s run lengths allow (the rule of 3)', () => {
		// `<strong>Area <maths>w*h</maths></strong>`: a `*` that can open and close closes no `**` (2 + 1 = 3).
		expect(maths('**Area $w*h$**')).toEqual(['$w*h$'])
		expect(maths('**x $a*b$ y**')).toEqual(['$a*b$'])
		// But it closes a `*`, and `**` closes `**`: `<em>a $x</em>y$ b*`, `<strong>a $x</strong>y$ b**`.
		expect(maths('*a $x*y$ b*')).toEqual([])
		expect(maths('**a $x**y$ b**')).toEqual([])
		// `<em>draft text $x</em>{1}$ more_`: the `_` before `{` closes the italics, so no maths opens.
		expect(maths('_draft text $x_{1}$ more_')).toEqual([])
	})

	test('spaced runs open and close too, as Reading view shows them (see emphasis-measurements.md)', () => {
		// `<strong> x $a = 1 </strong> <code>$b</code>`, `x <em> a $b = 1 </em> <code>$c</code>`
		expect(maths('** x $a = 1 ** `$b`')).toEqual(['`$b`'])
		expect(maths('x * a $b = 1 * `$c`')).toEqual(['`$c`'])
		// `<strong> Area <maths>w*h</maths> </strong>`: the rule of 3 still holds.
		expect(maths('** Area $w*h$ **')).toEqual(['$w*h$'])
	})
})

describe('wholeMaths', () => {
	test('the LaTeX of text that is one formula, as a note reads it', () => {
		expect(wholeMaths('$\\frac12$')).toBe('\\frac12')
		expect(wholeMaths('$$x^2$$')).toBe('x^2')
		expect(wholeMaths('$\\$budget$')).toBe('\\$budget')
		expect(wholeMaths('$$')).toBeNull()
		expect(wholeMaths('$x$ $y$')).toBeNull()
		expect(wholeMaths('$$a$$ $$b$$')).toBeNull()
		// A `$` before a space, or before a digit, doesn't close maths in a note.
		expect(wholeMaths('$x $')).toBeNull()
		expect(wholeMaths('$x$5$')).toBeNull()
		expect(wholeMaths('x$')).toBeNull()
	})
})
