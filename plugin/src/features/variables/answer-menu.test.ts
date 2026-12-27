import { afterEach, describe, expect, mock, test } from 'bun:test'
import { settle, useTestDom, window } from '../maths-editor/test-dom'
import { loadAnew } from '../../testing/shared-process'

/*
	The answer menu end to end in a Live Preview editor (`answer-menu.ts`): right-clicking the drawn answer
	opens the menu with what applies, an entry's edit lands in the note as one undo step, the right button
	never writes the answer, and a press and hold on a touch screen opens the menu without writing it.
	Obsidian's menu stands in as a list of its entries, each clickable.
*/

useTestDom()
await import('../../testing/obsidian-dom')
// Obsidian's titles take a fragment with its helpers (a hotkey's span).
Object.defineProperty(window.DocumentFragment.prototype, 'createSpan', {
	configurable: true,
	value(this: DocumentFragment, options: { cls?: string; text?: string }) {
		const span = (this.ownerDocument ?? document).createElement('span')
		if (options.cls) span.className = options.cls
		span.textContent = options.text ?? ''
		return this.appendChild(span)
	}
})
const { StateField } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { history, undo } = await import('@codemirror/commands')
const { dialogs, FuzzyStandIn, pressEnter } = await import('../../testing/dialog-stand-in')

/** A menu entry as Obsidian's menu would draw it. */
interface Entry {
	title: string
	run: () => void
}
/** The menus opened, newest last: their entries. */
const menus: Entry[][] = []

/** Obsidian's `Menu`: keeps its entries' titles (the hotkey's text after the words) and click handlers. */
class RecordingMenu {
	entries: Entry[] = []
	addItem(make: (item: unknown) => void) {
		const entry: Entry = { title: '', run: () => {} }
		const item = {
			setTitle: (title: string | DocumentFragment) => {
				entry.title = typeof title === 'string' ? title : [...title.childNodes].map((node) => node.textContent).join(' · ')
				return item
			},
			setIcon: () => item,
			setSection: () => item,
			onClick: (run: () => void) => {
				entry.run = run
				return item
			}
		}
		make(item)
		this.entries.push(entry)
		return this
	}
	showAtPosition() {
		menus.push(this.entries)
		return this
	}
}

const livePreview = StateField.define<boolean>({ create: () => true, update: (on) => on })
const obsidian = await import('obsidian')
mock.module('obsidian', () => ({ ...obsidian, editorLivePreviewField: livePreview, Menu: RecordingMenu, FuzzySuggestModal: FuzzyStandIn, Notice: class {} }))

const { evaluateNote } = await import('./evaluate')
const { variablesLivePreview } = await import('./live-preview')
const { setAnswerMenuHost } = await import('./answer-menu')
const { setAnswerFractions } = await import('./typeset')

/** Each setting for answers' fractions, the entry that writes the other size, and what it writes for ½. */
const otherSizes = [
	{ size: 'dfrac', title: 'Insert the answer as LaTeX, small fraction', written: '$\\frac{1}{2}$' },
	{ size: 'frac', title: 'Insert the answer as LaTeX, full-size fraction', written: '$\\dfrac{1}{2}$' }
] as const

const settings = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' as const }
const plugin = { settings: { data: { variables: settings, math: settings, wysiwyg: { enabled: false } } }, register: () => {} }
const service = { evaluate: (noteScan: Parameters<typeof evaluateNote>[0]) => evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false }) }

/** The hotkeys Obsidian would report: "Toggle exact answer" has one. */
const app = {
	hotkeyManager: {
		getHotkeys: (id: string) => (id === 'project-oxidian:toggle-exact-answer' ? [{ modifiers: ['Mod', 'Shift'], key: 'e' }] : undefined),
		getDefaultHotkeys: () => undefined
	}
}

const made: InstanceType<typeof EditorView>[] = []
afterEach(() => {
	for (const view of made.splice(0)) view.destroy()
	menus.length = 0
	setAnswerMenuHost(null)
	settings.enabled = true
})

/** A note in Live Preview with answers and the menu's host, the cursor at its end. */
function note(text: string) {
	setAnswerMenuHost({ app: app as never, service: service as never, enabled: () => settings.enabled, commandId: (id) => `project-oxidian:${id}` })
	const view = new EditorView({
		doc: text,
		extensions: [livePreview, history(), variablesLivePreview(plugin as never, service as never)],
		parent: window.document.body as unknown as HTMLElement
	})
	made.push(view)
	return view
}

const answerIn = (view: InstanceType<typeof EditorView>) => view.contentDOM.querySelector<HTMLElement>('.oxidian-answer')!
const mouse = (kind: string, init: Record<string, unknown> = {}) => new window.MouseEvent(kind, { bubbles: true, cancelable: true, ...init }) as unknown as Event

describe('the answer menu in Live Preview', () => {
	test('a right-click opens it with what applies, the hotkeys named; an entry’s edit is one undo step', () => {
		const view = note('Intro\n\nHalf: 1/3 + 1/6 =')
		// Typed just before: history would join an edit straight after typing to the typing's undo step.
		view.dispatch({ changes: { from: 5, insert: '!' }, userEvent: 'input.type' })
		answerIn(view).dispatchEvent(mouse('mousedown', { button: 2 }))
		// The right button doesn't write the answer.
		expect(view.state.doc.toString()).toBe('Intro!\n\nHalf: 1/3 + 1/6 =')
		answerIn(view).dispatchEvent(mouse('contextmenu', { button: 2, clientX: 5, clientY: 5 }))
		expect(menus.length).toBe(1)
		expect(menus[0].map((entry) => entry.title)).toEqual([
			'Insert the answer · Tab',
			'Insert the answer as LaTeX',
			'Show as a fraction · Ctrl+Shift+E',
			'Copy the value',
			"Don't calculate"
		])

		menus[0][2].run()
		expect(view.state.doc.toString()).toBe('Intro!\n\nHalf: EXACTLY(1/3 + 1/6) =')
		expect(answerIn(view).textContent).toBe(' 1/2')
		undo(view)
		expect(view.state.doc.toString()).toBe('Intro!\n\nHalf: 1/3 + 1/6 =')
	})

	test('two edits in a row are two undo steps', () => {
		const view = note('1/3 + 1/6 =')
		answerIn(view).dispatchEvent(mouse('contextmenu', { button: 2 }))
		menus[0].find((entry) => entry.title.startsWith('Show as a fraction'))!.run()
		answerIn(view).dispatchEvent(mouse('contextmenu', { button: 2 }))
		menus[1].find((entry) => entry.title.startsWith('Show as a decimal'))!.run()
		expect(view.state.doc.toString()).toBe('1/3 + 1/6 =')
		undo(view)
		expect(view.state.doc.toString()).toBe('EXACTLY(1/3 + 1/6) =')
	})

	test('its Insert writes the answer as Tab does', () => {
		const view = note('1/3 + 1/6 =')
		answerIn(view).dispatchEvent(mouse('contextmenu', { button: 2 }))
		menus[0][0].run()
		expect(view.state.doc.toString()).toBe('1/3 + 1/6 = 0.5')
	})

	test('its other fraction size writes the answer as LaTeX at the size the settings don’t choose, as Alt-click does', () => {
		for (const { size, title, written } of otherSizes) {
			try {
				setAnswerFractions(size)
				const view = note('EXACTLY(1/3 + 1/6) =')
				answerIn(view).dispatchEvent(mouse('contextmenu', { button: 2 }))
				menus.at(-1)!.find((entry) => entry.title === title)!.run()
				expect(view.state.doc.toString()).toBe(`EXACTLY(1/3 + 1/6) = ${written}`)
				// Alt-click's own writing (`insertAnswer`): the cursor after the answer.
				expect(view.state.selection.main.head).toBe(view.state.doc.length)
			} finally {
				setAnswerFractions('dfrac')
			}
		}
	})

	test('an edit is refused when the calculation changed after the menu opened', () => {
		const view = note('1/3 + 1/6 =')
		answerIn(view).dispatchEvent(mouse('contextmenu', { button: 2 }))
		view.dispatch({ changes: { from: 0, to: 1, insert: '2' } })
		menus[0][2].run()
		expect(view.state.doc.toString()).toBe('2/3 + 1/6 =')
	})

	test('with Inline maths off, no menu opens', () => {
		const view = note('1/3 + 1/6 =')
		settings.enabled = false
		answerIn(view).dispatchEvent(mouse('contextmenu', { button: 2 }))
		expect(menus.length).toBe(0)
	})

	test('a press and hold on a touch screen opens it, and the press that follows doesn’t write the answer', async () => {
		const view = note('1/3 + 1/6 =')
		const answer = answerIn(view)
		answer.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 3, clientY: 3 }) as unknown as Event)
		await settle(600)
		expect(menus.length).toBe(1)
		answer.dispatchEvent(mouse('mousedown', { button: 0 }))
		expect(view.state.doc.toString()).toBe('1/3 + 1/6 =')
		// Android's own `contextmenu` for the same hold opens no second menu.
		answer.dispatchEvent(mouse('contextmenu', { button: 2 }))
		expect(menus.length).toBe(1)
	})

	test('a short tap still writes the answer', async () => {
		const view = note('1/3 + 1/6 =')
		const answer = answerIn(view)
		answer.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }) as unknown as Event)
		answer.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }) as unknown as Event)
		await settle(600)
		expect(menus.length).toBe(0)
		answer.dispatchEvent(mouse('mousedown', { button: 0 }))
		expect(view.state.doc.toString()).toBe('1/3 + 1/6 = 0.5')
	})

	test('"Convert to…": the Enter that chose it takes no unit while it is held, and a new one does', async () => {
		const { openAnswerMenu, setAnswerMenuHost } = await loadAnew<typeof import('./answer-menu')>('features/variables/answer-menu.ts')
		setAnswerMenuHost({ app: app as never, service: service as never, enabled: () => true, commandId: (id) => id })
		const { scan } = await import('./scan')
		const text = '2 km + 1 km ='
		const evaluation = service.evaluate(scan(text))
		const [answer] = evaluation.answers
		const written: string[] = []
		const site = { place: { text, query: answer.query, inCode: false }, assignments: [], answerOf: (query: never) => evaluation.answer(query), writesBlocks: false, writesLatex: false, tabInserts: false, sourcePath: 'Note.md', apply: ([change]: { insert: string }[]) => written.push(change.insert) }
		openAnswerMenu(window.document.body as unknown as HTMLElement, answer, () => site as never, { x: 0, y: 0 })
		menus[0].find((entry) => entry.title === 'Convert to…')!.run()
		for (let i = 0; i < 3; i++) pressEnter(true)
		expect([dialogs.length, written]).toEqual([1, []])
		pressEnter()
		expect([dialogs.length, written]).toEqual([0, [expect.stringContaining(' in ')]])
	})

	test('in a drawing’s text, an edit goes through the drawing, at the text’s own places', async () => {
		const { drawingTextSite } = await import('./answer-menu')
		const { answerActions } = await import('./answer-actions')
		const { scan } = await import('./scan')
		let text = 'Half: 1/3 + 1/6 ='
		// The note's answer is placed in the note (here 100 further on); the text's own query is at its place in the text.
		const [query] = scan(text).queries
		const placed = { ...query, start: query.start + 100, end: query.end + 100, answerAt: query.answerAt + 100 }
		const answer = { query: placed, result: { value: 0.5 } }
		const site = drawingTextSite(answer, {
			text,
			query,
			evaluation: { assignments: [], answer: () => ({ value: { kind: 'exact' } }) } as never,
			sourcePath: 'Note.md',
			edit: (change) => {
				text = change(text) ?? text
			}
		})
		const exact = answerActions(answer, site).find((action) => action.id === 'exact')
		expect(exact && 'change' in exact).toBe(true)
		site.apply([(exact as { change: import('./convert-to').TextChange }).change])
		expect(text).toBe('Half: EXACTLY(1/3 + 1/6) =')
		// Without a way to edit, only what reads.
		const readOnly = drawingTextSite(answer, { text, query, evaluation: undefined, sourcePath: 'Note.md', edit: undefined })
		expect(answerActions(answer, readOnly).map((action) => action.id)).toEqual(['copy'])
	})

	test('the ⋯ of an answer drawn again since (its calculation edited) opens nothing', () => {
		const view = note('1/3 + 1/6 =')
		answerIn(view).dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }) as unknown as Event)
		// The same place, another answer: the answer is drawn again, and the old element leaves the page.
		view.dispatch({ changes: { from: 0, to: 1, insert: '2' } })
		const dots = window.document.querySelector('.oxidian-answer-more') as unknown as HTMLElement
		dots.dispatchEvent(mouse('click'))
		expect(menus.length).toBe(0)
		expect(view.state.doc.toString()).toBe('2/3 + 1/6 =')
	})

	test('the ⋯ shows while the mouse is over an answer, and opens the menu', () => {
		const view = note('1/3 + 1/6 =')
		answerIn(view).dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }) as unknown as Event)
		const dots = window.document.querySelector('.oxidian-answer-more') as unknown as HTMLElement
		expect(dots.classList.contains('is-shown')).toBe(true)
		dots.dispatchEvent(mouse('click'))
		expect(menus.length).toBe(1)
		expect(dots.classList.contains('is-shown')).toBe(false)
	})
})

describe('the answer menu in Reading view', () => {
	/** A note in a Reading view, its answer's span bound as the post-processor binds it, and its file's text. */
	async function reading(text: string, options: { embedded?: boolean } = {}) {
		const { MarkdownView } = await import('obsidian')
		const { bindAnswerMenu, rememberDrawnText } = await import('./answer-menu')
		const { scan } = await import('./scan')
		const file = { path: 'Note.md', text }
		const containerEl = window.document.createElement('div') as unknown as HTMLElement
		window.document.body.appendChild(containerEl as never)
		const section = options.embedded ? containerEl.appendChild(window.document.createElement('div') as unknown as HTMLElement) : containerEl
		if (options.embedded) section.className = 'internal-embed'
		const view = Object.assign(Object.create(MarkdownView.prototype), { containerEl, file, getViewData: () => file.text })
		const readingApp = {
			...app,
			workspace: { getLeavesOfType: () => [{ view }] },
			vault: {
				process: async (target: typeof file, change: (now: string) => string) => {
					target.text = change(target.text)
				}
			}
		}
		const readingService = { ...service, scan: (noteText: string) => scan(noteText) }
		setAnswerMenuHost({ app: readingApp as never, service: readingService as never, enabled: () => true, commandId: (id) => `project-oxidian:${id}` })
		const evaluation = service.evaluate(scan(text))
		rememberDrawnText(evaluation.answers, text)
		const span = section.appendChild(window.document.createElement('span') as unknown as HTMLElement)
		bindAnswerMenu(span, evaluation.answers[evaluation.answers.length - 1])
		return { file, span, containerEl }
	}

	afterEach(() => {
		for (const container of window.document.body.querySelectorAll('div')) container.remove()
	})

	test('an edit is written into the note’s file', async () => {
		const { file, span } = await reading('Intro\n\nHalf: 1/3 + 1/6 =')
		span.dispatchEvent(mouse('contextmenu', { button: 2 }))
		expect(menus[0].map((entry) => entry.title)).toContain('Show as a fraction · Ctrl+Shift+E')
		menus[0].find((entry) => entry.title.startsWith('Show as a fraction'))!.run()
		await settle()
		expect(file.text).toBe('Intro\n\nHalf: EXACTLY(1/3 + 1/6) =')
	})

	test('the other fraction size is written into the note’s file too', async () => {
		for (const { size, title, written } of otherSizes) {
			try {
				setAnswerFractions(size)
				const { file, span } = await reading('Half: EXACTLY(1/3 + 1/6) =')
				span.dispatchEvent(mouse('contextmenu', { button: 2 }))
				menus.at(-1)!.find((entry) => entry.title === title)!.run()
				await settle()
				expect(file.text).toBe(`Half: EXACTLY(1/3 + 1/6) = ${written}`)
			} finally {
				setAnswerFractions('dfrac')
			}
		}
	})

	test('after the note changed above a section Reading view kept, the answer only reads: its places are stale', async () => {
		const { file, span } = await reading('Intro\n\nHalf: 1/3 + 1/6 =')
		file.text = 'Intro, edited above\n\nHalf: 1/3 + 1/6 ='
		span.dispatchEvent(mouse('contextmenu', { button: 2 }))
		expect(menus[0].map((entry) => entry.title)).toEqual(['Copy the value'])
	})

	test('a change landing while the menu is open is refused, not written at stale places', async () => {
		const { file, span } = await reading('Intro\n\nHalf: 1/3 + 1/6 =')
		span.dispatchEvent(mouse('contextmenu', { button: 2 }))
		file.text = 'Intro, edited above\n\nHalf: 1/3 + 1/6 ='
		menus[0].find((entry) => entry.title === 'Insert the answer')!.run()
		await settle()
		expect(file.text).toBe('Intro, edited above\n\nHalf: 1/3 + 1/6 =')
	})

	test('an answer in an embedded note only reads: it belongs to that note, not the one shown', async () => {
		const { span } = await reading('Half: 1/3 + 1/6 =', { embedded: true })
		span.dispatchEvent(mouse('contextmenu', { button: 2 }))
		expect(menus[0].map((entry) => entry.title)).toEqual(['Copy the value'])
	})
})
