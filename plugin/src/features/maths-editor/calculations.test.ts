import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	Calculations and rendered answers in the editor (Maths editor in notes, part 3): a note's maths field
	and the answer Variables shows after the formula's `=`, together in one Live Preview editor, as in
	Obsidian. The answer is [[Calculate LaTeX formulas]]' (`calculateLatex`, through the note's scan); the
	editor's part is that typing in a field reaches it, that it is drawn like the formula, and that a word
	typed in the field reads the note's variable.
*/

useTestDom()
// Obsidian's DOM helpers (`createSpan`), which the answer's widget is drawn with.
await import('../../testing/obsidian-dom')
const { StateField } = await import('@codemirror/state')
const { Decoration, EditorView, WidgetType } = await import('@codemirror/view')
const { codeFolding, foldEffect, foldedRanges, unfoldEffect } = await import('@codemirror/language')
// Live Preview is on in these editors: Obsidian's field says so (the stand-in module's is a placeholder).
const livePreview = StateField.define<boolean>({ create: () => true, update: (on) => on })
const obsidian = await import('obsidian')
mock.module('obsidian', () => ({ ...obsidian, editorLivePreviewField: livePreview }))

const { evaluateNote } = await import('../variables/evaluate')
const { variablesLivePreview } = await import('../variables/live-preview')
const { setAnswerDrawer } = await import('../variables/typeset')
const { answersDrawnBy, namesAbove } = await import('./index')
const { configureTyping } = await import('./conversions')
const { refreshVariables } = await import('../variables/live-preview')
const { editor, fieldsOf, focusLeaves, hostsOf, keyInField, keyInNote, runtime, typeInField } = await import('./test-editor')
const { fieldIn } = await import('./field-widget')
const { floatingClass } = await import('./floating-field')
const { escapeLeavesField } = await import('./escape-leaves-field')
const { paletteGroups } = await import('./palette/palette-items')
type View = import('./test-editor').View
type Field = import('./test-editor').Field

// MathJax stands in loaded (its global set): typesetting waits for it.
;(globalThis as { MathJax?: unknown }).MathJax = { tex2chtml: () => null }
afterAll(() => {
	delete (globalThis as { MathJax?: unknown }).MathJax
})

// The real maths jobs (SOLVE, D, INTEGRAL …), answering a turn later on this thread, as the worker does.
const { inProcessEngine } = await import('../math/jobs-fixture')
const { jobTable, serve } = await import('../math/worker/serve')
const jobTables = [
	(await import('../math/engines/jobs/nerdamer')).default,
	(await import('../math/engines/jobs/nerdamer-solve')).default,
	(await import('../math/engines/jobs/calculus')).default
]
const engine = inProcessEngine((scope) => serve(scope, jobTable(jobTables)))
afterAll(() => engine.dispose())

/** The editors a test made, destroyed after it; the answer drawer, cleared. */
const made: View[] = []
afterEach(() => {
	for (const view of made.splice(0)) view.destroy()
	setAnswerDrawer(null)
})

// Fields made by the test runtime convert words to the names Variables reads above their formula, as the
// started editor's do (`index.ts`).
const stopNaming = runtime.configureField((field) => configureTyping(field, new Set(), () => namesAbove(field)))
afterAll(() => stopNaming())

/** Variables' settings in the notes made: values and answers in Live Preview. */
const settings = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'needed' as const }
afterEach(() => {
	settings.livePreview = true
})

/**
 * A note in Live Preview with the maths editor and Variables' values and answers, the cursor at `|`.
 * @param extra - more of the editor's extensions (a drawing's text's Escape, say)
 */
function note(marked: string, extra: import('@codemirror/state').Extension[] = []): View {
	const plugin = { settings: { data: { variables: settings, math: settings, wysiwyg: { enabled: false } } }, register: () => {} }
	const service = { evaluate: (noteScan: Parameters<typeof evaluateNote>[0]) => evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false }) }
	const view = editor(marked, { before: [livePreview, variablesLivePreview(plugin as never, service as never), ...extra] })
	made.push(view)
	return view
}

/** The answer shown after a formula's `=`: its text, or null when none is shown. */
const answerIn = (view: View) => view.contentDOM.querySelector<HTMLElement>('.oxidian-answer')

describe('a formula’s answer, with the formula edited in a field', () => {
	test('the answer is shown after the formula, outside its field’s element', async () => {
		const view = note('$\\frac{1}{2} + 2$| =')
		expect(answerIn(view)?.textContent).toBe(' 2.5')
		keyInNote(view, 'ArrowLeft')
		const [host] = hostsOf(view)
		expect(fieldsOf(view).length).toBe(1)
		expect(host.contains(answerIn(view))).toBe(false)
		// It follows the formula's element in the line.
		expect(host.compareDocumentPosition(answerIn(view)!) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	})

	test('typing in the field changes the answer as each key lands', async () => {
		const view = note('$\\frac{1}{2}$| =')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], '+3')
		expect(view.state.doc.toString()).toBe('$\\frac{1}{2}+3$ =')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 3.5')
	})

	test('Tab after the `=` writes the answer, after the field is left', async () => {
		const view = note('$2^{3}$| =')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], '+1')
		await keyInField(fieldsOf(view)[0], 'ArrowRight')
		view.dispatch({ selection: { anchor: view.state.doc.length } })
		keyInNote(view, 'Tab')
		// (An edit writes the formula as MathLive does: `2^3`.)
		expect(view.state.doc.toString()).toBe('$2^3+1$ = 9')
	})

	test('a word typed in the field that a variable above is named reads that variable', async () => {
		const view = note('$budget = 5\n\n$2$| =')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'budget ')
		expect(view.state.doc.toString()).toBe('$budget = 5\n\n$2\\mathit{budget}$ =')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 10')
	})

	test('in a callout, whose formula is edited in a floating field, a typed word reads the variable above too', async () => {
		const view = note('$budget = 5\n\n> [!note] Cost\n> Twice the budget: $2$| =\n\nAfter')
		view.focus()
		hostsOf(view)[0].dispatchEvent(new window.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true, clientX: 1, clientY: 1 }) as unknown as Event)
		const popover = window.document.body.querySelector(`.${floatingClass}`) as unknown as HTMLElement | null
		expect(!!popover && !view.dom.contains(popover)).toBe(true)
		await typeInField(fieldIn(popover!)! as Field, 'budget ')
		expect(view.state.doc.toString()).toBe('$budget = 5\n\n> [!note] Cost\n> Twice the budget: $2\\mathit{budget}$ =\n\nAfter')
	})

	test('typing on after a name, or a second name beside it, still reads each variable', async () => {
		const view = note('$rate = 3\n\n$budget = 5\n\n$2$| =')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'budget(1+1)')
		expect(view.state.doc.toString()).toBe('$rate = 3\n\n$budget = 5\n\n$2\\mathit{budget}\\left(1+1\\right)$ =')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 20')
		await typeInField(fieldsOf(view)[0], 'rate budget ')
		expect(view.state.doc.toString()).toBe('$rate = 3\n\n$budget = 5\n\n$2\\mathit{budget}\\left(1+1\\right)\\mathit{rate}\\,\\mathit{budget}$ =')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 300')
	})

	test('nor once the note shows neither values nor answers (Variables reads none then)', async () => {
		const view = note('$budget = 5\n\n$2$| =')
		settings.livePreview = false
		view.dispatch({ effects: refreshVariables.of(null) })
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'budget ')
		expect(view.state.doc.toString()).toBe('$budget = 5\n\n$2budget$ =')
	})

	test('a word no variable above is named stays letters', async () => {
		const view = note('$2$| =\n\n$budget = 5')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'budget ')
		expect(view.state.doc.toString()).toBe('$2budget$ =\n\n$budget = 5')
	})

	test('a typeset answer is drawn like the formula, by MathLive, while the editor draws answers', async () => {
		setAnswerDrawer(answersDrawnBy(runtime))
		const view = note('$\\operatorname{EXACTLY}(\\frac{1}{3})$ =')
		expect(answerIn(view)?.querySelector('.ML__latex')).not.toBeNull()
	})

	test('a typeset answer is drawn for the editor’s own document (a pop-out window’s, there)', async () => {
		// The stand-in `createSpan` makes its element in a page of its own, as Obsidian's makes it in the main window.
		const documents: Document[] = []
		const drawer = answersDrawnBy(runtime)
		setAnswerDrawer((doc, latex) => {
			documents.push(doc)
			return drawer(doc, latex)
		})
		const view = note('$\\operatorname{EXACTLY}(\\frac{1}{3})$ =')
		expect(documents.length > 0 && documents.every((doc) => doc === view.dom.ownerDocument)).toBe(true)
	})
})

describe('a formula of 20 characters or more asking with its own `=`, where no visible range reaches its answer’s place', () => {
	/**
	 * The owner's formula (2026-12-16), which showed no answer at the end of his note while a trailing space made it
	 * answer: CodeMirror's visible ranges leave out a replacement from the editor's state this long, so none reaches
	 * the place after it when nothing drawn follows.
	 */
	const formula = '$\\dfrac12\\cdot\\dfrac34=$'

	/** Whether one of CodeMirror's visible ranges reaches a place. Each case asserts its premise that none does. */
	const inVisibleRange = (view: View, at: number) => view.visibleRanges.some(({ from, to }) => from <= at && at <= to)

	test('the field closed, the formula on the note’s last line', async () => {
		const view = note(`|Text\n\n${formula}`)
		await settle()
		expect(inVisibleRange(view, view.state.doc.length)).toBe(false)
		expect(answerIn(view)?.textContent).toBe(' 0.375')
	})

	test('the formula the whole note', async () => {
		const view = note(`|${formula}`)
		await settle()
		expect(view.visibleRanges).toEqual([])
		expect(answerIn(view)?.textContent).toBe(' 0.375')
	})

	test('the field open, the `=` typed as its last character', async () => {
		const view = note('Text\n\n$\\dfrac12\\cdot\\dfrac34$|')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], '=')
		expect(view.state.doc.toString()).toEndWith('=$')
		expect(fieldsOf(view).length).toBe(1)
		await settle()
		expect(inVisibleRange(view, view.state.doc.length)).toBe(false)
		expect(answerIn(view)?.textContent).toBe(' 0.375')
	})

	test('mid-note, where the line break after it is in a visible range, it answered already', async () => {
		const view = note(`|Text\n\n${formula}\n\nAfter`)
		await settle()
		expect(inVisibleRange(view, view.state.doc.toString().indexOf('\n\nAfter'))).toBe(true)
		expect(answerIn(view)?.textContent).toBe(' 0.375')
	})

	test('on a heading whose section is folded: the formula and the fold right after it are left out as one stretch', async () => {
		const view = note(`|Text\n\n# Sum ${formula}\nSome long text in the section.\n\n# Next\n\nMore`, [codeFolding()])
		const heading = view.state.doc.line(3)
		// Obsidian's fold of a heading's section: from the heading's line end to its last line's end (`foldService`).
		view.dispatch({ effects: foldEffect.of({ from: heading.to, to: view.state.doc.line(4).to }) })
		await settle()
		expect(inVisibleRange(view, heading.to)).toBe(false)
		expect(answerIn(view)?.textContent).toBe(' 0.375')
	})
})

describe('an answer whose line a fold or a callout hides', () => {
	/** A widget standing in for Obsidian 1.15.1's callout, drawn as one block. */
	class CalloutStandIn extends WidgetType {
		eq() {
			return true
		}
		toDOM() {
			return window.document.createElement('div') as unknown as HTMLElement
		}
	}

	/**
	 * Obsidian's callout in Live Preview, for a callout that ends the note: a block replacing its lines, not inclusive
	 * at its end, as Obsidian draws one there (measured in Obsidian 1.15.1: an empty line shows below it, and an answer
	 * placed at its end stood on that line).
	 */
	const callout = StateField.define({
		create: (state) => {
			const from = state.doc.toString().indexOf('> [!note]')
			return Decoration.set([Decoration.replace({ widget: new CalloutStandIn(), block: true, inclusiveEnd: false }).range(from, state.doc.length)])
		},
		update: (value, tr) => value.map(tr.changes),
		provide: (field) => EditorView.decorations.from(field)
	})

	/** The note's last section, `## Costs`, folded as Obsidian folds it: from the heading's line end to the note's end. */
	function foldLastSection(view: View) {
		const heading = view.state.doc.line(view.state.doc.toString().split('\n').indexOf('## Costs') + 1)
		view.dispatch({ effects: foldEffect.of({ from: heading.to, to: view.state.doc.length }) })
	}

	for (const [kind, last, answer] of [
		['a calculation', 'Total: 1200 + 300 =', ' 1500'],
		['the owner’s formula', '$\\dfrac12\\cdot\\dfrac34=$', ' 0.375']
	]) {
		test(`${kind} in the note’s last section: answered, but not once the section is folded`, async () => {
			const view = note(`|# Intro\n\nText\n\n## Costs\n\nRent 1200\n${last}`, [codeFolding()])
			await settle()
			expect(answerIn(view)?.textContent).toBe(answer)
			foldLastSection(view)
			await settle()
			// The fold reaches the viewport's end, which an earlier fix counted as drawn.
			expect(foldedRanges(view.state).size === 1 && view.viewport.to === view.state.doc.length).toBe(true)
			expect(answerIn(view)).toBeNull()
		})
	}

	test('a calculation on a callout’s last line, the callout ending the note: answered as text, but not once the callout is a widget', async () => {
		const text = '|Text\n\n> [!note] Sum\n> 2 + 3 ='
		expect(answerIn(note(text))?.textContent).toBe(' 5')
		const view = note(text, [callout])
		await settle()
		expect(view.viewport.to).toBe(view.state.doc.length)
		expect(answerIn(view)).toBeNull()
	})

	test('a calculation on a one-line callout ending the note: answered as text, but not once the callout is a widget', async () => {
		const text = '|Text\n\n> [!note] 2 + 3 ='
		expect(answerIn(note(text))?.textContent).toBe(' 5')
		const view = note(text, [callout])
		await settle()
		expect(answerIn(view)).toBeNull()
	})

	test('a section shorter than 20 characters, folded then unfolded with the cursor never moving: its answer goes and comes back', async () => {
		const view = note('|# A\nx 1 + 2 =\n# B\n3 + 4 =', [codeFolding()])
		const answers = () => [...view.contentDOM.querySelectorAll('.oxidian-answer')].map((answer) => answer.textContent)
		await settle()
		expect(answers()).toEqual([' 3', ' 7'])

		const section = { from: view.state.doc.line(1).to, to: view.state.doc.line(2).to }
		// Too short for CodeMirror's visible ranges to leave it out: folding it changes no viewport.
		expect(section.to - section.from).toBeLessThan(20)
		view.dispatch({ effects: foldEffect.of(section) })
		await settle()
		expect(answers()).toEqual([' 7'])

		// Drawn again with the fold (the cursor moved, and back), then unfolded alone.
		view.dispatch({ selection: { anchor: view.state.doc.length } })
		view.dispatch({ selection: { anchor: 0 } })
		view.dispatch({ effects: unfoldEffect.of(section) })
		await settle()
		expect(answers()).toEqual([' 3', ' 7'])
	})
})

describe('what is typed calculates (the editor writes what the reader reads)', () => {
	/**
	 * Types into a new formula's field, in a note `$…$ =`, each step a run of keys or a key by name
	 * (`Tab`, `ArrowRight`): what the note then holds, and the answer it shows.
	 * @param steps - the keys, in order
	 * @param insert - LaTeX put into the field first, as a palette pick puts it (its first box selected)
	 * @param above - the note's lines above the formula (assignments)
	 * @param extra - more of the editor's extensions (`note`)
	 */
	async function typed(steps: string[], insert?: string, above = '', extra: import('@codemirror/state').Extension[] = []): Promise<{ note: string; answer: string | null }> {
		const view = note(`${above}$x$| =`, extra)
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.executeCommand('selectAll')
		await keyInField(field, 'Backspace')
		if (insert) field.insert(insert, { insertionMode: 'replaceSelection', selectionMode: 'placeholder', format: 'latex' })
		for (const step of steps) {
			if (step === 'focusout') await focusLeaves(view, field)
			else if (/^(Tab|ArrowRight|Escape)$/.test(step)) await keyInField(field, step)
			else await typeInField(field, step)
		}
		// An answer a job works out arrives later; the plugin then refreshes the editor (`ValuesRefresh`, as a job
		// settles: `variables/refresh.ts`), as here.
		for (let wait = 0; wait < 1000 && !answerIn(view); wait++) {
			await Bun.sleep(5)
			view.dispatch({ effects: refreshVariables.of(null) })
		}
		return { note: view.state.doc.toString(), answer: answerIn(view)?.textContent?.trim() ?? null }
	}

	test('a function typed with `(`, its arguments separated by `,`', async () => {
		expect(await typed(['max(1,2'])).toEqual({ note: '$\\operatorname{MAX}\\left(1,2\\right)$ =', answer: '2' })
	})

	test('a one-letter name before `(`, or a unit the reader reads otherwise, stays the note’s variable', async () => {
		// `N` is a spreadsheet function too (a number unchanged), and `\mathrm{d}` would be a differential.
		const above = '$N = 100\n\n$t = 2\n\n$d = 3\n\n'
		expect(await typed(['N(t+1'], undefined, above)).toEqual({ note: `${above}$N\\left(t+1\\right)$ =`, answer: '300' })
		expect(await typed(['2 d '], undefined, above)).toEqual({ note: `${above}$2d$ =`, answer: '6' })
		// A Greek letter's name before `(` stays the letter, which may be the note's variable (GAMMA is a function).
		const greek = '$γ = 2\n\n'
		expect(await typed(['gamma(1+3'], undefined, greek)).toEqual({ note: `${greek}$\\gamma\\left(1+3\\right)$ =`, answer: '8' })
	})

	test('an equation inside a function’s arguments, typed straight through: `=` leaves the power first', async () => {
		const solved = await typed(['solve(x^2=4,x'])
		expect(solved.note).toBe('$\\operatorname{SOLVE}\\left(x^2=4,x\\right)$ =')
		expect(solved.answer).toBe('-2, 2')
		// → out of the power first, as before, comes to the same.
		expect(await typed(['solve(x^2', 'ArrowRight', '=4,x'])).toEqual(solved)
	}, 20_000)

	test('the palette’s functions, their boxes filled in', async () => {
		const functions = paletteGroups.find((group) => group.name === 'Functions')!.items
		const latexOf = (name: string) => functions.find((entry) => entry.name === name)!.latex
		const solved = await typed(['x^2', 'ArrowRight', '=4', 'Tab', 'x'], latexOf('SOLVE'))
		expect(solved).toEqual({ note: '$\\operatorname{SOLVE}\\left(x^2=4,x\\right)$ =', answer: '-2, 2' })
		const derived = await typed(['x^3', 'Tab', 'x'], latexOf('D'))
		expect(derived).toEqual({ note: '$\\operatorname{D}\\left(x^3,x\\right)$ =', answer: '3 \\cdot x^{2}' })
		const summed = await typed(['k', 'Tab', 'k', 'Tab', '1', 'Tab', '4'], latexOf('SUMOF'))
		expect(summed).toEqual({ note: '$\\operatorname{SUMOF}\\left(k,k,1,4\\right)$ =', answer: '10' })
	}, 20_000)

	test('a function written by name answers in its own unknown below an assignment of that letter, as the templates do', async () => {
		const functions = paletteGroups.find((group) => group.name === 'Functions')!.items
		const latexOf = (name: string) => functions.find((entry) => entry.name === name)!.latex
		const above = '$x = 2\n\n'
		const solved = await typed(['x^2', 'ArrowRight', '=9', 'Tab', 'x'], latexOf('SOLVE'), above)
		expect(solved).toEqual({ note: `${above}$\\operatorname{SOLVE}\\left(x^2=9,x\\right)$ =`, answer: '-3, 3' })
		const derived = await typed(['x^3', 'Tab', 'x'], latexOf('D'), above)
		expect(derived).toEqual({ note: `${above}$\\operatorname{D}\\left(x^3,x\\right)$ =`, answer: '3 \\cdot x^{2}' })
		const integrated = await typed(['x^2', 'Tab', 'x'], latexOf('INTEGRAL'), above)
		expect(integrated).toEqual({ note: `${above}$\\operatorname{INTEGRAL}\\left(x^2,x\\right)$ =`, answer: '\\dfrac{x^{3}}{3}' })
	}, 20_000)

	// No key after the last word but the one leaving the formula: that is its boundary. In a drawing's text,
	// Escape leaves the formula; a one-letter unit after the keyword ended by a space leaves no text after it.
	// One test each, so a failure names its case. (Each waits for its answer: a wrong one takes over 5 s.)
	for (const [steps, leaving, note, answer] of [
		[['2 in in cm', 'ArrowRight'], '→', '$2\\,\\mathrm{in}\\text{ in }\\mathrm{cm}$ =', '5.08 cm'],
		[['5 km+3 km', 'ArrowRight'], '→', '$5\\,\\mathrm{km}+3\\,\\mathrm{km}$ =', '8 km'],
		[['2 in in cm', 'Escape'], 'Escape in a drawing', '$2\\,\\mathrm{in}\\text{ in }\\mathrm{cm}$ =', '5.08 cm'],
		[['5 km to m '], 'a space, then nothing', '$5\\,\\mathrm{km}\\text{ to }\\mathrm{m}$ =', '5000 m'],
		[['5 km in m', 'ArrowRight'], '→', '$5\\,\\mathrm{km}\\text{ in }\\mathrm{m}$ =', '5000 m']
	] as const) {
		test(`a unit typed last (\`${steps[0]}\`), the formula then left by ${leaving}`, async () => {
			const drawing = leaving === 'Escape in a drawing' ? [escapeLeavesField.of(true)] : []
			expect(await typed([...steps], undefined, '', drawing)).toEqual({ note, answer })
		}, 20_000)
	}

	test('a unit typed last, the formula then left by a click elsewhere', async () => {
		const clicked = await typed(['5 km to mi', 'focusout'])
		expect(clicked.note).toBe('$5\\,\\mathrm{km}\\text{ to }\\mathrm{mi}$ =')
		expect(clicked.answer).toMatch(/^3\.10\d* mi$/)
	}, 20_000)

	test('a speed typed with its units’ slash, `100 km/h`, is written as the units over a slash', async () => {
		const view = note('$x$| =')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.executeCommand('selectAll')
		await keyInField(field, 'Backspace')
		await typeInField(field, '100 km/h to mph ')
		expect(view.state.doc.toString()).toBe('$100\\,\\mathrm{km}/\\mathrm{h}\\text{ to }\\mathrm{mph}$ =')
	})

	test('… and answered: 100 km/h is 62.13 mph, and a speed converts to m/s', async () => {
		const speed = await typed(['100 km/h to mph '])
		expect(speed.note).toBe('$100\\,\\mathrm{km}/\\mathrm{h}\\text{ to }\\mathrm{mph}$ =')
		expect(speed.answer).toMatch(/^62\.13\d* mph$/)
		const toMetres = await typed(['36 kmh to m/s '])
		expect(toMetres).toEqual({ note: '$36\\,\\mathrm{kmh}\\text{ to }\\mathrm{m}/\\mathrm{s}$ =', answer: '10 m/s' })
	}, 20_000)

	test('a speed by its one-word name too (`kmh`, `kph`, `mph`)', async () => {
		const speed = await typed(['100 kmh to mph', 'ArrowRight'])
		expect(speed.note).toBe('$100\\,\\mathrm{kmh}\\text{ to }\\mathrm{mph}$ =')
		expect(speed.answer).toMatch(/^62\.13\d* mph$/)
	}, 20_000)

	test('units, and `in` or `to` between a quantity and a unit', async () => {
		expect(await typed(['5 km+3 km '])).toEqual({ note: '$5\\,\\mathrm{km}+3\\,\\mathrm{km}$ =', answer: '8 km' })
		expect(await typed(['2 in in cm '])).toEqual({ note: '$2\\,\\mathrm{in}\\text{ in }\\mathrm{cm}$ =', answer: '5.08 cm' })
		// A space leaving the power is the space before `to`.
		const area = await typed(['3 m^2 to ft^2 '])
		expect(area.note).toBe('$3\\,\\mathrm{m}^2\\text{ to }\\mathrm{ft}^2$ =')
		expect(area.answer).toMatch(/^32\.29/)
		const converted = await typed(['5 km to mi '])
		expect(converted.note).toBe('$5\\,\\mathrm{km}\\text{ to }\\mathrm{mi}$ =')
		expect(converted.answer).toMatch(/^3\.10\d* mi$/)
	})

	test('an integral and a derivative filled in from their templates', async () => {
		expect(await typed(['int ', '0', 'Tab', '1', 'Tab', 'x^2', 'Tab', 'x'])).toEqual({ note: '$\\int_0^1x^2\\,\\mathrm{d}x$ =', answer: '\\dfrac{1}{3}' })
		const derivative = await typed(['x', 'Tab', 'x^3'], '\\frac{\\mathrm{d}}{\\mathrm{d}{#?}}{#?}')
		expect(derivative.note).toBe('$\\frac{\\mathrm{d}}{\\mathrm{d}x}x^3$ =')
		expect(derivative.answer).toBe('3 \\cdot x^{2}')
	}, 20_000)
})

describe('a display block’s answer (`$$⏎…=⏎$$`): inside the block, after its maths', () => {
	const block = 'Sum\n\n$$\n1 + 2 \\cdot 3 =\n$$\n\nafter'
	/** Where the block's drawing ends: the end of its closing `$$` line, where ← from the line below puts the cursor. */
	const blockEnd = block.indexOf('$$\n\nafter') + 2

	/** The display formula's element. */
	const displayHost = (view: View) => hostsOf(view).find((element) => element.classList.contains('is-display'))!

	/**
	 * The answer's text, whether it sits in the display formula's element after its maths, and whether any answer is in
	 * a line of the text. (No element in what is compared: a failure's diff would walk the whole page.)
	 */
	function placed(view: View) {
		const answer = answerIn(view)
		const inLine = [...view.contentDOM.querySelectorAll('.cm-line .oxidian-answer')].length > 0
		return { answer: answer?.textContent ?? null, inside: !!answer && displayHost(view)?.lastElementChild === answer, inLine }
	}

	test('wherever the cursor is: away from it, on the line below it, and right after it as ← from there leaves it', async () => {
		const view = note(`${block}|`)
		await settle()
		expect(placed(view)).toMatchObject({ answer: ' 7', inside: true, inLine: false })
		expect(displayHost(view).parentElement === view.contentDOM).toBe(true)
		// The line below the block, then ← from it: CodeMirror draws a line below the block for the cursor, and the
		// answer once showed there, at its start, and nowhere else.
		view.dispatch({ selection: { anchor: blockEnd + 1 } })
		await settle()
		expect(placed(view)).toMatchObject({ answer: ' 7', inside: true, inLine: false })
		view.dispatch({ selection: { anchor: blockEnd } })
		await settle()
		expect(placed(view)).toMatchObject({ answer: ' 7', inside: true, inLine: false })
	})

	test('a block ending the note, which always has a line below it', async () => {
		const view = note('|Text\n\n$$\n2 + 3 =\n$$')
		await settle()
		expect(placed(view)).toMatchObject({ answer: ' 5', inside: true, inLine: false })
	})

	test('a block of 20 characters or more that is the whole note, which no visible range of CodeMirror’s reaches', async () => {
		const view = note('|$$\n\\dfrac12\\cdot\\dfrac34 =\n$$')
		await settle()
		expect(view.visibleRanges).toEqual([])
		expect(placed(view)).toMatchObject({ answer: ' 0.375', inside: true, inLine: false })
	})
	test('a block indented in a list item, drawn from its first line’s start, before the `$$` its calculation starts at', async () => {
		const view = note('|- Item\n\n  $$\n  4 + 5 =\n  $$\n\nafter')
		await settle()
		expect(placed(view)).toMatchObject({ answer: ' 9', inside: true, inLine: false })
	})

	test('a block in a quote, drawn in its line after the quote’s marks', async () => {
		const view = note('|Intro\n\n> $$\n> 4 + 5 =\n> $$\n\nafter')
		await settle()
		expect(placed(view)).toMatchObject({ answer: ' 9', inside: true })
	})

	test('it follows the note: a change above it, and one in it', async () => {
		const view = note(`**$a = 2**\n\n$$\na + 1 =\n$$|`)
		await settle()
		expect(placed(view).answer).toBe(' 3')
		view.dispatch({ changes: { from: 7, to: 8, insert: '5' } })
		await settle()
		expect(placed(view)).toMatchObject({ answer: ' 6', inside: true })
		view.dispatch({ changes: { from: view.state.doc.toString().indexOf('a + 1'), insert: '2' } })
		await settle()
		expect(placed(view)).toMatchObject({ answer: ' 11', inside: true })
	})

	test('a click on it writes it inside the block, the cursor after the block, and opens no field', async () => {
		const view = note(`${block}|`)
		await settle()
		answerIn(view)!.dispatchEvent(new window.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }) as unknown as Event)
		expect(view.state.doc.toString()).toBe('Sum\n\n$$\n1 + 2 \\cdot 3 = 7\n$$\n\nafter')
		expect(view.state.selection.main.head).toBe(blockEnd + 2)
		expect(fieldsOf(view)).toEqual([])
	})

	test('its field open, the answer stays after it, and answers what is typed', async () => {
		const view = note(`${block}|`)
		await settle()
		displayHost(view).firstElementChild!.dispatchEvent(new window.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true, clientX: 1, clientY: 1 }) as unknown as Event)
		expect(fieldsOf(view).length).toBe(1)
		expect(placed(view)).toMatchObject({ answer: ' 7', inside: true })
		fieldsOf(view)[0].position = 0
		await typeInField(fieldsOf(view)[0], '1+')
		expect(placed(view)).toMatchObject({ answer: ' 8', inside: true })
	})
})
