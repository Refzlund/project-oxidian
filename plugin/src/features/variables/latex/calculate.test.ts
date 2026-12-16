import { describe, expect, test } from 'bun:test'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { evaluateNote, type NoteContext } from '../evaluate'
import type { Resolver } from '../expression'
import { findQuery } from '../query'
import { answerNotice, answerText, answerToWrite } from '../render'
import { scan } from '../scan'
import { answerPlaceAfterMaths, calculateLatex } from './calculate'
import { readLatex } from './read'
import { answerInsertChange } from '../answer-actions'

const context: NoteContext = { external: () => ({ error: 'No such' }), isThisNote: () => false }

/** Each answer of a note, as its value or error, with the LaTeX (or calculation) it answers. */
function answers(note: string): [string, unknown][] {
	return evaluateNote(scan(note), context).answers.map(({ query, result }) => [query.expression, 'value' in result ? result.value : result.error])
}

describe('calculateLatex: the entry point', () => {
	const resolver: Resolver = {
		variable: (name) => (name === 'a' ? { value: 3 } : { error: `$${name} isn't assigned` }),
		reference: () => ({ error: 'No such' })
	}

	test('LaTeX in, a Result out, decimal by default (Math Q5)', () => {
		expect(calculateLatex(String.raw`\frac{1}{2} + \frac{1}{3}`, resolver)).toEqual({ value: 0.8333333333333333 })
		expect(calculateLatex('a^2', resolver)).toEqual({ value: 9 })
		expect(calculateLatex('b', resolver)).toEqual({ error: "$b isn't assigned" })
		expect(calculateLatex(String.raw`\frac{1}{`, resolver)).toEqual({ error: 'A { is never closed' })
	})

	test('an exact answer when asked for, through EXACTLY', () => {
		const result = calculateLatex(String.raw`\operatorname{EXACTLY}\left(\frac{1}{2} + \frac{1}{3}\right)`, resolver)
		expect(result).toMatchObject({ value: { kind: 'exact', num: 5n, den: 6n } })
	})
})

describe('answerPlaceAfterMaths: where the answer goes', () => {
	test('after the = following the maths, and the spaces after it', () => {
		expect(answerPlaceAfterMaths('$x$ =', 3)).toEqual({ equals: 4, answerAt: 5, needsSpace: true })
		expect(answerPlaceAfterMaths('$x$=  ', 3)).toEqual({ equals: 3, answerAt: 6, needsSpace: false })
		expect(answerPlaceAfterMaths('**$x$ =**', 5)).toEqual({ equals: 6, answerAt: 7, needsSpace: true })
		expect(answerPlaceAfterMaths('| $x$ = |', 5)).toEqual({ equals: 6, answerAt: 8, needsSpace: false })
		expect(answerPlaceAfterMaths('$x$ =\r\nnext', 3)).toEqual({ equals: 4, answerAt: 5, needsSpace: true })
	})

	test('nowhere when no = follows, or an answer is already written after it', () => {
		expect(answerPlaceAfterMaths('$x$', 3)).toBeNull()
		expect(answerPlaceAfterMaths('$x$ is 3 =', 3)).toBeNull()
		expect(answerPlaceAfterMaths('$x$ = 0.5', 3)).toBeNull()
		expect(answerPlaceAfterMaths('$x$ == 3', 3)).toBeNull()
		expect(answerPlaceAfterMaths('$x$ =>', 3)).toBeNull()
		// The `=` must be on the maths' own line.
		expect(answerPlaceAfterMaths('$x$\n=', 3)).toBeNull()
	})
})

describe('maths regions in a note ask for their answers', () => {
	test("the task's examples, with variables assigned above", () => {
		const note = ['**$a = 3** and **$b = 4**', '$\\frac{1}{2} + \\frac{1}{3}$ =', 'Hypotenuse: $\\sqrt{a^2 + b^2}$ =', '$$\\binom{5}{2}$$ ='].join('\n')
		expect(answers(note)).toEqual([
			['\\frac{1}{2} + \\frac{1}{3}', 0.8333333333333333],
			['\\sqrt{a^2 + b^2}', 5],
			['\\binom{5}{2}', 10]
		])
	})

	test('a variable assigned below the formula is not yet assigned there', () => {
		expect(answers('$2a$ =\n**$a = 3**')).toEqual([['2a', '$a is not assigned above this line']])
	})

	test('the query covers the maths and its =, with the answer after it', () => {
		const [query] = scan('Area: $\\pi r^2$ =').queries
		expect(query).toEqual({ expression: '\\pi r^2', start: 6, end: 17, answerAt: 17, needsSpace: true, latex: 'inline' })
		const [display] = scan('$$\n\\frac{3}{4}\n$$ =').queries
		expect(display).toMatchObject({ expression: '\n\\frac{3}{4}\n', start: 0, latex: 'display' })
	})

	test('in bold, a table cell and a list', () => {
		expect(answers('**$\\frac{3}{4}$ =**')).toEqual([['\\frac{3}{4}', 0.75]])
		expect(answers('| Formula |\n| --- |\n| $2^3$ = |')).toEqual([['2^3', 8]])
		expect(answers('- $2^3$ =')).toEqual([['2^3', 8]])
	})

	test('in a callout or quote, the quote markers of later lines are no part of the maths', () => {
		expect(answers('> [!note]\n> $$\n> \\frac12\n> $$ =')).toEqual([['\n\\frac12\n', 0.5]])
		expect(answers('> $\\frac12 +\n> \\frac12$ =')).toEqual([['\\frac12 +\n\\frac12', 1]])
	})

	test('no answer where one is written, in code, in a comment, or for empty maths', () => {
		expect(answers('$\\frac12$ = 0.5')).toEqual([])
		expect(answers('`$\\frac12$ =`')).toEqual([])
		expect(answers('```\n$\\frac12$ =\n```')).toEqual([])
		expect(answers('%% $\\frac12$ = %%')).toEqual([])
		expect(answers('$$ $$ =')).toEqual([])
		// `\\$$` is an escaped `$` and another, no maths.
		expect(answers('\\$$2$$ =')).toEqual([])
	})

	test('plain calculations around maths keep their answers, and maths never takes theirs', () => {
		// `$a+$` is maths to Obsidian, but no `=` follows it: the line stays the calculation it was.
		expect(answers('**$a = 3** **$b = 4**\n$a+$b =')).toEqual([['$a+$b', 7]])
		expect(answers('**$a = 3**\n$a$ and $a * 2 =')).toEqual([['$a * 2', 6]])
		expect(answers('2 + 2 = 4 and $x$')).toEqual([])
	})

	test('no plain calculation ever ends at the = maths asks with: before it comes the closing $, never note maths', () => {
		// The premise that lets the scanner add maths' queries without taking any calculation's `=` away.
		for (const line of ['$x$ =', '3 + $x$ =', '$a * 2$ =', '$$2$$ =', '$2 + $x$ =', '**$a = 3** $a$ =']) expect(findQuery(line)).toBeNull()
		// Only a calculation holding the maths as a value takes that `=`, and then the maths asks nothing by itself.
		const note = '**$x = 5**\n3 + $x$ ='
		expect(scan(note).queries.filter((q) => q.end === note.length)).toHaveLength(1)
		expect(answers(note)).toEqual([['3 + $x$', 8]])
	})

	test('maths inside a comment running over lines asks for nothing', () => {
		expect(answers('Text %% $\\frac12$ =\nmore %%')).toEqual([])
	})
})

describe('maths regions in a drawing text box', () => {
	test('ask for their answers as in the note, with the note’s variables', () => {
		const box: BoxElement = { id: 'a', type: 'text', x: 0, y: 0, w: 100, h: 20, text: '$\\frac{a}{2}$ =' }
		const note = `**$a = 3**\n\n${drawingBlock({ version: 1, elements: [box] })}\n`
		const noteScan = scan(note)
		const values = drawingValues(noteScan.drawings![0], evaluateNote(noteScan, context))
		expect(values.answers.get('a')?.map((a) => a.result)).toEqual([{ value: 1.5 }])
	})
})

/** A note's text with its last answer written in, through the change Tab, a click and the answer menu all make. */
function written(note: string): string {
	const answer = evaluateNote(scan(note), context).answers.at(-1)!
	const { from, to, insert } = answerInsertChange(answer, { text: note, query: answer.query, inCode: false }, false)!
	return note.slice(0, from) + insert + note.slice(to)
}

/** What shows in a failed answer's place (`answerNotice`), for each answer of a note. */
function notices(note: string): (string | null)[] {
	return evaluateNote(scan(note), context).answers.map(answerNotice)
}

describe('a trailing = inside the formula asks for the answer', () => {
	test('$1/2=$ and $\\frac12=$ answer as $\\frac12$ = does, after the closing $', () => {
		expect(answers('$1/2=$')).toEqual([['1/2', 0.5]])
		expect(answers('$\\frac12=$')).toEqual([['\\frac12', 0.5]])
		expect(answers('$\\frac12 =$')).toEqual([['\\frac12', 0.5]])
		expect(answers('$$\\frac12=$$')).toEqual([['\\frac12', 0.5]])
		expect(answers('**$a = 3**\n$a^2=$')).toEqual([['a^2', 9]])
		expect(scan('$\\frac12=$').queries).toEqual([
			{ expression: '\\frac12', start: 0, end: 10, answerAt: 10, needsSpace: true, latex: 'inline', equalsInMaths: { from: 8, to: 9 } }
		])
		// In bold, the answer goes before the closing marker, as for `$x$ =`.
		expect(scan('**$\\frac12=$**').queries[0]).toMatchObject({ end: 12, answerAt: 12, needsSpace: true })
	})

	test('writing the answer moves the = out: the note holds $\\frac12$ = 0.5', () => {
		expect(written('$\\frac12=$')).toBe('$\\frac12$ = 0.5')
		expect(written('$1/2 =$ ')).toBe('$1/2$ = 0.5')
		expect(written('$\\frac12$ =')).toBe('$\\frac12$ = 0.5')
		expect(written('2 + 2 =')).toBe('2 + 2 = 4')
		// Written, it asks for nothing more.
		expect(answers(written('$\\frac12=$'))).toEqual([])
	})

	test('after a calculation it asks for the whole calculation, as the editor’s paired $ leaves it', () => {
		expect(answers('1 + $\\frac12=$')).toEqual([['1 + $\\frac12=$', 1.5]])
		expect(answers('$\\frac12$ + $\\frac14=$')).toEqual([['$\\frac12$ + $\\frac14=$', 0.75]])
		// `\cdot` outside maths is prose, so only the formula asks, as after `Half:`.
		expect(answers('2 \\cdot $\\frac12=$')).toEqual([['\\frac12', 0.5]])
		expect(answers('2 * $\\frac12 =$ ')).toEqual([['2 * $\\frac12 =$', 1]])
		expect(written('1 + $\\frac12=$')).toBe('1 + $\\frac12$ = 1.5')
		// Typeset text there too: no marker.
		expect(notices('1 + $f(x)=$')).toEqual([null])
	})

	test('only an = that is the last character counts: $E=mc^2$ and comparisons stay text', () => {
		for (const note of ['$E=mc^2$', '$x==$', '$x<=$', '$x\\ge=$', '$a:=$', '$=$', '$\\frac12=$ and more', '$\\frac12=$ = 0.5', '`$\\frac12=$`']) {
			expect([note, answers(note)]).toEqual([note, []])
		}
	})

	test('a formula that doesn’t calculate is typeset text: no answer and no marker', () => {
		expect(notices('$f(x)=$')).toEqual([null])
		expect(notices('**$x = 2**\n$f(x)=$')).toEqual([null])
		expect(notices('$\\frac{1}{=$')).toEqual([null])
		expect(notices('$a^2+b^2=$')).toEqual([null])
		// Its letters assigned, a real failure says why.
		expect(notices('**$a = 0**\n$1/a=$')).toEqual([' ?'])
		expect(notices('$1/0=$')).toEqual([' ?'])
	})
})

describe('a full-size fraction, \\dfrac, as typing `/` makes it by default', () => {
	/** Each note, with its `\frac` written `\dfrac` (the whole command only: `\tfrac` and `\frac` both stay). */
	const full = (note: string) => note.replace(/\\frac(?![a-zA-Z])/g, '\\dfrac')

	test('calculates exactly as \\frac does: plain, as MathLive writes it, mixed, EXACTLY, units and powers', () => {
		const notes = [
			'$\\frac12$ =',
			'$\\frac{1}{2} + \\frac{1}{3}$ =',
			'$\\frac{1}{2+x}$ =',
			'$1\\frac12$ =',
			'$1\\frac{1}{2}$ =',
			'$-2\\frac{3}{4}$ =',
			'$2\\frac{x}{3}$ =',
			'$\\frac12=$',
			'$\\operatorname{EXACTLY}\\left(\\frac{1}{2} + \\frac{1}{3}\\right)$ =',
			'$\\operatorname{EXACTLY}(1\\frac12 + \\frac13)$ =',
			'EXACTLY($\\frac12*\\frac13$) =',
			'$100\\,\\frac{\\mathrm{km}}{\\mathrm{h}} \\to \\frac{\\mathrm{m}}{\\mathrm{s}}$ =',
			'$x^{\\frac12}$ ='
		].map((note) => `**$x = 4**\n${note}`)
		for (const note of notes) {
			const fullSize = full(note)
			// (Each note really holds a \dfrac, and its answer is no error.)
			expect([note, fullSize.includes('\\dfrac'), answers(fullSize).some(([, value]) => typeof value === 'string')]).toEqual([note, true, false])
			expect([note, answers(fullSize).map(([, value]) => value)]).toEqual([note, answers(note).map(([, value]) => value)])
		}
		// A derivative written with it is the derivative (worked out by the maths engine, which no test here runs).
		expect(readLatex(full('\\frac{d}{dx} x^3'))).toMatchObject({ node: { type: 'call', name: 'D', args: [{ op: '^' }, { name: 'x' }] } })
	})

	test('its values: a half, one and a half, and exact sixths', () => {
		expect(answers('$\\dfrac12$ =')).toEqual([['\\dfrac12', 0.5]])
		expect(answers('$1\\dfrac{1}{2}$ =')).toEqual([['1\\dfrac{1}{2}', 1.5]])
		expect(answers('$1\\dfrac12$ =')).toEqual([['1\\dfrac12', 1.5]])
		const [[, exact]] = answers('$\\operatorname{EXACTLY}(1\\dfrac12 + \\dfrac13)$ =')
		expect(exact).toMatchObject({ kind: 'exact', num: 11n, den: 6n })
	})
})

describe('a formula inside a calculation is the value it works out to', () => {
	test('EXACTLY($\\frac12*\\frac13$) = is 1/6 exact, and $\\frac12$ + 1 = is 1.5', () => {
		const [[, sixth]] = answers('EXACTLY($\\frac12*\\frac13$) =')
		expect(sixth).toMatchObject({ kind: 'exact', num: 1n, den: 6n })
		expect(answers('$\\frac12$ + 1 =')).toEqual([['$\\frac12$ + 1', 1.5]])
		expect(answers('Total: 2 * $\\sqrt{9}$ - $1/2$ =')).toEqual([['2 * $\\sqrt{9}$ - $1/2$', 5.5]])
		expect(answers('**$x = 5**\n3 + $x$ =')).toEqual([['3 + $x$', 8]])
		expect(answers('**$a = 3**\n$\\frac12$ + $a =')).toEqual([['$\\frac12$ + $a', 3.5]])
		expect(scan('$\\frac12$ + 1 =').queries).toEqual([
			{ expression: '$\\frac12$ + 1', start: 0, end: 15, answerAt: 15, needsSpace: true, maths: [{ from: 0, to: 9, latex: '\\frac12', display: false }] }
		])
	})

	test('a variable $a Obsidian reads as maths is still the variable', () => {
		// `$a+$` is maths to Obsidian, but the `$` after it is the variable's: the line stays the calculation it was.
		expect(answers('**$a = 3** **$b = 4**\n$a+$b =')).toEqual([['$a+$b', 7]])
		expect(answers('**$a = 3**\n$a$ and $a * 2 =')).toEqual([['$a * 2', 6]])
		// Right after an assignment's `=` the formula is read into the calculation, and the variable takes its answer.
		expect(answers('**$r = $\\frac12$ + 1 =**')).toEqual([['$\\frac12$ + 1', 1.5]])
		// A formula's stand-in never runs into a name written straight after it, which would read as another variable.
		expect(answers('**$b = 3**\n$\\frac12$b + 1 =')).toEqual([])
	})

	test('a formula in the calculation that can’t be read is its error, and the calculation shows why', () => {
		expect(answers('$\\frac{1}{$ + 1 =')).toEqual([['$\\frac{1}{$ + 1', 'A { is never closed']])
		expect(notices('$\\frac{1}{$ + 1 =')).toEqual([' ?'])
	})
})

describe('a calculation that asked and failed shows why, quietly', () => {
	test('a muted ? in the answer’s place, its reason on hover, never written', () => {
		const [answer] = evaluateNote(scan('2 * $E ='), context).answers
		expect(answerNotice(answer)).toBe(' ?')
		expect(answer.result).toEqual({ error: '$E is not assigned above this line', code: '#NAME?' })
		expect(answerText(answer)).toBeNull()
		expect(answerToWrite(answer, '', '', false)).toBeNull()
		expect(notices('$E$ =')).toEqual([' ?'])
		expect(notices('$\\frac{1}{$ =')).toEqual([' ?'])
		expect(notices('$E$=')).toEqual([' ?'])
	})

	test('a calculation going on from a time without its zone, or a ratio, is marked with how to write it', () => {
		expect(notices('12:30 + 1 =')).toEqual([' ?'])
		expect(answers('12:30 + 1 =')).toEqual([['12:30 + 1', 'A time needs its zone to calculate: write 12:30 CET, as in 12:30 CET + 1 hour']])
		expect(notices('Ratio 3:4 + 1 =')).toEqual([' ?'])
		// A sentence with a time in it answers what follows; one asking nothing is quiet.
		expect(answers('At 12:30 the total was 2 + 2 =')).toEqual([['2 + 2', 4]])
		expect(notices('At 12:30 the total was 2 + 2 =')).toEqual([null])
		expect(answers('Meet at 12:30 tomorrow')).toEqual([])
		expect(answers('Lunch 12:30 - bring food =')).toEqual([])
	})

	test('no marker for prose ending in =, a = formula (its text is marked), an answer, or one written', () => {
		expect(notices('The meeting is at noon =')).toEqual([])
		expect(notices('Is this right? =')).toEqual([])
		expect(notices('=SUM(1, "a") =')).toEqual([null])
		expect(notices('2 + 2 =')).toEqual([null])
		expect(notices('$\\frac12$ = 0.5')).toEqual([])
	})

	test('no marker while an answer is still being worked out', () => {
		const answer = { query: scan('1 + 1 =').queries[0], result: { error: 'Working', job: { key: 'k', state: 'working', quiet: false } } }
		expect(answerNotice(answer as never)).toBeNull()
	})
})

describe('an assignment whose value is a formula asking for its answer takes that answer', () => {
	/** `$r`'s value at the note's end, and every answer the note shows. */
	function assigned(note: string): { r: unknown; shown: [string, unknown][] } {
		const evaluation = evaluateNote(scan(note), context)
		const r = evaluation.valueAt('r', note.length)
		return { r: 'value' in r ? r.value : r.error, shown: answers(note) }
	}

	test('as **$r = 1/2 =** does: the line shows 0.5 and $r is 0.5', () => {
		// The premise: what a plain calculation does, which the formula forms must match.
		expect(assigned('**$r = 1/2 =**')).toEqual({ r: 0.5, shown: [['1/2', 0.5]] })
		expect(assigned('**$r = $\\frac12$ =**')).toEqual({ r: 0.5, shown: [['\\frac12', 0.5]] })
		expect(assigned('**$r = $\\frac12=$**')).toEqual({ r: 0.5, shown: [['\\frac12', 0.5]] })
		expect(assigned('$r = $\\frac12$ =')).toEqual({ r: 0.5, shown: [['\\frac12', 0.5]] })
		expect(assigned('**$r = 1 + $\\frac12=$**')).toEqual({ r: 1.5, shown: [['1 + $\\frac12=$', 1.5]] })
	})

	test('later lines read the value, and it is worked out with what is assigned above', () => {
		expect(answers('**$r = $\\frac12$ =**\n$r * 4 =')).toEqual([['\\frac12', 0.5], ['$r * 4', 2]])
		expect(answers('**$a = 3**\n**$r = $a^2=$**\n$r + 1 =')).toEqual([['a^2', 9], ['$r + 1', 10]])
	})

	test('it keeps the value once the answer is written after it, as **$r = 1/2 = 0.5** does', () => {
		expect(assigned('**$r = 1/2 = 0.5**').r).toBe(0.5)
		expect(assigned(written('**$r = $\\frac12$ =**'))).toEqual({ r: 0.5, shown: [] })
		expect(written('**$r = $\\frac12=$**')).toBe('**$r = $\\frac12$ = 0.5**')
		expect(assigned('**$r = $\\frac12$ = 0.5**').r).toBe(0.5)
		expect(assigned('**$r = 1 + $\\frac12$ = 1.5**').r).toBe(1.5)
	})

	test('a formula without the asking =, or followed by words, stays the text it was, as before', () => {
		expect(assigned('**$r = $\\frac12$**').r).toBe('$\\frac12$')
		expect(assigned('**$r = $\\alpha$ = angle**').r).toBe('$\\alpha$ = angle')
		expect(assigned('**$r = 2 * $\\frac12$ = see below**').r).toBe('2 * $\\frac12$ = see below')
	})
})

describe('percentages and dates read as in a calculation (One maths language, rules 3, 4 and 9)', () => {
	test('a trailing percentage adds a share only where its \\% ends the formula, brackets aside', () => {
		expect(answers('$150 + 20\\%$ =')).toEqual([['150 + 20\\%', 180]])
		expect(answers('$(150 + 20\\%)$ =')).toEqual([['(150 + 20\\%)', 150.2]])
		expect(answers('$\\left(150 + 20\\%\\right)$ =')).toEqual([['\\left(150 + 20\\%\\right)', 150.2]])
		expect(answers('$\\operatorname{EXACTLY}(150 + 20\\%)$ =')[0][1]).toMatchObject({ kind: 'exact', num: 180n, den: 1n })
		expect(answers('$170 < 150 + 20\\%$ =')).toEqual([['170 < 150 + 20\\%', true]])
	})

	test('a value right after \\% is refused naming MOD; \\text{ of } takes a percentage of what follows', () => {
		expect(answers('$10\\%3$ =')).toEqual([['10\\%3', '% is a percentage (50% is 0.5). For the remainder, write MOD(10, 3)']])
		expect(answers('**$a = 3**\n$50\\% a$ =')).toEqual([['50\\% a', '% is a percentage (50% is 0.5). For the remainder, write MOD(50, a)']])
		expect(answers('$20\\% \\text{ of } 150 + 5$ =')).toEqual([['20\\% \\text{ of } 150 + 5', 35]])
	})

	test('an ISO date is a date, not a subtraction', () => {
		expect(answers('$2026-12-24 - 2026-12-01$ =')).toEqual([['2026-12-24 - 2026-12-01', 23]])
		expect(answers('$2026-12-24 + 1$ =')[0][1]).toMatchObject({ kind: 'date', serial: 46381 })
		// Not a real day: the numbers it was.
		expect(answers('$2026-13-24$ =')).toEqual([['2026-13-24', 1989]])
	})
})

describe('a function written in lower case', () => {
	test('as italic letters it is letters, each a variable: refused with how to write the function', () => {
		const reason = (name: string) => `${name} is letters in maths, each a variable: write ${name.toUpperCase()} in capitals, or \\operatorname{${name}}, for the function`
		expect(answers('$solve(x^2=4, x)$ =')).toEqual([['solve(x^2=4, x)', reason('solve')]])
		expect(answers('$round(2.5)$ =')).toEqual([['round(2.5)', reason('round')]])
		expect(answers('$Round(2.5)$ =')).toEqual([['Round(2.5)', reason('Round')]])
		// Letters that spell no function, a single letter, and the function names LaTeX writes plain stay as they were.
		expect(answers('**$a = 2**\n**$b = 3**\n$ab(2)$ =')).toEqual([['ab(2)', 12]])
		expect(answers('**$x = 2**\n$x(1+1)$ =')).toEqual([['x(1+1)', 4]])
		expect(answers('$sin(0)$ =')).toEqual([['sin(0)', 0]])
	})

	test('upright, in any case, it is the function, as \\operatorname{round} is', () => {
		expect(answers('$\\mathrm{round}(2.5)$ =')).toEqual([['\\mathrm{round}(2.5)', 3]])
		expect(answers('$\\text{Round}(2.5)$ =')).toEqual([['\\text{Round}(2.5)', 3]])
		expect(answers('$\\mathrm{ROUND}(2.5)$ =')).toEqual([['\\mathrm{ROUND}(2.5)', 3]])
		// Not before its bracket, an upright word is still no maths.
		expect(answers('$\\mathrm{round} 2.5$ =')[0][1]).toBe("\\mathrm{round} isn't maths")
	})
})
