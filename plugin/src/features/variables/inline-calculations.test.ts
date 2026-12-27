import { describe, expect, test } from 'bun:test'
import { drawingBlock } from '../drawings/format'
import { calculationOptionsError } from './brace'
import { evaluateNote, type Evaluation, type NoteContext } from './evaluate'
import { evaluate, parseExpression, type Resolver } from './expression'
import { scan, type Reference, type Scan } from './scan'
import { evaluateFormula } from './spreadsheet-functions'

/*
	Notes here are written as auto-escape types them (`{{\$x = 3}}`, `**\$a = 1**`): with a plain `$`,
	Obsidian reads `$…$` across them as maths, which assigns nothing (see the maths cases below).
*/

/** Another note, Budget, whose cells A4:A6 hold 4, 5 and 6 (`{{Budget:A4:A6}}` and `Budget:A4:A6` alike). */
const context: NoteContext = {
	external: (target) => {
		if (target.note === 'Budget' && target.kind === 'property' && target.cells) return { value: [[4], [5], [6]] }
		return { error: `No ${target.name}` }
	},
	isThisNote: () => false
}

const run = (text: string): { scan: Scan; evaluation: Evaluation } => {
	const s = scan(text)
	return { scan: s, evaluation: evaluateNote(s, context) }
}

/** What each `{{…}}` in the note shows, in order: its value, or its error. */
const shown = (text: string) => {
	const { scan: s, evaluation } = run(text)
	return s.references.map((r: Reference) => {
		const result = evaluation.resolve(r.target, r.start)
		return 'value' in result ? result.value : { error: result.error }
	})
}

describe('{{=…}} shows a formula’s value', () => {
	test('by the formula rules: % is percent, & joins, comparisons, functions', () => {
		expect(shown('{{=SUM(1, 2)}} {{=10%}} {{="a" & "b"}} {{=2 > 1}} {{=ROUND(2.567, 1)}}')).toEqual([3, 0.1, 'ab', true, 2.6])
	})

	test('reads the variables assigned above it, the latest one', () => {
		expect(shown('**\\$a = 1**\n{{=\\$a + 1}}\n**\\$a = 10**\n{{=\\$a + 1}}')).toEqual([2, 11])
	})

	test('an error is shown as one, with the reason', () => {
		expect(shown('{{=1/0}}')).toEqual([{ error: expect.any(String) }])
		expect(shown('{{=\\$nothing + 1}}')).toEqual([{ error: '$nothing is not assigned above this line' }])
	})

	test('it is no assignment and no calculation of its own', () => {
		const { scan: s } = run('{{=SUM(1, 2)}}')
		expect(s.assignments).toEqual([])
		expect(s.queries).toEqual([])
	})
})

describe('{{$x = …}} assigns and shows the value', () => {
	test('it is an assignment at its place, seen below it and saved', () => {
		const note = '{{\\$t}}\n{{\\$t = 2 + 3}}\n{{\\$t}}'
		expect(run(note).scan.assignments).toEqual([{ name: 't', expression: '2 + 3', start: 8, end: 23, source: 'brace' }])
		expect(shown(note)).toEqual([{ error: '$t is not assigned above this line' }, 5, 5])
		expect(run(note).evaluation.finalValues.get('t')).toEqual({ value: 5 })
	})

	test('the latest assignment above wins, and its own value reads the one before it', () => {
		const note = '**\\$t = 1**\n{{\\$t = \\$t + 1}}\n{{\\$t}}\n{{\\$t = \\$t * 10}}\n{{\\$t}}'
		expect(shown(note)).toEqual([2, 2, 20, 20])
		expect(run(note).evaluation.finalValues.get('t')).toEqual({ value: 20 })
	})

	test('by the formula rules, as {{=…}} and spreadsheet cells: % is percent, & joins, words are errors', () => {
		expect(shown('{{\\$t = 10%}} {{\\$s = "a" & "b"}} {{\\$c = 2 > 1}}')).toEqual([0.1, 'ab', true])
		expect(shown('{{\\$who = Arthur}}')).toEqual([{ error: expect.any(String) }])
		expect(run('{{\\$t = 10%}}').evaluation.finalValues.get('t')).toEqual({ value: 0.1 })
	})

	test('bold and plain assignments read as everything else: `%` between operands names MOD (rule 3)', () => {
		const { evaluation } = run('**\\$r = 10 % 4**\n\n$p = 10 % 3\n\n**\\$q = 10%**')
		expect(evaluation.finalValues.get('r')).toEqual({ error: '% is a percentage (50% is 0.5). For the remainder, write MOD(10, 4)', code: '#ERROR!' })
		expect(evaluation.finalValues.get('p')).toEqual({ error: '% is a percentage (50% is 0.5). For the remainder, write MOD(10, 3)', code: '#ERROR!' })
		expect(evaluation.finalValues.get('q')).toEqual({ value: 0.1 })
	})

	test('a trailing = means nothing more: the value is shown, as without it', () => {
		const { scan: s } = run('{{\\$x = 3 =}}')
		expect(s.assignments.map((a) => a.expression)).toEqual(['3'])
		expect(s.queries).toEqual([])
		expect(shown('{{\\$x = 3 =}}')).toEqual([3])
	})

	test('a formula-shaped = inside it starts no formula of its own', () => {
		const { scan: s } = run('{{\\$x =SUM(1, 2)}}')
		expect(s.queries).toEqual([])
		expect(shown('{{\\$x =SUM(1, 2)}}')).toEqual([3])
		// Read alone, `=SUM(1, 2) = 3}}` is a formula with its answer written after it.
		expect(run('{{\\$x =SUM(1, 2) = 3}}').scan.queries).toEqual([])
	})

	test('$x == and $x => are not assignments', () => {
		const { scan: s } = run('{{\\$x == 3}} {{\\$x => 3}}')
		expect(s.assignments).toEqual([])
		expect(s.references).toEqual([])
	})
})

describe('a | in a calculation', () => {
	test('is an error, and the assignment assigns nothing', () => {
		const note = '{{\\$x = 3|0.00}} {{=1|x}} {{\\$x}}'
		const { scan: s, evaluation } = run(note)
		expect(s.assignments).toEqual([])
		expect(evaluation.finalValues.has('x')).toBe(false)
		expect(shown(note)).toEqual([{ error: calculationOptionsError }, { error: calculationOptionsError }, { error: expect.any(String) }])
	})

	test('inside a string or a nested reference it is fine', () => {
		expect(shown('{{\\$x = "a|b"}} {{=LEN("|")}}')).toEqual(['a|b', 1])
		expect(run('{{\\$x = "a|b"}}').scan.assignments).toHaveLength(1)
	})
})

describe('references inside', () => {
	test('a nested {{…}} in a formula or an assignment', () => {
		expect(shown('{{=SUM({{Budget:A4:A6}})}}')).toEqual([15])
		expect(shown('{{\\$t = SUM({{Budget:A4:A6}})}} {{\\$t}}')).toEqual([15, 15])
	})

	test('a range without braces, in both', () => {
		expect(shown('{{=SUM(Budget:A4:A6)}} {{\\$t = SUM(Budget:A4:A6)}}')).toEqual([15, 15])
	})

	test('a calculation inside note maths, a formula and a calculation ending in =', () => {
		const { scan: s, evaluation } = run('**\\$y = {{=1 + 2}} * 2**\n=SUM({{\\$z = 4}}, 1)\n{{=\\$y}} + 1 =')
		expect(evaluation.finalValues.get('y')).toEqual({ value: 6 })
		expect(evaluation.finalValues.get('z')).toEqual({ value: 4 })
		expect(s.queries.map((q) => q.expression)).toEqual(['=SUM({{\\$z = 4}}, 1)', '{{=\\$y}} + 1'])
		expect(evaluation.answers.map((a) => a.result)).toEqual([{ value: 5 }, { value: 7 }])
	})
})

describe('a calculation inside maths goes to the resolver’s calculation, never its reference', () => {
	const resolver = (calculation?: Resolver['calculation']): Resolver => ({
		variable: () => ({ error: 'no variables' }),
		reference: () => ({ error: 'a reference was asked for' }),
		...(calculation ? { calculation } : {})
	})
	const three: Resolver['calculation'] = () => ({ value: 3 })

	test('in note maths and in a formula', () => {
		expect(evaluate(parseExpression('{{=1 + 2}} * 2'), resolver(three))).toEqual({ value: 6 })
		expect(evaluateFormula('={{$x = 1 + 2}} * 2', resolver(three))).toEqual({ value: 6 })
	})

	test('a resolver with no place in a note (a drawing’s shape setting, a chart) has none', () => {
		const none = { error: 'A {{…}} calculation can only be worked out in a note' }
		expect(evaluate(parseExpression('{{=1 + 2}}'), resolver())).toMatchObject(none)
		expect(evaluateFormula('={{=1 + 2}}', resolver())).toMatchObject(none)
	})
})

describe('nothing in code, comments, maths or frontmatter, or after \\{{', () => {
	test.each([
		['inline code', '`{{$x = 3}}`'],
		['inline code across lines', 'Text `foo\n{{\\$x = 3}}` bar'],
		['inline maths', 'see $y + {{\\$x = 3}}$'],
		['maths two unescaped ones make', '{{$a = 3}} and {{$b = 4}}'],
		['a code block', '```\n{{$x = 3}}\n```'],
		['a comment', '%%{{$x = 3}}%%'],
		['an HTML comment', '<!-- {{$x = 3}} -->'],
		['frontmatter', '---\nnote: "{{$x = 3}}"\n---\nbody'],
		['display maths', '$$\n{{$x = 3}}\n$$'],
		['an escaped brace', '\\{{\\$x = 3}} and \\{{=1}}']
	])('%s', (_, note) => {
		const { scan: s } = run(note)
		expect(s.assignments).toEqual([])
		expect(s.references.filter((r) => r.target.kind === 'formula' || r.target.kind === 'assignment')).toEqual([])
	})

	test('the same braces escaped as typed do assign', () => {
		expect(run('{{\\$a = 3}} and {{\\$b = 4}}').scan.assignments.map((a) => a.name)).toEqual(['a', 'b'])
	})
})

describe('inside another assignment', () => {
	test('the = inside {{…}} is never the one asking for the answer', () => {
		const sum = run('**$y = {{=SUM(1,2)}} + 1 =**')
		expect(sum.scan.assignments.find((a) => a.name === 'y')?.expression).toBe('{{=SUM(1,2)}} + 1')
		expect(sum.evaluation.finalValues.get('y')).toEqual({ value: 4 })
		const written = run('**\\$y = {{\\$x = 3}} * 2 = 6**')
		expect(written.scan.assignments.find((a) => a.name === 'y')?.expression).toBe('{{\\$x = 3}} * 2')
		expect(written.evaluation.finalValues.get('y')).toEqual({ value: 6 })
		expect(written.evaluation.finalValues.get('x')).toEqual({ value: 3 })
	})

	test('the line’s own value is the one that stays', () => {
		const { evaluation } = run('\\$x = {{\\$x = 5}} + 1\n\n{{\\$x}}')
		expect(evaluation.finalValues.get('x')).toEqual({ value: 6 })
		expect(shown('\\$x = {{\\$x = 5}} + 1\n\n{{\\$x}}')).toEqual([5, 6])
	})
})

describe('in a table cell', () => {
	const table = (row: string) => `| a | b |\n|---|---|\n${row}\n`

	test('one inside a cell’s maths assigns nothing, in braces or in bold', () => {
		expect(run(table('| see $y + {{\\$x = 3}}$ | 1 |')).scan.assignments).toEqual([])
		expect(run(table('| see $y + **\\$x = 3**$ | 1 |')).scan.assignments).toEqual([])
	})

	test('maths never runs across a cell’s border', () => {
		const { scan: s } = run(table('| $y + {{\\$x = 3}} | **\\$z = 4**$ |'))
		expect(s.assignments.map((a) => a.name)).toEqual(['x', 'z'])
	})
})

describe('in a drawing’s text', () => {
	test('counts as an assignment in reading order, and shows the value it assigns', () => {
		const block = drawingBlock({
			version: 1,
			elements: [{ id: 'a', type: 'text', x: 0, y: 0, w: 100, h: 20, text: 'Now {{\\$t = \\$t + 1}}, total {{=\\$t * 2}}' }]
		})
		const note = `**\\$t = 1**\n\n${block}\n\nAfter: {{\\$t}}\n`
		const { scan: s, evaluation } = run(note)
		expect(s.assignments.map((a) => [a.name, a.source])).toEqual([
			['t', 'bold'],
			['t', 'brace']
		])
		const [drawing] = s.drawings!
		const texts = drawing.texts[0].scan
		const values = texts.references.map((r) => evaluation.resolve(r.target, r.start))
		expect(values).toEqual([{ value: 2 }, { value: 4 }])
		expect(evaluation.resolve(s.references[0].target, s.references[0].start)).toEqual({ value: 2 })
	})
})

describe('in a raw HTML block, nothing assigns or is worked out', () => {
	test('a {{…}} there is text, as bold and plain assignments there are', () => {
		const { scan: s } = run('<div>\n{{\\$x = 5}} **\\$y = 1** {{=1+1}} {{\\$x}}\n</div>')
		expect(s.assignments).toEqual([])
		expect(s.references).toEqual([])
		expect(s.escaped?.map((r) => r.raw)).toEqual(['\\$x = 5', '=1+1', '\\$x'])
	})

	test('outside one, the same line assigns', () => {
		const { scan: s } = run('{{\\$x = 5}} **\\$y = 1** {{=1+1}} {{\\$x}}')
		expect(s.assignments.map((a) => a.name)).toEqual(['x', 'y'])
		expect(s.escaped).toBeUndefined()
	})
})

describe('inline maths in a paragraph holds no Markdown', () => {
	test('a bold assignment or equation inside it assigns nothing', () => {
		// Obsidian: `see <maths>y + **\$x = 3**</maths>`.
		expect(run('see $y + **\\$x = 3**$').scan.assignments).toEqual([])
		expect(run('see $y + **\\$x + 1 = 3**$ and **\\$x = 2**').scan.equations).toEqual([])
		// Outside it, it does.
		expect(run('see **\\$x = 3** and $y$').scan.assignments.map((a) => a.name)).toEqual(['x'])
	})

	test('backticks inside it are maths, not code', () => {
		// Obsidian: `see <maths>y + `</maths>x = 3`$`: the code span's `$` closes the maths.
		expect(run('see $y + `$x = 3`$').scan.assignments).toEqual([])
		expect(run('see `$x = 3` and $y$').scan.assignments.map((a) => `${a.name}@${a.source}`)).toEqual(['x@code'])
	})

	test('maths never runs past the end of bold opened before it (as measured)', () => {
		// Obsidian: `<strong>$a = 1</strong><br><code>$b = 2</code>`, but `<maths>a = 1**⏎`</maths>b = 2`` (measured
		// on `$a = 1**⏎…`; the `x ` before it here keeps the line from being a plain assignment, see below).
		expect(run('**$a = 1**\n`$b = 2`').scan.assignments.map((a) => `${a.name}@${a.source}`)).toEqual(['a@bold', 'b@code'])
		expect(run('x $a = 1**\n`$b = 2`').scan.assignments).toEqual([])
		// A plain assignment line's own `$` pairs only within its line, as Live Preview reads it (blocks.test.ts,
		// "two assignment lines in a row"), so there the line declares and the code after it does too.
		expect(run('$a = 1**\n`$b = 2`').scan.assignments.map((a) => `${a.name}@${a.source}`)).toEqual(['a@plain', 'b@code'])
	})
})

describe('in a table cell, an escaped \\| is no border', () => {
	const table = (row: string) => `| a | b |\n|---|---|\n${row}\n`

	test('maths runs across it: what is inside assigns nothing', () => {
		expect(run(table('| see $y \\| **\\$x = 3**$ | 1 |')).scan.assignments).toEqual([])
		expect(run(table('| see $y \\| {{\\$x = 3}}$ | 1 |')).scan.assignments).toEqual([])
		// A real border ends the maths, so both assign.
		expect(run(table('| see $y | **\\$x = 3**$ |')).scan.assignments.map((a) => a.name)).toEqual(['x'])
		expect(run(table('| see $y | {{\\$x = 3}}$ |')).scan.assignments.map((a) => a.name)).toEqual(['x'])
	})
})

describe('a code span holding %%, $$ or <!-- is code, not the start of a comment or maths', () => {
	test.each([
		['%%', '%%'],
		['$$', '$$'],
		['<!--', '-->']
	])('%s', (open, close) => {
		const note = `Use \`${open}\` here.\n\n**\\$x = 1**\n\nand \`${close}\` there`
		expect(run(note).scan.assignments.map((a) => a.name)).toEqual(['x'])
		// Written as text, they are a comment or maths, which hides what is between.
		expect(run(`Use ${open} here.\n\n**\\$x = 1**\n\nand ${close} there`).scan.assignments).toEqual([])
	})
})

/**
 * How many times as long `work` takes for four times the size: about 4 where its time is linear, 16 where it's
 * quadratic. Each size's best of five, so a busy machine, which slows both alike, doesn't make it red as a limit in
 * milliseconds does.
 */
function timesAsLong(size: number, work: (size: number) => void): number {
	const best = { small: Infinity, large: Infinity }
	const timed = (count: number) => {
		const started = performance.now()
		work(count)
		return performance.now() - started
	}
	// (The first run is slower than the ones after: it isn't counted.)
	work(size)
	for (let round = 0; round < 5; round++) {
		best.small = Math.min(best.small, timed(size))
		best.large = Math.min(best.large, timed(size * 4))
	}
	return best.large / best.small
}

describe('a big table scans in linear time', () => {
	// (The time limits below are for a scan that hangs. A second or two here: on a busy machine, more than the usual five.)
	test('many rows of bold assignments', () => {
		const scanned = (rows: number) => {
			const note = `| a | b |\n|---|---|\n${'| **\\$x = 1** | $y$ |\n'.repeat(rows)}`
			expect(run(note).scan.assignments.length).toBe(rows)
		}
		expect(timesAsLong(10_000, scanned)).toBeLessThan(8)
	}, 30_000)
})

describe('formulas among many statements scan in linear time', () => {
	test('each formula is checked against the assignments and calculations in constant time', () => {
		const scanned = (statements: number) => {
			const note = Array.from({ length: statements }, (_, i) => `**\\$v${i} = 1** and {{=2}} then =SUM(1, ${i})`).join('\n\n')
			expect(scan(note).queries.filter((q) => q.formula).length).toBe(statements)
		}
		expect(timesAsLong(4000, scanned)).toBeLessThan(8)
	}, 30_000)
})
