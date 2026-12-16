import { afterAll, describe, expect, test } from 'bun:test'
import { inProcessEngine } from '../math/jobs-fixture'
import { jobTable, serve } from '../math/worker/serve'
import nerdamerJobs from '../math/engines/jobs/nerdamer'
import solveJobs from '../math/engines/jobs/nerdamer-solve'
import { answerActions, type AnswerAction, type AnswerFacts } from './answer-actions'
import { conversionChange } from './convert-to'
import { formatAnswer } from './expression'
import { evaluateNote, type Answer, type Evaluation, type NoteContext } from './evaluate'
import { scan } from './scan'
import { setAnswerFractions } from './typeset'

/*
	The answer menu's entries for each kind of answer, and the text each edit leaves (`answer-actions.ts`),
	over the real evaluation of a note and the real maths jobs (EXPAND's steps, SOLVE's solutions).
*/

const engine = inProcessEngine((scope) => serve(scope, jobTable([nerdamerJobs, solveJobs])))
afterAll(() => engine.dispose())

const context: NoteContext = { external: () => ({ error: 'No such note' }), isThisNote: () => false }

/** A note's evaluation once every answer it waits for has arrived. */
async function evaluated(note: string): Promise<Evaluation> {
	for (let i = 0; i < 400; i++) {
		const evaluation = evaluateNote(scan(note), context)
		if (!evaluation.answers.some(({ result }) => 'error' in result && result.job)) return evaluation
		await Bun.sleep(5)
	}
	throw new Error('The answer never arrived.')
}

/** The facts of a note being edited, as Live Preview gives them. */
function factsOf(note: string, evaluation: Evaluation, answer: Answer, overrides: Partial<AnswerFacts> = {}): AnswerFacts {
	return {
		place: { text: note, query: answer.query, inCode: false },
		writesBlocks: true,
		writesLatex: true,
		assignments: evaluation.assignments,
		answerOf: (query) => evaluation.answer(query),
		...overrides
	}
}

/** The menu of a note's last answer: its entries, and the note each edit leaves. */
async function menuOf(note: string, overrides: Partial<AnswerFacts> = {}) {
	const evaluation = await evaluated(note)
	const answer = evaluation.answers[evaluation.answers.length - 1]
	const actions = answerActions(answer, factsOf(note, evaluation, answer, overrides))
	const action = (id: AnswerAction['id']) => actions.find((entry) => entry.id === id)
	/** The note after an entry's edit. */
	const after = (id: AnswerAction['id']) => {
		const entry = action(id)
		if (!entry || !('change' in entry)) throw new Error(`No ${id} edit`)
		const { from, to, insert } = entry.change
		return note.slice(0, from) + insert + note.slice(to)
	}
	return { labels: actions.map((entry) => entry.label), action, after, answer }
}

describe('a number', () => {
	test('a decimal that is a fraction: insert (as Tab and Alt-click do), show as a fraction, copy', async () => {
		const menu = await menuOf('Half: 1/3 + 1/6 =')
		expect(menu.labels).toEqual(['Insert the answer', 'Insert the answer as LaTeX', 'Show as a fraction', 'Copy the value', "Don't calculate"])
		expect(menu.after('insert')).toBe('Half: 1/3 + 1/6 = 0.5')
		expect(menu.after('insert-latex')).toBe('Half: 1/3 + 1/6 = $0.5$')
		expect(menu.after('exact')).toBe('Half: EXACTLY(1/3 + 1/6) =')
		expect(menu.action('copy')).toMatchObject({ text: '0.5' })
	})

	test('an exact fraction: insert, as LaTeX, show as a decimal', async () => {
		const menu = await menuOf('EXACTLY(1/3 + 1/6) =')
		expect(menu.labels).toEqual([
			'Insert the answer',
			'Insert the answer as LaTeX',
			'Insert the answer as LaTeX, small fraction',
			'Show as a decimal',
			'Copy the value',
			"Don't calculate"
		])
		expect(menu.after('insert-latex')).toBe('EXACTLY(1/3 + 1/6) = $\\dfrac{1}{2}$')
		expect(menu.after('exact')).toBe('1/3 + 1/6 =')
	})

	test('"Insert the answer as LaTeX" writes its fractions at the size the settings choose for answers', async () => {
		try {
			setAnswerFractions('frac')
			expect((await menuOf('EXACTLY(1/3 + 1/6) =')).after('insert-latex')).toBe('EXACTLY(1/3 + 1/6) = $\\frac{1}{2}$')
			expect((await menuOf('$\\operatorname{EXACTLY}(\\dfrac{1}{3})$ =')).after('insert-latex')).toBe('$\\operatorname{EXACTLY}(\\dfrac{1}{3})$ = $\\frac{1}{3}$')
		} finally {
			setAnswerFractions('dfrac')
		}
	})

	test('an enormous whole number: shown exactly, every digit', async () => {
		const menu = await menuOf('2 ^ 100 =')
		expect(menu.action('exact')?.label).toBe('Show exactly')
		expect(menu.after('exact')).toBe('EXACTLY(2 ^ 100) =')
	})

	test('nothing exact is offered where EXACTLY would show the same: an irrational number, a small whole one', async () => {
		expect((await menuOf('SQRT(2) =')).action('exact')).toBeUndefined()
		expect((await menuOf('2 + 2 =')).action('exact')).toBeUndefined()
		expect((await menuOf('EXACTLY(2 + 2) =')).action('exact')).toBeUndefined()
	})

	test('an answer in a list item: the edit is to its calculation, the markers kept', async () => {
		const menu = await menuOf('Intro\n\n- 1/4 + 1/4 =')
		expect(menu.after('exact')).toBe('Intro\n\n- EXACTLY(1/4 + 1/4) =')
	})

	test('a formula: no exact edit (the command doesn’t reach formulas yet), the rest as for any answer', async () => {
		const menu = await menuOf('=1/3')
		expect(menu.labels).toEqual(['Insert the answer', 'Insert the answer as LaTeX', 'Copy the value', "Don't calculate"])
		expect(menu.after('insert')).toBe('=1/3 = 0.333333333333')
	})

	test('a LaTeX formula: inserted as text or as LaTeX', async () => {
		const menu = await menuOf('$\\frac{1}{2} + \\frac{1}{3}$ =')
		// "Toggle exact answer" reaches a formula, so the menu shows it as a fraction too.
		expect(menu.labels).toEqual(['Insert the answer', 'Insert the answer as LaTeX', 'Show as a fraction', 'Copy the value', "Don't calculate"])
		expect(menu.after('exact')).toBe('$\\operatorname{EXACTLY}\\left(\\frac{1}{2} + \\frac{1}{3}\\right)$ =')
		expect(menu.after('insert')).toBe('$\\frac{1}{2} + \\frac{1}{3}$ = 0.833333333333')
		const exact = await menuOf('$\\operatorname{EXACTLY}(\\frac{1}{2} + \\frac{1}{3})$ =')
		expect(exact.after('insert-latex')).toBe('$\\operatorname{EXACTLY}(\\frac{1}{2} + \\frac{1}{3})$ = $\\dfrac{5}{6}$')
	})

	test('in code, nothing is written as LaTeX', async () => {
		const menu = await menuOf('EXACTLY(1/3) =', { writesLatex: false })
		expect(menu.action('insert-latex')).toBeUndefined()
	})

	test('where nothing can be written (a hover preview), only what reads: copy', async () => {
		const menu = await menuOf('1/3 + 1/6 =', { place: null })
		expect(menu.labels).toEqual(['Copy the value'])
	})

	test('an error offers nothing', async () => {
		expect((await menuOf('$nope * 2 =')).labels).toEqual([])
	})
})

describe('a quantity', () => {
	test('converted to a unit of its kind: ` in <unit>` before the `=`', async () => {
		const menu = await menuOf('3 ft + 20 cm =')
		const convert = menu.action('convert')
		expect(convert?.label).toBe('Convert to…')
		expect(convert && 'units' in convert ? convert.units : []).toEqual(expect.arrayContaining(['m', 'km', 'in', 'mi']))
		expect(convert && 'units' in convert ? convert.units : []).not.toContain('cm')
		const { from, to, insert } = conversionChange(menu.answer.query, 'm')!
		expect('3 ft + 20 cm ='.slice(0, from) + insert + '3 ft + 20 cm ='.slice(to)).toBe('3 ft + 20 cm in m =')
	})

	test('a conversion already there is replaced, not added to', async () => {
		const menu = await menuOf('5 km in ft =')
		const { from, to, insert } = conversionChange(menu.answer.query, 'mi')!
		expect('5 km in ft ='.slice(0, from) + insert + '5 km in ft ='.slice(to)).toBe('5 km in mi =')
	})

	test('a plain number has nothing to convert', async () => {
		expect((await menuOf('1 + 1 =')).action('convert')).toBeUndefined()
	})
})

describe('an equation’s solution', () => {
	test('a bold equation’s one solution: a SOLVE line just below its answer, which gives every solution', async () => {
		const note = 'Intro\n\n**$r ^ 2 = 49**\n$r ='
		const menu = await menuOf(note)
		expect(menu.labels).toContain('Show all solutions')
		const written = menu.after('all-solutions')
		expect(written).toBe('Intro\n\n**$r ^ 2 = 49**\n$r =\nSOLVE(\\$r ^ 2 == 49, $r) =')
		// Below the equation `$r` has the equation's value, but SOLVE's unknown is its own, so it gives every solution.
		const solved = await evaluated(written)
		const solutions = solved.answers.find(({ query }) => query.expression.startsWith('SOLVE'))!.result
		expect('value' in solutions ? formatAnswer(solutions.value) : solutions.error).toMatch(/-7.*7/)
		expect(solved.answers.find(({ query }) => query.expression === '$r')?.result).toEqual({ value: 7 })
	})

	test('in a list or quote, the new line keeps its markers; an escaped `$` is written as typing would write it', async () => {
		const menu = await menuOf('> - **\\$side * 2 = 14**\n> - \\$side =')
		expect(menu.after('all-solutions')).toBe('> - **\\$side * 2 = 14**\n> - \\$side =\n> - SOLVE($side * 2 == 14, $side) =')
		// A `$` that would close maths a line above left open is escaped, as auto-escape would escape it typed.
		const open = await menuOf('$a = 1\n**$r ^ 2 = 49**\n$r =')
		expect(open.after('all-solutions')).toBe('$a = 1\n**$r ^ 2 = 49**\n$r =\nSOLVE(\\$r ^ 2 == 49, $r) =')
	})

	test('not for an answer in a table, whose rows a line of its own would break, nor in a drawing’s text', async () => {
		expect((await menuOf('**$r ^ 2 = 49**\n\n| a | $r = |\n| - | - |')).action('all-solutions')).toBeUndefined()
		// An equation in a table is fine: the line goes below the answer, outside it.
		expect((await menuOf('| a | **$r ^ 2 = 49** |\n| - | - |\n\n$r =')).after('all-solutions')).toEndWith('\n$r =\nSOLVE(\\$r ^ 2 == 49, $r) =')
		expect((await menuOf('**$r ^ 2 = 49**\n$r =', { writesBlocks: false })).action('all-solutions')).toBeUndefined()
	})

	test('not for a value assigned, nor for a system of equations solved together', async () => {
		expect((await menuOf('**$x = 3**\n$x =')).action('all-solutions')).toBeUndefined()
		expect((await menuOf('**$a + $b = 10**\n**$a - $b = 2**\n$a =')).action('all-solutions')).toBeUndefined()
		expect((await menuOf('**$r ^ 2 = 49**\n$r * 2 =')).action('all-solutions')).toBeUndefined()
	})
})

describe('an answer with steps', () => {
	test('show the steps, and write them after the paragraph, as the command does', async () => {
		const note = 'Intro\nEXPAND(($x + 2)^2) =\nStill the paragraph\n\nAfter'
		const menu = await menuOf(note)
		expect(menu.labels).toEqual(['Insert the answer', 'Insert the answer as LaTeX', 'Show the steps', 'Write the steps into the note', 'Copy the value', "Don't calculate"])
		const written = menu.after('write-steps')
		expect(written.startsWith('Intro\nEXPAND(($x + 2)^2) =\nStill the paragraph\n\n> [!example]- Steps\n> $$\n')).toBe(true)
		expect(written.endsWith('> $$\n\nAfter')).toBe(true)
	})

	test('in a drawing’s text, shown but not written (no callout in a text box)', async () => {
		const menu = await menuOf('EXPAND(($x + 2)^2) =', { writesBlocks: false })
		expect(menu.labels).toContain('Show the steps')
		expect(menu.labels).not.toContain('Write the steps into the note')
	})
})

describe('formulas (`latex/calculate.ts`)', () => {
	test('a formula asking with its own =: the answer is inserted after it, the = moved out', async () => {
		const menu = await menuOf('Half: $\\frac13 + \\frac16=$')
		expect(menu.after('insert')).toBe('Half: $\\frac13 + \\frac16$ = 0.5')
		expect(menu.after('insert-latex')).toBe('Half: $\\frac13 + \\frac16$ = $0.5$')
		expect(menu.after('exact')).toBe('Half: $\\operatorname{EXACTLY}\\left(\\frac13 + \\frac16\\right)=$')
	})

	test('a calculation holding a formula: shown as a fraction, worked out with its formula where the edit puts it', async () => {
		const menu = await menuOf('$\\frac13$ + 1/6 =')
		expect(menu.action('exact')?.label).toBe('Show as a fraction')
		expect(menu.after('exact')).toBe('EXACTLY($\\frac13$ + 1/6) =')
	})
})

describe('a display block (`$$` on lines of its own)', () => {
	test('its answer is written inside it, after its own =, as LaTeX: moved out, the block would end in text', async () => {
		const menu = await menuOf('Sum\n\n$$\n1 + 2 \\cdot 3 =\n$$\n\nafter')
		expect(menu.labels).toEqual(['Insert the answer', 'Copy the value', "Don't calculate"])
		expect(menu.after('insert')).toBe('Sum\n\n$$\n1 + 2 \\cdot 3 = 7\n$$\n\nafter')
		// On one line, and an exact answer as its LaTeX, its fractions at the settings' size (`\dfrac` by default).
		const exact = await menuOf('$$\\operatorname{EXACTLY}(\\frac13 + \\frac16) =$$')
		expect(exact.after('insert')).toBe('$$\\operatorname{EXACTLY}(\\frac13 + \\frac16) = \\dfrac{1}{2}$$')
	})

	test('in a quote, after the quote’s marks on its closing line', async () => {
		const menu = await menuOf('> $$\n> 4 + 5 =\n> $$')
		expect(menu.answer.result).toEqual({ value: 9 })
		expect(menu.after('insert')).toBe('> $$\n> 4 + 5 = 9\n> $$')
	})

	test('followed by =, its answer goes after that = as for any formula', async () => {
		const menu = await menuOf('$$1 + 2$$ =')
		expect(menu.after('insert')).toBe('$$1 + 2$$ = 3')
		expect(menu.after('insert-latex')).toBe('$$1 + 2$$ = $3$')
	})
})

describe('"Insert the answer as LaTeX" at the other fraction size', () => {
	const small = 'Insert the answer as LaTeX, small fraction'
	const fullSize = 'Insert the answer as LaTeX, full-size fraction'

	/** The menu of a note's last answer while the settings write answers' fractions at `size`. */
	async function menuAtSize(note: string, size: 'dfrac' | 'frac') {
		try {
			setAnswerFractions(size)
			return await menuOf(note)
		} finally {
			setAnswerFractions('dfrac')
		}
	}

	test('full size by the settings (the default): the entry after "as LaTeX" writes it small, \\frac', async () => {
		const menu = await menuAtSize('EXACTLY(1/3 + 1/6) =', 'dfrac')
		expect(menu.labels).toEqual(['Insert the answer', 'Insert the answer as LaTeX', small, 'Show as a decimal', 'Copy the value', "Don't calculate"])
		expect(menu.after('insert-latex')).toBe('EXACTLY(1/3 + 1/6) = $\\dfrac{1}{2}$')
		expect(menu.after('insert-latex-other')).toBe('EXACTLY(1/3 + 1/6) = $\\frac{1}{2}$')
	})

	test('small by the settings: the entry writes it full size, \\dfrac', async () => {
		const menu = await menuAtSize('EXACTLY(1/3 + 1/6) =', 'frac')
		expect(menu.labels).toContain(fullSize)
		expect(menu.labels).not.toContain(small)
		expect(menu.after('insert-latex')).toBe('EXACTLY(1/3 + 1/6) = $\\frac{1}{2}$')
		expect(menu.after('insert-latex-other')).toBe('EXACTLY(1/3 + 1/6) = $\\dfrac{1}{2}$')
	})

	test('a formula asking with its own =: its = moved out, as "as LaTeX" does', async () => {
		const menu = await menuAtSize('$\\operatorname{EXACTLY}(\\frac13 + \\frac16)=$', 'dfrac')
		expect(menu.after('insert-latex-other')).toBe('$\\operatorname{EXACTLY}(\\frac13 + \\frac16)$ = $\\frac{1}{2}$')
	})

	test('only for an answer with a fraction: not a whole number, a decimal or text, at either size', async () => {
		for (const size of ['dfrac', 'frac'] as const) {
			for (const note of ['2 + 2 =', '1/3 + 1/6 =', 'EXACTLY(2 ^ 100) =', 'UPPER("a") =']) {
				const menu = await menuAtSize(note, size)
				// (The premise: each still offers "as LaTeX", so only the size entry is missing.)
				expect(menu.action('insert-latex')).toBeDefined()
				expect(menu.action('insert-latex-other')).toBeUndefined()
			}
		}
	})

	test('not where the answer is written as LaTeX either way (inside a $$ block), nor where it never is (code)', async () => {
		const block = await menuAtSize('$$\n\\operatorname{EXACTLY}(\\frac13 + \\frac16) =\n$$', 'dfrac')
		expect(block.action('insert-latex-other')).toBeUndefined()
		// A $$ block's own answer follows the settings' size, as "as LaTeX" does elsewhere.
		const smallBlock = await menuAtSize('$$\n\\operatorname{EXACTLY}(\\frac13 + \\frac16) =\n$$', 'frac')
		expect(smallBlock.after('insert')).toBe('$$\n\\operatorname{EXACTLY}(\\frac13 + \\frac16) = \\frac{1}{2}\n$$')
		// A place that takes no LaTeX, as Live Preview says of code (`writesLatex`).
		const code = await menuOf('EXACTLY(1/3 + 1/6) =', { writesLatex: false })
		expect(code.action('insert-latex')).toBeUndefined()
		expect(code.action('insert-latex-other')).toBeUndefined()
	})
})

describe("Don't calculate", () => {
	test('last in every note’s menu: the asking = written so that it asks nothing, drawn the same', async () => {
		expect((await menuOf('$\\log_2 3$ =')).after('dont-calculate')).toBe('$\\log_2 3$ \\=')
		expect((await menuOf('$\\log_2 3=$')).after('dont-calculate')).toBe('$\\log_2 3\\mathrel{=}$')
		expect((await menuOf('$$\n1 + 2 \\cdot 3 =\n$$')).after('dont-calculate')).toBe('$$\n1 + 2 \\cdot 3 \\mathrel{=}\n$$')
		expect((await menuOf('Total: 2 + 2 =')).after('dont-calculate')).toBe('Total: 2 + 2 \\=')
		expect((await menuOf('=1/3')).after('dont-calculate')).toBe('\\=1/3')
	})

	test('not where the = is part of an assignment’s value: the mark would become what the variable holds', async () => {
		expect((await menuOf('**$r = 1/2 =**')).action('dont-calculate')).toBeUndefined()
		expect((await menuOf('**$r = $\\frac12$ =**')).action('dont-calculate')).toBeUndefined()
		expect((await menuOf('$r = 1/2 =')).action('dont-calculate')).toBeUndefined()
		// A calculation below one is its own.
		expect((await menuOf('**$r = 2**\n\n$r * 3 =')).after('dont-calculate')).toBe('**$r = 2**\n\n$r * 3 \\=')
	})

	test('not in code, where a \\ would show; not in a drawing’s text; not where nothing can be written', async () => {
		const note = '1/3 + 1/6 ='
		const evaluation = await evaluated(note)
		const answer = evaluation.answers[0]
		const inCode = answerActions(answer, factsOf(note, evaluation, answer, { place: { text: note, query: answer.query, inCode: true } }))
		expect(inCode.map((entry) => entry.id)).not.toContain('dont-calculate')
		expect((await menuOf(note, { writesBlocks: false })).action('dont-calculate')).toBeUndefined()
		expect((await menuOf(note, { place: null })).action('dont-calculate')).toBeUndefined()
	})
})
