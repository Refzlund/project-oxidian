import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import type { App, MarkdownPostProcessorContext } from 'obsidian'
import type OxidianPlugin from '../../main'
import { doc } from '../../testing/obsidian-dom'
import { complex, exact, expression, interval, quantity, solutions } from '../math/value'
import { evaluateNote, type Answer } from './evaluate'
import { variablesReadingView } from './reading-view'
import { scan } from './scan'
import { VariablesService } from './service'
import { answerLatex, latexToWrite, setAnswerContent, setAnswerDrawer, setAnswerFractions, typesetLatex, typesettingLoader } from './typeset'
import type { TypesetMode } from './typeset-modes'

// MathJax stands in loaded (its global set): the test page's `renderMath` draws a `.math` span holding the LaTeX.
const withMathJax = globalThis as { MathJax?: unknown }
const loadedMathJax = { tex2chtml: () => null }
beforeAll(() => {
	withMathJax.MathJax = loadedMathJax
})
afterAll(() => {
	delete withMathJax.MathJax
})

/** The answers of a note, in order. */
const answersOf = (note: string): Answer[] => evaluateNote(scan(note), { external: () => ({ error: 'none' }), isThisNote: () => false }).answers

describe('a value as LaTeX, and whether it needs typesetting', () => {
	test('fractions need it; whole numbers and plain numbers don’t', () => {
		expect(answerLatex(exact(1n, 2n), 'dfrac')).toEqual({ latex: '\\dfrac{1}{2}', needed: true })
		expect(answerLatex(exact(-5n, 6n), 'dfrac')).toEqual({ latex: '-\\dfrac{5}{6}', needed: true })
		expect(answerLatex(exact(12n, 1n), 'dfrac')).toEqual({ latex: '12', needed: false })
		// E notation reads as a power of ten typeset, but a number stays as a note shows it unless always (Math Q5).
		expect(answerLatex(2 ** 100, 'dfrac')).toEqual({ latex: '1.26765060023 \\times 10^{30}', needed: false })
		expect(answerLatex(0.1 + 0.2, 'dfrac')).toEqual({ latex: '0.3', needed: false })
		expect(answerLatex(Number.POSITIVE_INFINITY, 'dfrac')).toEqual({ latex: '\\infty', needed: false })
	})

	test('a matrix in brackets; a row of answers as a list', () => {
		expect(
			answerLatex([
				[1, 2],
				[3, 4]
			], 'dfrac')
		).toEqual({ latex: '\\begin{bmatrix} 1 & 2 \\\\ 3 & 4 \\end{bmatrix}', needed: true })
		expect(answerLatex([[4, 2]], 'dfrac')).toEqual({ latex: '4,\\ 2', needed: false })
		expect(answerLatex([[exact(1n, 2n), 2]], 'dfrac')).toEqual({ latex: '\\dfrac{1}{2},\\ 2', needed: true })
		// Nothing to show is no LaTeX: written, empty LaTeX would be `$$`, which opens display maths.
		expect(answerLatex([], 'dfrac')).toBeNull()
		expect(answerLatex(solutions([]), 'dfrac')).toBeNull()
	})

	test('units upright, a power raised; text in \\text with its specials escaped', () => {
		expect(answerLatex(quantity(5, 'm^2'), 'dfrac')).toEqual({ latex: '5\\,\\mathrm{m}^{2}', needed: true })
		expect(answerLatex(quantity(2, 'km/h'), 'dfrac')).toEqual({ latex: '2\\,\\mathrm{km}/\\mathrm{h}', needed: false })
		expect(answerLatex(quantity(1e30, 'm^2'), 'dfrac')).toEqual({ latex: '1 \\times 10^{30}\\,\\mathrm{m}^{2}', needed: true })
		expect(answerLatex('50% & $5_off', 'dfrac')).toEqual({ latex: '\\text{50\\% \\& \\$5\\_off}', needed: false })
		expect(answerLatex(true, 'dfrac')).toEqual({ latex: '\\text{TRUE}', needed: false })
	})

	test('expressions by the symbolic printer; solutions, complex numbers and intervals', () => {
		const square = expression({
			type: 'binary',
			op: '+',
			left: { type: 'binary', op: '^', left: { type: 'symbol', name: 'x' }, right: { type: 'value', value: 2 } },
			right: { type: 'value', value: 1 }
		})
		expect(answerLatex(square, 'dfrac')).toEqual({ latex: 'x^{2} + 1', needed: true })
		expect(answerLatex(expression({ type: 'symbol', name: 'rate' }), 'dfrac')).toEqual({ latex: '\\mathrm{rate}', needed: true })
		expect(answerLatex(solutions([-7, 7]), 'dfrac')).toEqual({ latex: '-7,\\ 7', needed: false })
		expect(answerLatex(complex(5, -1), 'dfrac')).toEqual({ latex: '5 - 1i', needed: false })
		expect(answerLatex(interval(-2, 2, true, false), 'dfrac')).toEqual({ latex: '\\left(-2, 2\\right]', needed: true })
	})

	test('every fraction at the size given: exact values, expressions, lists, matrices and intervals; a power’s always \\frac', () => {
		const x = { type: 'symbol', name: 'x' } as const
		const half = exact(1n, 2n)
		const halfX = expression({ type: 'binary', op: '/', left: x, right: { type: 'value', value: 2 } })
		const rootX = expression({ type: 'binary', op: '^', left: x, right: { type: 'value', value: half } })
		const thirdOverX = expression({ type: 'binary', op: '+', left: { type: 'value', value: exact(1n, 3n) }, right: { type: 'binary', op: '/', left: { type: 'value', value: 1 }, right: x } })
		for (const size of ['dfrac', 'frac'] as const) {
			const of = (value: unknown) => [size, answerLatex(value, size)?.latex]
			expect(of(half)).toEqual([size, `\\${size}{1}{2}`])
			expect(of(exact(-5n, 6n))).toEqual([size, `-\\${size}{5}{6}`])
			expect(of(halfX)).toEqual([size, `\\${size}{x}{2}`])
			expect(of(thirdOverX)).toEqual([size, `\\${size}{1}{3} + \\${size}{1}{x}`])
			expect(of(rootX)).toEqual([size, 'x^{\\frac{1}{2}}'])
			expect(of(solutions([half, 2]))).toEqual([size, `\\${size}{1}{2},\\ 2`])
			expect(of([[half, 1], [2, exact(3n, 4n)]])).toEqual([size, `\\begin{bmatrix} \\${size}{1}{2} & 1 \\\\ 2 & \\${size}{3}{4} \\end{bmatrix}`])
			expect(of(interval(half, 2, false, true))).toEqual([size, `\\left[\\${size}{1}{2}, 2\\right)`])
		}
	})
})

describe('an answer’s fractions follow the setting, drawn and written alike', () => {
	afterEach(() => setAnswerFractions('dfrac'))

	test('\\dfrac until the settings say otherwise; drawn and written as Tab’s LaTeX and the menu would write it', () => {
		const [half] = answersOf('EXACTLY(1/3 + 1/6) =')
		expect([typesetLatex(half, 'needed'), latexToWrite(half)]).toEqual(['\\dfrac{1}{2}', ' $\\dfrac{1}{2}$'])
		setAnswerFractions('frac')
		expect([typesetLatex(half, 'needed'), latexToWrite(half)]).toEqual(['\\frac{1}{2}', ' $\\frac{1}{2}$'])
		setAnswerFractions('dfrac')
		expect([typesetLatex(half, 'needed'), latexToWrite(half)]).toEqual(['\\dfrac{1}{2}', ' $\\dfrac{1}{2}$'])
	})

	test('the plugin follows the setting from the start and as it changes, before the redraw a change asks for', async () => {
		const { followAnswerFractions } = await import('./index')
		const listeners: (() => void)[] = []
		const settings = {
			data: { math: { answerFractions: 'frac' as 'dfrac' | 'frac' } },
			onChange: (listener: () => void) => {
				listeners.push(listener)
				return () => {}
			}
		}
		const [half] = answersOf('EXACTLY(1/3 + 1/6) =')
		followAnswerFractions(settings as never)
		expect(latexToWrite(half)).toBe(' $\\frac{1}{2}$')
		// A redraw registered after it (as `registerVariables` registers its own) draws at the new size.
		const redrawn: (string | null)[] = []
		settings.onChange(() => redrawn.push(typesetLatex(half, 'needed')))
		settings.data.math.answerFractions = 'dfrac'
		for (const listener of listeners) listener()
		expect([redrawn, latexToWrite(half)]).toEqual([['\\dfrac{1}{2}'], ' $\\dfrac{1}{2}$'])
		settings.data.math.answerFractions = 'frac'
		for (const listener of listeners) listener()
		expect(redrawn.at(-1)).toBe('\\frac{1}{2}')
	})

	test('what is written at either size reads back as the same value', () => {
		for (const size of ['dfrac', 'frac'] as const) {
			setAnswerFractions(size)
			const note = 'EXACTLY(1/3 + 1/6) ='
			const written = note + latexToWrite(answersOf(note)[0])
			const [again] = answersOf(`${written.slice(note.length + 1)} =`)
			expect([size, 'value' in again.result ? again.result.value : again.result.error]).toEqual([size, 0.5])
		}
	})
})

describe('which answers are typeset', () => {
	const [half, four] = answersOf('EXACTLY(1/3 + 1/6) =\n2 + 2 =')

	test('the setting decides: when it reads better, always, never', () => {
		const modes: (TypesetMode | undefined)[] = ['needed', 'always', 'never', undefined]
		expect(modes.map((mode) => typesetLatex(half, mode))).toEqual(['\\dfrac{1}{2}', '\\dfrac{1}{2}', null, null])
		expect(modes.map((mode) => typesetLatex(four, mode))).toEqual([null, '4', null, null])
	})

	test('text until MathJax can draw: its settings, set when loading starts, are not enough', () => {
		delete withMathJax.MathJax
		expect(typesetLatex(half, 'always')).toBeNull()
		withMathJax.MathJax = { tex: {}, startup: { typeset: false } }
		expect(typesetLatex(half, 'always')).toBeNull()
		withMathJax.MathJax = loadedMathJax
		expect(typesetLatex(half, 'always')).toBe('\\dfrac{1}{2}')
	})

	test('a number in E notation is typeset only when always', () => {
		const [big] = answersOf('2 ^ 100 =')
		expect(typesetLatex(big, 'needed')).toBeNull()
		expect(typesetLatex(big, 'always')).toBe('1.26765060023 \\times 10^{30}')
	})

	test('never an error, an answer already written, or one in code', () => {
		const [error] = answersOf('$nothing + 1 =')
		expect(typesetLatex(error, 'always')).toBeNull()
		const [written] = answersOf('=EXACTLY(1/2) = 0.5')
		expect(typesetLatex(written, 'always')).toBeNull()
		const [inCode] = answersOf('```\nEXACTLY(1/2) =\n```')
		expect(inCode.query.inCode).toBeDefined()
		expect(typesetLatex(inCode, 'always')).toBeNull()
	})

	test('the answer element holds its drawn maths after its spacing, or else its text', () => {
		const typeset = doc.createElement('span')
		setAnswerContent(typeset, ' 1/2', ' ', '\\frac{1}{2}')
		expect(typeset.innerHTML).toBe(' <span class="math math-inline">\\frac{1}{2}</span>')
		const plain = doc.createElement('span')
		setAnswerContent(plain, ' 4', ' ', null)
		expect(plain.innerHTML).toBe(' 4')
	})

	test('while there is an answer drawer (the maths editor’s), it draws them, in the answer’s document; MathJax draws what it gives up', () => {
		const asked: [Document, string][] = []
		setAnswerDrawer((drawDoc, latex) => {
			asked.push([drawDoc, latex])
			if (latex === '\\oops') return null
			const drawn = drawDoc.createElement('span')
			drawn.className = 'own'
			drawn.textContent = latex
			return drawn
		})
		try {
			// (In a document of its own, as in a pop-out window: the drawing is made in the answer's.)
			const own = doc.implementation.createHTMLDocument('').createElement('span')
			setAnswerContent(own, ' 1/2', ' ', '\\frac{1}{2}')
			expect(own.innerHTML).toBe(' <span class="own">\\frac{1}{2}</span>')
			expect(asked[0][0] === own.ownerDocument).toBe(true)
			const givenUp = doc.createElement('span')
			setAnswerContent(givenUp, ' x', ' ', '\\oops')
			expect(givenUp.innerHTML).toBe(' <span class="math math-inline">\\oops</span>')
		} finally {
			setAnswerDrawer(null)
		}
		const again = doc.createElement('span')
		setAnswerContent(again, ' 1/2', ' ', '\\frac{1}{2}')
		expect(again.innerHTML).toBe(' <span class="math math-inline">\\frac{1}{2}</span>')
	})
})

describe('writing an answer as LaTeX', () => {
	test('`$…$` after its spacing; nothing for an error or in code', () => {
		const [half, error] = answersOf('EXACTLY(1/3 + 1/6) =\n$nothing + 1 =')
		expect(latexToWrite(half)).toBe(' $\\dfrac{1}{2}$')
		expect(latexToWrite(error)).toBeNull()
		const [inCode] = answersOf('```\n2 + 2 =\n```')
		expect(latexToWrite(inCode)).toBeNull()
	})

	test('what it writes reads back as maths that asks for nothing more', () => {
		const note = 'EXACTLY(1/3 + 1/6) ='
		const [half] = answersOf(note)
		const written = note + latexToWrite(half)
		expect(written).toBe('EXACTLY(1/3 + 1/6) = $\\dfrac{1}{2}$')
		expect(scan(written).queries).toEqual([])
		expect(scan(written).maths?.map((region) => region.latex)).toEqual(['\\dfrac{1}{2}'])
	})
})

describe('Reading view draws typeset answers', () => {
	const here = { path: 'Here.md', extension: 'md', basename: 'Here' }
	const app = {
		vault: { getFileByPath: (path: string) => (path === here.path ? here : null) },
		metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => ({ frontmatter: {} }) }
	} as unknown as App
	const service = new VariablesService(app)

	/** Renders a one-line note as Reading view does, with the setting at `mode`. */
	function render(note: string, html: string, mode: TypesetMode): string {
		const on = { enabled: true, readingView: true, livePreview: true, typesetAnswers: mode }
		const plugin = { settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
		const el = doc.createElement('div')
		el.innerHTML = html
		service.invalidate()
		void variablesReadingView(plugin, service)(el, {
			sourcePath: here.path,
			getSectionInfo: () => ({ text: note, lineStart: 0, lineEnd: 0 })
		} as unknown as MarkdownPostProcessorContext)
		return el.innerHTML
	}

	test('a fraction typeset, a plain number as text, as the default setting says', () => {
		expect(render('EXACTLY(1/3 + 1/6) =', '<p>EXACTLY(1/3 + 1/6) =</p>', 'needed')).toBe(
			'<p>EXACTLY(1/3 + 1/6) =<span class="oxidian-answer"> <span class="math math-inline">\\dfrac{1}{2}</span></span></p>'
		)
		expect(render('2 + 2 =', '<p>2 + 2 =</p>', 'needed')).toBe('<p>2 + 2 =<span class="oxidian-answer"> 4</span></p>')
		expect(render('2 + 2 =', '<p>2 + 2 =</p>', 'always')).toBe('<p>2 + 2 =<span class="oxidian-answer"> <span class="math math-inline">4</span></span></p>')
		expect(render('EXACTLY(1/3 + 1/6) =', '<p>EXACTLY(1/3 + 1/6) =</p>', 'never')).toBe('<p>EXACTLY(1/3 + 1/6) =<span class="oxidian-answer"> 1/2</span></p>')
	})

	test('a fraction at the size the settings choose for answers', () => {
		try {
			setAnswerFractions('frac')
			expect(render('EXACTLY(1/3 + 1/6) =', '<p>EXACTLY(1/3 + 1/6) =</p>', 'needed')).toBe(
				'<p>EXACTLY(1/3 + 1/6) =<span class="oxidian-answer"> <span class="math math-inline">\\frac{1}{2}</span></span></p>'
			)
		} finally {
			setAnswerFractions('dfrac')
		}
	})

	test('a formula’s answer after its ` = `, and a maths region’s after its `=`', () => {
		expect(render('=EXACTLY(1/4)', '<p>=EXACTLY(1/4)</p>', 'needed')).toBe(
			'<p>=EXACTLY(1/4)<span class="oxidian-answer"> = <span class="math math-inline">\\dfrac{1}{4}</span></span></p>'
		)
		const maths = '<span class="math math-inline is-loaded">x</span>'
		expect(render('$\\operatorname{EXACTLY}(\\frac13)$ =', `<p>${maths} =</p>`, 'needed')).toBe(
			`<p>${maths} =<span class="oxidian-answer"> <span class="math math-inline">\\dfrac{1}{3}</span></span></p>`
		)
	})
})

describe('loading MathJax for typeset answers', () => {
	/** A loader whose load is settled by hand, counting loads and redraws. */
	function loader(fails = false) {
		const counts = { loads: 0, redraws: 0 }
		let settle: () => void = () => {}
		const ask = typesettingLoader(
			() => {
				counts.loads++
				return new Promise<void>((resolve, reject) => {
					settle = () => (fails ? reject(new Error('no script')) : resolve())
				})
			},
			() => counts.redraws++
		)
		return { ask, counts, settle: () => settle() }
	}

	test('loads once, when wanted, and redraws once it is here', async () => {
		const { ask, counts, settle } = loader()
		ask(false)
		expect(counts.loads).toBe(0)
		ask(true)
		ask(true)
		expect(counts).toEqual({ loads: 1, redraws: 0 })
		settle()
		await Bun.sleep(0)
		expect(counts).toEqual({ loads: 1, redraws: 1 })
	})

	test('a failed load is reported and redraws nothing', async () => {
		const errors: unknown[][] = []
		const original = console.error
		console.error = (...args: unknown[]) => void errors.push(args)
		try {
			const { ask, counts, settle } = loader(true)
			ask(true)
			settle()
			await Bun.sleep(0)
			expect(counts.redraws).toBe(0)
			expect(errors.map(([message]) => message)).toEqual(['[Oxidian maths] MathJax did not load, so answers stay text'])
		} finally {
			console.error = original
		}
	})
})
