import { afterEach, describe, expect, mock, test } from 'bun:test'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	"Don't calculate" and the way back, end to end (`formula-menu.ts`, `dont-calculate.ts`): in a Live Preview
	editor with the maths editor, a formula's answer menu writes the mark and the answer goes; a right-click on the
	formula then offers "Calculate", which brings it back, each one undo step. A plain calculation's way back is the
	editor menu's "Calculate"; in Reading view, the formula's right-click writes into the note's file. Obsidian's
	menu stands in as a list of its entries, each clickable.
*/

useTestDom()
await import('../../testing/obsidian-dom')
// Obsidian's titles take a fragment with its helpers (the Tab key's span).
Object.defineProperty(window.DocumentFragment.prototype, 'createSpan', {
	configurable: true,
	value(this: DocumentFragment, options: { cls?: string; text?: string }) {
		const span = (this.ownerDocument ?? document).createElement('span')
		if (options.cls) span.className = options.cls
		span.textContent = options.text ?? ''
		return this.appendChild(span)
	}
})

/** A menu entry as Obsidian's menu would draw it. */
interface Entry {
	title: string
	run: () => void
}
/** The menus opened, newest last: their entries. */
const menus: Entry[][] = []

/** Obsidian's `Menu`: keeps its entries' titles and click handlers. */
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

/** The notices shown, newest last. */
const notices: string[] = []
const { StateField } = await import('@codemirror/state')
const livePreview = StateField.define<boolean>({ create: () => true, update: (on) => on })
const obsidian = await import('obsidian')
mock.module('obsidian', () => ({
	...obsidian,
	editorLivePreviewField: livePreview,
	Menu: RecordingMenu,
	Notice: class {
		constructor(message: string) {
			notices.push(message)
		}
	}
}))

const { undo } = await import('@codemirror/commands')
const { evaluateNote } = await import('./evaluate')
const { variablesLivePreview } = await import('./live-preview')
const { rememberDrawnText, setAnswerMenuHost } = await import('./answer-menu')
const { bindFormulaMenu, registerCalculateInEditorMenu } = await import('./formula-menu')
const { variablesReadingView } = await import('./reading-view')
const { scan } = await import('./scan')
const { editor, fieldsOf, hostsOf, keyInNote } = await import('../maths-editor/test-editor')
type View = import('../maths-editor/test-editor').View

/** The Inline maths settings, which tests change; the note variables' stay on. */
const settings = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' as const }
const variables = { enabled: true, readingView: true, livePreview: true }
const plugin = { settings: { data: { variables, math: settings, wysiwyg: { enabled: false } } }, register: () => {} }
const service = { evaluate: (noteScan: Parameters<typeof evaluateNote>[0]) => evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false }) }
const app = { hotkeyManager: { getHotkeys: () => undefined, getDefaultHotkeys: () => undefined } }

const made: View[] = []
afterEach(() => {
	for (const view of made.splice(0)) view.destroy()
	menus.length = 0
	notices.length = 0
	setAnswerMenuHost(null)
	settings.enabled = true
	settings.livePreview = true
})

/** A note in Live Preview with the maths editor, its answers and the answer menu, the cursor at `|`. */
function note(marked: string): View {
	setAnswerMenuHost({ app: app as never, service: service as never, enabled: () => settings.enabled, commandId: (id) => `project-oxidian:${id}` })
	const view = editor(marked, { before: [livePreview, variablesLivePreview(plugin as never, service as never)] })
	made.push(view)
	return view
}

const mouse = (kind: string, init: Record<string, unknown> = {}) => new window.MouseEvent(kind, { bubbles: true, cancelable: true, ...init }) as unknown as MouseEvent
const answerIn = (view: View) => view.contentDOM.querySelector<HTMLElement>('.oxidian-answer')
/** Right-clicks an element as a browser does: whether anything took the event (its own menu then shows instead of the default). */
const rightClick = (element: Element) => !element.dispatchEvent(mouse('contextmenu', { button: 2, clientX: 5, clientY: 5 }))
/** The menu entry titled `title` in the newest menu. */
const entry = (title: string) => menus.at(-1)?.find((candidate) => candidate.title.startsWith(title))

describe('Live Preview: Don’t calculate, and Calculate on the formula', () => {
	test('a formula asking with its own =: the mark written, its answer gone; the formula’s right-click calculates it again', async () => {
		const view = note('Half: $\\frac12=$|')
		await settle()
		expect(rightClick(answerIn(view)!)).toBe(true)
		entry("Don't calculate")!.run()
		expect(view.state.doc.toString()).toBe('Half: $\\frac12\\mathrel{=}$')
		expect(notices.at(-1)).toBe('Not calculated. Right-click the formula and choose Calculate to bring its answer back.')
		await settle()
		expect(answerIn(view)).toBeNull()

		expect(rightClick(hostsOf(view)[0])).toBe(true)
		expect(menus.at(-1)!.map((item) => item.title)).toEqual(['Calculate'])
		entry('Calculate')!.run()
		expect(view.state.doc.toString()).toBe('Half: $\\frac12=$')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 0.5')
		// Each its own undo step.
		undo(view)
		expect(view.state.doc.toString()).toBe('Half: $\\frac12\\mathrel{=}$')
		undo(view)
		expect(view.state.doc.toString()).toBe('Half: $\\frac12=$')
	})

	test('a display block: its answer’s menu, inside the block, writes the mark; the block’s right-click takes it back', async () => {
		const view = note('Sum\n\n$$\n1 + 2 \\cdot 3 =\n$$\n\nafter|')
		await settle()
		expect(rightClick(answerIn(view)!)).toBe(true)
		expect(menus.at(-1)!.map((item) => item.title)).toEqual(['Insert the answer · Tab', 'Copy the value', "Don't calculate"])
		entry("Don't calculate")!.run()
		expect(view.state.doc.toString()).toBe('Sum\n\n$$\n1 + 2 \\cdot 3 \\mathrel{=}\n$$\n\nafter')
		await settle()
		expect(answerIn(view)).toBeNull()
		expect(rightClick(hostsOf(view)[0])).toBe(true)
		entry('Calculate')!.run()
		await settle()
		expect(view.state.doc.toString()).toBe('Sum\n\n$$\n1 + 2 \\cdot 3 =\n$$\n\nafter')
		expect(answerIn(view)?.textContent).toBe(' 7')
	})

	test('a formula followed by =: written `\\=`, which Markdown shows as =', async () => {
		const view = note('$\\log_2 8$ =|')
		await settle()
		rightClick(answerIn(view)!)
		entry("Don't calculate")!.run()
		expect(view.state.doc.toString()).toBe('$\\log_2 8$ \\=')
		rightClick(hostsOf(view)[0])
		entry('Calculate')!.run()
		expect(view.state.doc.toString()).toBe('$\\log_2 8$ =')
	})

	test('right-clicking a formula that has an answer opens its answer’s menu too', async () => {
		const view = note('$\\frac12$ =|')
		await settle()
		expect(rightClick(hostsOf(view)[0])).toBe(true)
		expect(menus.at(-1)!.map((item) => item.title)).toContain("Don't calculate")
	})

	test('a formula with neither an answer nor a mark keeps its own right-click; so does everything with Inline maths off', async () => {
		const view = note('Energy $E=mc^2$ here|')
		await settle()
		expect(rightClick(hostsOf(view)[0])).toBe(false)
		expect(menus).toEqual([])
		const marked = note('Half: $\\frac12\\mathrel{=}$|')
		settings.enabled = false
		expect(rightClick(hostsOf(marked)[0])).toBe(false)
		expect(menus).toEqual([])
	})

	test('a block in a list, drawn from its line’s start (before its indent): Calculate on it all the same', async () => {
		const marked = '- item\n\n  $$\n  2 + 3 \\mathrel{=}\n  $$\n\nafter'
		const view = note(`${marked}|`)
		await settle()
		// The premise: the maths editor's drawing starts at the line, not at the `$$` the formula starts at.
		expect(view.posAtDOM(hostsOf(view)[0])).toBe(marked.indexOf('  $$'))
		expect(rightClick(hostsOf(view)[0])).toBe(true)
		entry('Calculate')!.run()
		expect(view.state.doc.toString()).toBe('- item\n\n  $$\n  2 + 3 =\n  $$\n\nafter')
	})

	test('in an open field, MathLive’s own right-click: never this menu', async () => {
		const view = note('Half: |$\\frac12\\mathrel{=}$')
		await settle()
		keyInNote(view, 'ArrowRight')
		// The premise: the formula is open in its field.
		const [field] = fieldsOf(view)
		expect(field).toBeDefined()
		rightClick(field as unknown as Element)
		expect(menus).toEqual([])
	})

	test('with Live Preview’s answers hidden (note variables still shown), a formula keeps its own right-click', async () => {
		settings.livePreview = false
		const view = note('Half: $\\frac12=$|')
		await settle()
		// The premise: the formula is drawn and its answer, hidden, worked out all the same.
		expect(hostsOf(view).length).toBe(1)
		expect(answerIn(view)).toBeNull()
		expect(rightClick(hostsOf(view)[0])).toBe(false)
		expect(menus).toEqual([])
	})

	test('a Calculate whose note changed after the menu opened writes nothing', async () => {
		const view = note('Half: $\\frac12\\mathrel{=}$|')
		await settle()
		rightClick(hostsOf(view)[0])
		view.dispatch({ changes: { from: 0, insert: 'A ' } })
		entry('Calculate')!.run()
		expect(view.state.doc.toString()).toBe('A Half: $\\frac12\\mathrel{=}$')
		expect(notices.at(-1)).toBe('The note changed meanwhile, so nothing was written. Open the menu again.')
	})
})

describe('the editor menu’s Calculate, for a calculation without a formula', () => {
	/** The editor-menu handler `registerCalculateInEditorMenu` registers, called as Obsidian calls it. */
	function editorMenu() {
		let handler: ((menu: RecordingMenu, editor: { cm: View }) => void) | null = null
		const host = {
			settings: plugin.settings,
			app: { workspace: { on: (_name: string, callback: typeof handler) => (handler = callback) } },
			registerEvent: () => {}
		}
		registerCalculateInEditorMenu(host as never)
		return (view: View) => {
			const menu = new RecordingMenu()
			handler!(menu, { cm: view })
			return menu.entries
		}
	}

	test('offered on the line of the cursor, which a right-click moves there; writes the = again', async () => {
		const open = editorMenu()
		const view = note('Intro\n\nI had 2 + 2 \\=\n\nafter')
		view.dispatch({ selection: { anchor: 10 } })
		const entries = open(view)
		expect(entries.map((item) => item.title)).toEqual(['Calculate'])
		entries[0].run()
		expect(view.state.doc.toString()).toBe('Intro\n\nI had 2 + 2 =\n\nafter')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 4')
	})

	test('not on a line holding nothing to take back, nor with Inline maths off', () => {
		const open = editorMenu()
		const view = note('Intro\n\nI had 2 + 2 \\=\n\nafter')
		view.dispatch({ selection: { anchor: 2 } })
		expect(open(view)).toEqual([])
		view.dispatch({ selection: { anchor: 10 } })
		settings.enabled = false
		expect(open(view)).toEqual([])
	})

	test('a plain calculation’s Don’t calculate says where its way back is', async () => {
		const view = note('Total: 2 + 2 =|')
		await settle()
		rightClick(answerIn(view)!)
		entry("Don't calculate")!.run()
		expect(view.state.doc.toString()).toBe('Total: 2 + 2 \\=')
		expect(notices.at(-1)).toBe('Not calculated. Right-click the line and choose Calculate to bring its answer back.')
	})
})

describe('Reading view: the formula’s right-click', () => {
	/** A note shown in a Reading view, its one formula drawn and bound as the post-processor binds it, and its file. */
	async function reading(text: string) {
		const { MarkdownView } = await import('obsidian')
		const file = { path: 'Note.md', text }
		const containerEl = window.document.createElement('div') as unknown as HTMLElement
		window.document.body.appendChild(containerEl as never)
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
		setAnswerMenuHost({ app: readingApp as never, service: { ...service, scan } as never, enabled: () => true, commandId: (id) => `project-oxidian:${id}` })
		const noteScan = scan(text)
		const maths = containerEl.appendChild(window.document.createElement('span') as unknown as HTMLElement)
		maths.className = 'math is-loaded'
		const { answers } = service.evaluate(noteScan)
		// (As the post-processor records it, for the answers' own menus.)
		rememberDrawnText(answers, text)
		bindFormulaMenu(maths, noteScan.maths![0], answers, text)
		return { file, maths, containerEl }
	}

	afterEach(() => {
		for (const container of window.document.body.querySelectorAll('div')) container.remove()
	})

	test('Calculate is written into the note’s file', async () => {
		const { file, maths } = await reading('Intro\n\n$$\n1 + 2 \\mathrel{=}\n$$')
		expect(rightClick(maths)).toBe(true)
		entry('Calculate')!.run()
		await settle()
		expect(file.text).toBe('Intro\n\n$$\n1 + 2 =\n$$')
	})

	test('a formula with an answer opens its answer’s menu, whose Don’t calculate is written into the file', async () => {
		const { file, maths } = await reading('Intro\n\n$\\frac12$ =')
		rightClick(maths)
		entry("Don't calculate")!.run()
		await settle()
		expect(file.text).toBe('Intro\n\n$\\frac12$ \\=')
	})

	test('nothing where the note changed since it was drawn: the places are stale', async () => {
		const { file, maths } = await reading('Intro\n\n$$\n1 + 2 \\mathrel{=}\n$$')
		file.text = 'Intro, edited\n\n$$\n1 + 2 \\mathrel{=}\n$$'
		expect(rightClick(maths)).toBe(false)
		expect(menus).toEqual([])
	})

	/** Obsidian's drawing of a formula, MathJax's, which holds its maths as text. */
	const drawn = (latex: string) => `<span class="math math-inline is-loaded"><mjx-container>${latex}</mjx-container></span>`

	/**
	 * Hands a section to the Reading view post-processor as Obsidian does: `html` drawn from the note's line `line`,
	 * in a new paragraph of the view. `formula`, if given, is put in its place: a formula's element drawn before.
	 */
	function drawSection(containerEl: HTMLElement, text: string, line: number, html: string, formula?: Element): HTMLElement {
		const section = containerEl.appendChild(window.document.createElement('p') as unknown as HTMLElement)
		section.innerHTML = html
		if (formula) section.querySelector('.math')!.replaceWith(formula as never)
		const settings = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' }
		const postProcess = variablesReadingView({ settings: { data: { variables: settings, math: settings } } } as never, {
			...service,
			scan: (noteText: string) => scan(noteText)
		} as never)
		void postProcess(section, { sourcePath: 'Note.md', getSectionInfo: () => ({ text, lineStart: line, lineEnd: line }) } as never)
		return section
	}

	test('bound by the post-processor itself, each drawn formula to its own place in the note', async () => {
		const text = 'One $1 + 1\\mathrel{=}$ and two $2 + 2\\mathrel{=}$'
		const { file, containerEl } = await reading(text)
		const section = drawSection(containerEl, text, 0, `One ${drawn('1+1=')} and two ${drawn('2+2=')}`)

		// The second formula: its own mark is taken back, not the first's.
		expect(rightClick(section.querySelectorAll('.math')[1])).toBe(true)
		entry('Calculate')!.run()
		await settle()
		expect(file.text).toBe('One $1 + 1\\mathrel{=}$ and two $2 + 2=$')
	})

	test('drawn again with the element drawn before (Obsidian’s recycler): one menu, for the formula as drawn last', async () => {
		const { file, containerEl } = await reading('Intro\n\n$\\frac12=$')
		const formula = drawSection(containerEl, file.text, 2, drawn('½=')).querySelector('.math')!
		// Changed above it in another pane: Obsidian draws the section again, with the formula's element (its LaTeX
		// is the same), before the post-processor runs.
		file.text = 'Intro, edited\n\n$\\frac12=$'
		drawSection(containerEl, file.text, 2, drawn('½='), formula)

		rightClick(formula)
		expect(menus.length).toBe(1)
		// The answer as drawn last, so its place is the note's now and Don't calculate is written there.
		entry("Don't calculate")!.run()
		await settle()
		expect(file.text).toBe('Intro, edited\n\n$\\frac12\\mathrel{=}$')
	})
})
