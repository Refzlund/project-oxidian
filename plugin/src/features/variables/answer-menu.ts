/*
	──────────────────────────────
	         The answer menu
	──────────────────────────────
	What maths can do, offered at the moment it's needed: on an answer that came out in the wrong shape.
	Right-click an answer (or the ⋯ that shows while the mouse is over it, or press and hold it on a touch
	screen) for a menu of what applies to it (`answer-actions.ts`): insert it, show it as a fraction or a
	decimal, every solution of its equation, convert its unit, its steps, copy it, not calculate it. A
	right-click on a formula opens its answer's menu too, or "Calculate" where it isn't (`formula-menu.ts`).

	Every place that draws an answer binds its element here (`bindAnswerMenu`), with how its text is edited:
	Live Preview through its editor, Reading view through the note's file, a drawing's text through the
	drawing (`drawings/text.ts`).

	→ KEY: each edit is one undo step, and is refused when the text changed since its places were worked
	  out (sync, another pane): every edit is placed by offsets, and a change anywhere before them moves
	  what they point at. Reading view keeps a drawn section while its own lines are unchanged, so its
	  answers' places are checked against the text they were drawn from (`rememberDrawnText`).
	→ NOTE: the menu follows the Inline maths setting: off, no answer is drawn, and none opens a menu.
	→ NOTE: the ⋯ is one button per window, placed over the answer the mouse is on, not a child of the
	  answer: an answer's element holds exactly its text, which Tab, tests and copies read.
	→ GOTCHA: a touch screen's press and hold is followed by the touch's compatibility mouse events on some
	  systems; Live Preview's answer writes itself on a mouse press, so the press right after a hold is
	  swallowed here, at the answer, before Live Preview's listener sees it.
*/

import type { EditorView } from '@codemirror/view'
import { Component, FuzzySuggestModal, MarkdownRenderer, MarkdownView, Menu, Modal, Notice, type App, type FuzzyMatch, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { isHeldEnter } from '../../shared/held-enter'
import { titleWithShortcut } from '../drawings/menu-shortcut'
import type { FractionSize } from '../math/notation-symbols'
import { workingCallout } from '../math/steps/print'
import type { Working } from '../math/steps/working'
import { answerActions, type AnswerAction, type AnswerFacts, type AnswerPlace } from './answer-actions'
import { conversionChange, unitName, type TextChange } from './convert-to'
import type { Answer, Evaluation } from './evaluate'
import type { VariablesService } from './service'
import { holdsWhileOpen } from '../../shared/held-work'

/** A place an answer is drawn: what its menu may do there, and how its text is changed. */
export interface AnswerSite extends AnswerFacts {
	/** Applies changes to the place's text as one undo step; refused when the calculation changed meanwhile. */
	apply(changes: TextChange[]): void
	/**
	 * Writes the answer as Tab (or Alt-click, `asLatex`) does there, its fractions at `fraction` (the settings' size
	 * when absent); without it, the entry's change is applied.
	 */
	insert?(asLatex: boolean, fraction?: FractionSize): void
	/** Whether Tab writes the answer there (Live Preview), so the entry names the key. */
	tabInserts: boolean
	/** The note the answer is in, which its steps are drawn for. */
	sourcePath: string
	/** The answer as it stands now, where the element's own can be out of date (Live Preview: `editorSite`). */
	answer?: Answer
}

/** What the menu needs of the plugin: set while it is loaded (`registerAnswerMenu`). */
interface MenuHost {
	/** For the workspace (Reading view's note), the vault (its file), hotkeys and modals. */
	app: App
	/** Works out a Reading view note's assignments, for "Show all solutions". */
	service: VariablesService
	/** The Inline maths setting, read when a menu would open. */
	enabled(): boolean
	/** A command's full id, as its hotkey is kept under (`project-oxidian:toggle-exact-answer`). */
	commandId(id: string): string
}

/** The plugin while it is loaded; null before and after, when no menu opens. */
let host: MenuHost | null = null

/**
 * Reading view's answers, with the note's text they were placed in when their section was drawn. Reading
 * view keeps a section it has drawn while its own lines are unchanged, so its answers' places go stale
 * when lines above it change: the text they were placed in is what an edit is checked against.
 */
const drawnFrom = new WeakMap<Answer, string>()

/**
 * @description Records the note's text a section's answers were placed in, for their menus (`readingSite`).
 * Side effect: remembered as long as the answers are.
 * @param text - the note's text as the section was drawn from it
 */
export function rememberDrawnText(answers: readonly Answer[], text: string) {
	for (const answer of answers) drawnFrom.set(answer, text)
}

/**
 * @description Turns the answer menu on for the plugin's life. Side effects: sets the menu's host; on
 * unload, clears it and removes the ⋯ buttons.
 */
export function registerAnswerMenu(plugin: OxidianPlugin, service: VariablesService) {
	host = {
		app: plugin.app,
		service,
		enabled: () => plugin.settings.data.math.enabled,
		commandId: (id) => `${plugin.manifest.id}:${id}`
	}
	plugin.register(() => {
		host = null
		for (const dots of allDots) dots.remove()
		allDots.clear()
	})
}

/** Whether a menu would open now: the plugin is loaded and the Inline maths setting is on. */
export const answerMenuOn = (): boolean => !!host?.enabled()

/**
 * @description Sets the host by hand, for tests; null clears it.
 * @param testHost - what the menu needs (`MenuHost`)
 */
export function setAnswerMenuHost(testHost: MenuHost | null) {
	host = testHost
}

/*
	──────────────────────────────
	      Binding an answer
	──────────────────────────────
*/

/** How long a touch is held before the menu opens, in milliseconds (as long a press as the system's own menus take). */
const holdMs = 500
/** How far a held touch may move and still count as held, in pixels: further is a scroll. */
const holdSlop = 10
/** For how long after a hold opened the menu the press that follows is swallowed, in milliseconds. */
const afterHoldMs = 800

/**
 * @description Gives an answer's element its menu: right-click, the ⋯ shown while a mouse is over it, and
 * press and hold on a touch screen. Side effects: listeners on `el`.
 * @param siteOf - where the answer is, asked when the menu opens (so it sees the text as it is then); by
 *   default, Reading view's note that the element is in (`readingSite`)
 */
export function bindAnswerMenu(el: HTMLElement, answer: Answer, siteOf: () => AnswerSite | null = () => readingSite(el, answer)) {
	const open = (at: { x: number; y: number }) => openAnswerMenu(el, answer, siteOf, at)
	let heldAt = 0

	el.addEventListener('contextmenu', (event) => {
		if (!host?.enabled()) return
		event.preventDefault()
		event.stopPropagation()
		// Android sends its own `contextmenu` for the hold that already opened the menu.
		if (Date.now() - heldAt > afterHoldMs) open({ x: event.clientX, y: event.clientY })
	})

	let hold: { timer: number; x: number; y: number } | null = null
	const cancelHold = () => {
		if (hold) window.clearTimeout(hold.timer)
		hold = null
	}
	el.addEventListener('pointerdown', (event) => {
		if (event.pointerType === 'mouse' || !host?.enabled()) return
		cancelHold()
		const { clientX: x, clientY: y } = event
		const timer = window.setTimeout(() => {
			hold = null
			heldAt = Date.now()
			open({ x, y })
		}, holdMs)
		hold = { timer, x, y }
	})
	el.addEventListener('pointermove', (event) => {
		if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > holdSlop) cancelHold()
	})
	for (const kind of ['pointerup', 'pointercancel'] as const) el.addEventListener(kind, cancelHold)
	// Before Live Preview's own press on the answer, which would write it (see the GOTCHA above).
	for (const kind of ['mousedown', 'click'] as const) {
		el.addEventListener(
			kind,
			(event) => {
				if (Date.now() - heldAt > afterHoldMs) return
				event.preventDefault()
				event.stopImmediatePropagation()
			},
			{ capture: true }
		)
	}

	el.addEventListener('pointerenter', (event) => {
		if (event.pointerType === 'mouse' && host?.enabled()) showDots(el, open)
	})
	el.addEventListener('pointerleave', () => hideDotsSoon(el))
}

/**
 * @description Opens an answer's menu at `at`, with what applies to it there. Side effect: the menu.
 * @returns whether a menu opened (not with the plugin unloaded, Inline maths off, an answer no longer on the
 *   page, or nothing to offer)
 */
export function openAnswerMenu(el: HTMLElement, answer: Answer, siteOf: () => AnswerSite | null, at: { x: number; y: number }): boolean {
	const current = host
	// (An answer drawn again since the ⋯ was shown for it is gone from the page, and so is what it answered.)
	if (!current?.enabled() || !el.isConnected) return false
	const site = siteOf()
	const actions = site ? answerActions(site.answer ?? answer, site) : []
	if (!site || actions.length === 0) return false
	// (The ⋯ is for opening the menu: once it is open, it would stay over an answer its entry may take away.)
	hideAnswerDots(el.ownerDocument)
	const menu = new Menu()
	for (const action of actions) {
		menu.addItem((item) =>
			item
				.setTitle(entryTitle(current, site, action))
				.setIcon(entryIcons[action.id])
				.setSection(entrySections[action.id])
				.onClick(() => runAction(current, site, action))
		)
	}
	menu.showAtPosition(at, el.ownerDocument)
	return true
}

/** Each entry's icon (Lucide's names, as Obsidian takes them). */
const entryIcons: Record<AnswerAction['id'], string> = {
	insert: 'lucide-corner-down-left',
	'insert-latex': 'lucide-sigma',
	'insert-latex-other': 'lucide-sigma',
	exact: 'lucide-divide',
	'all-solutions': 'lucide-list',
	convert: 'lucide-ruler',
	'show-steps': 'lucide-list-ordered',
	'write-steps': 'lucide-list-plus',
	copy: 'lucide-copy',
	'dont-calculate': 'lucide-calculator'
}

/** Which group of the menu each entry is in: writing it, reshaping it, its working, copying it, not calculating it. */
const entrySections: Record<AnswerAction['id'], string> = {
	insert: 'insert',
	'insert-latex': 'insert',
	'insert-latex-other': 'insert',
	exact: 'shape',
	'all-solutions': 'shape',
	convert: 'shape',
	'show-steps': 'steps',
	'write-steps': 'steps',
	copy: 'copy',
	'dont-calculate': 'calculate'
}

/** The command an entry does the work of, whose hotkey it names (`exact-toggle.ts`, `steps-command.ts`, `index.ts`). */
const entryCommands: Partial<Record<AnswerAction['id'], string>> = {
	'insert-latex': 'insert-answer-as-latex',
	exact: 'toggle-exact-answer',
	'write-steps': 'write-steps'
}

/** An entry's title, with its key at the right: Tab where Tab writes the answer, else its command's hotkey, if any. */
function entryTitle(current: MenuHost, site: AnswerSite, action: AnswerAction): string | DocumentFragment {
	const command = entryCommands[action.id]
	const keys = action.id === 'insert' && site.tabInserts ? ['Tab'] : command ? commandHotkey(current.app, current.commandId(command)) : null
	return keys ? titleWithShortcut(action.label, keys) : action.label
}

/** A hotkey as Obsidian keeps it. */
interface Hotkey {
	modifiers: string[]
	key: string
}

/**
 * @description The first hotkey a command has, the user's own or else its default, as keys for
 * `titleWithShortcut` (`['Mod', 'Shift', 'E']`); null when it has none.
 * → NOTE: Obsidian's hotkey manager isn't published (checked in 1.15.1); if it moves, entries just show no key.
 */
export function commandHotkey(app: App, commandId: string): string[] | null {
	const manager = (app as unknown as { hotkeyManager?: { getHotkeys?(id: string): Hotkey[] | undefined; getDefaultHotkeys?(id: string): Hotkey[] | undefined } })
		.hotkeyManager
	const [first] = manager?.getHotkeys?.(commandId) ?? manager?.getDefaultHotkeys?.(commandId) ?? []
	if (!first) return null
	return [...first.modifiers, first.key.length === 1 ? first.key.toUpperCase() : first.key]
}

/** Does what an entry says. Side effects: the text, a modal, or the clipboard. */
function runAction(current: MenuHost, site: AnswerSite, action: AnswerAction) {
	switch (action.id) {
		case 'insert':
		case 'insert-latex':
			if (site.insert) site.insert(action.id === 'insert-latex')
			else site.apply([action.change])
			return
		case 'insert-latex-other':
			if (site.insert) site.insert(true, action.fraction)
			else site.apply([action.change])
			return
		case 'exact':
		case 'all-solutions':
		case 'write-steps':
			site.apply([action.change])
			return
		case 'dont-calculate':
			site.apply([action.change])
			new Notice(notCalculatedNotice(site))
			return
		case 'convert': {
			const query = site.place?.query
			if (!query) return
			new UnitModal(current.app, action.units, (unit) => {
				const change = conversionChange(query, unit)
				if (change) site.apply([change])
			}).open()
			return
		}
		case 'show-steps':
			new StepsModal(current.app, action.working, site.sourcePath).open()
			return
		case 'copy':
			navigator.clipboard.writeText(action.text).then(
				() => new Notice(`Copied ${action.text}`),
				(error: unknown) => new Notice(`Couldn't copy the value: ${error instanceof Error ? error.message : String(error)}`)
			)
	}
}

/**
 * @description What "Don't calculate" says once it has written its mark: that the answer is gone, and where to
 * bring it back (`formula-menu.ts`). A formula has its own right-click; plain text has the editor's menu, which
 * only Live Preview shows.
 * @param site - where the answer was
 */
export function notCalculatedNotice(site: AnswerSite): string {
	const query = site.place?.query
	if (query?.latex || query?.maths) return 'Not calculated. Right-click the formula and choose Calculate to bring its answer back.'
	if (site.tabInserts) return 'Not calculated. Right-click the line and choose Calculate to bring its answer back.'
	return 'Not calculated. To bring its answer back, edit the note, right-click the line and choose Calculate.'
}

/*
	──────────────────────────────
	        Where answers are
	──────────────────────────────
*/

/** `changes` made to `text`; they don't overlap, and each is at its place in `text` as given. */
export function applyChanges(text: string, changes: readonly TextChange[]): string {
	let result = text
	for (const { from, to, insert } of [...changes].sort((a, b) => b.from - a.from)) result = result.slice(0, from) + insert + result.slice(to)
	return result
}

/**
 * Says that an edit was refused because the text changed since its places were worked out (another pane,
 * sync): every edit is placed by offsets in the text as it was, so any change could move what they point at.
 */
export const refuseStale = () => new Notice('The note changed meanwhile, so nothing was written. Open the menu again.')

/** The site of an answer that can only be read (copied, its steps shown): nothing to write into. */
const readOnlySite = (sourcePath: string): AnswerSite => ({
	place: null,
	writesBlocks: false,
	writesLatex: false,
	assignments: [],
	answerOf: () => ({ error: 'Nothing is written here' }),
	tabInserts: false,
	sourcePath,
	apply: () => {}
})

/** The facts an evaluation gives a place: its assignments, and how it works a calculation out. */
const evaluationFacts = (evaluation: Evaluation | undefined): Pick<AnswerFacts, 'assignments' | 'answerOf'> => ({
	assignments: evaluation?.assignments ?? [],
	answerOf: evaluation ? (query) => evaluation.answer(query) : () => ({ error: 'The note is not evaluated' })
})

/**
 * @description An answer in a Live Preview editor, as the editor draws it now: edits go through the editor,
 * each its own undo step, and are refused when the note changed after the menu opened.
 * → GOTCHA: an answer's element outlives edits that leave it looking the same (`AnswerWidget.eq`: same text,
 *   same place), so the answer it was drawn for can be out of date; the editor's last evaluation is asked
 *   for the answer at that place now.
 * @param answer - the answer the element was drawn for
 * @param options.evaluation - the note as the editor last drew it
 * @param options.inCode - whether the answer is in code, by the editor's syntax tree
 * @param options.writesLatex - whether Alt-click writes it as LaTeX there
 * @param options.insert - Live Preview's own Tab and click, for that answer
 * @returns null when the editor shows no answer there any more
 */
export function editorSite(
	view: EditorView,
	answer: Answer,
	options: {
		evaluation: Evaluation | undefined
		inCode: boolean
		writesLatex: boolean
		sourcePath: string
		insert: (answer: Answer, asLatex: boolean, fraction?: FractionSize) => void
	}
): AnswerSite | null {
	const now = options.evaluation?.answers.find(({ query, result }) => query.answerAt === answer.query.answerAt && 'value' in result)
	if (!now) return null
	const text = view.state.doc.toString()
	const unchanged = () => view.state.doc.toString() === text
	return {
		answer: now,
		place: { text, query: now.query, inCode: options.inCode },
		writesBlocks: true,
		writesLatex: options.writesLatex,
		...evaluationFacts(options.evaluation),
		tabInserts: true,
		sourcePath: options.sourcePath,
		insert: (asLatex, fraction) => {
			if (unchanged()) options.insert(now, asLatex, fraction)
			else refuseStale()
		},
		apply: (changes) => {
			if (!unchanged()) return refuseStale()
			// Its own undo step: history joins only typing and deleting (`input.type`, `delete`) to the step before.
			view.dispatch({ changes, userEvent: 'input.answer-menu' })
		}
	}
}

/**
 * @description An answer in Reading view: edits go into the note's file, which Reading view then draws
 * again. Read-only (copy and steps) where the note changed since the answer was drawn (`rememberDrawnText`),
 * for an answer in an embedded note (its own note, not the one shown), and where the element is in no
 * note's view, as in a hover preview.
 * @returns null when the menu isn't on (no host)
 */
export function readingSite(el: HTMLElement, answer: Answer): AnswerSite | null {
	const current = host
	if (!current) return null
	const text = drawnFrom.get(answer)
	const note = readingNote(current, el)
	if (!note) return readOnlySite('')
	const writer = text === undefined ? null : readingWriter(el, text)
	if (text === undefined || !writer) return readOnlySite(note.file.path)

	const place: AnswerPlace = { text, query: answer.query, inCode: !!answer.query.inCode }
	const { service } = current
	return {
		place,
		writesBlocks: true,
		writesLatex: !place.inCode,
		...evaluationFacts(service.evaluate(service.scan(text, writer.path), writer.path)),
		tabInserts: false,
		sourcePath: writer.path,
		apply: writer.apply
	}
}

/** The note Reading view shows an element in, with its file; null where it is in none (a hover preview). */
function readingNote(current: MenuHost, el: HTMLElement): { view: MarkdownView; file: TFile } | null {
	const view = current.app.workspace
		.getLeavesOfType('markdown')
		.map((leaf) => leaf.view)
		.find((candidate): candidate is MarkdownView => candidate instanceof MarkdownView && candidate.containerEl.contains(el))
	const file = view?.file ?? null
	return view && file ? { view, file } : null
}

/**
 * @description How a change is written into the note Reading view shows an element in: into its file, which Reading
 * view then draws again, refused when the file changed meanwhile (`refuseStale`). Null where nothing may be written:
 * the note changed since the element was drawn from `text`, the element is in an embedded note (its own note, not
 * the one shown), in no note's view (a hover preview), or the menu isn't on.
 * @param text - the note's text as the element was drawn from it
 */
export function readingWriter(el: HTMLElement, text: string): { path: string; apply(changes: TextChange[]): void } | null {
	const current = host
	const note = current && readingNote(current, el)
	if (!current || !note) return null
	const { view, file } = note
	const embedded = el.closest('.internal-embed, .markdown-embed')
	if ((embedded && view.containerEl.contains(embedded)) || view.getViewData() !== text) return null
	return {
		path: file.path,
		apply: (changes) => {
			current.app.vault
				.process(file, (now) => {
					if (now === text) return applyChanges(now, changes)
					refuseStale()
					return now
				})
				.catch((error: unknown) => {
					console.error('Project Oxidian: could not write the answer menu’s change', error)
					new Notice(`Couldn't write to ${file.path}: ${error instanceof Error ? error.message : String(error)}`)
				})
		}
	}
}

/**
 * @description An answer in a drawing's text: edits go into that text through the drawing, as one step of
 * its undo history; nothing is written where the drawing gives no way to (`edit` missing).
 * @param options.text - the text, as drawn
 * @param options.query - the calculation, placed in that text (the answer's own is placed in the note)
 * @param options.evaluation - the note's evaluation, which the drawing's answers come from
 * @param options.edit - changes the text: takes what to make of it, or null to leave it
 */
export function drawingTextSite(
	answer: Answer,
	options: {
		text: string
		query: AnswerPlace['query']
		evaluation: Evaluation | undefined
		sourcePath: string
		edit: ((change: (text: string) => string | null) => void) | undefined
	}
): AnswerSite {
	const { edit } = options
	const place: AnswerPlace = { text: options.text, query: options.query, inCode: false }
	return {
		place: edit ? place : null,
		writesBlocks: false,
		writesLatex: true,
		...evaluationFacts(options.evaluation),
		tabInserts: false,
		sourcePath: options.sourcePath,
		apply: (changes) =>
			edit?.((now) => {
				if (now === place.text) return applyChanges(now, changes)
				refuseStale()
				return null
			})
	}
}

/*
	──────────────────────────────
	      The ⋯ beside an answer
	──────────────────────────────
*/

/** The ⋯ button of one window, and the answer it is shown for. */
interface Dots {
	/** The button, on the window's page while the plugin is loaded. */
	button: HTMLButtonElement
	/** The answer's element it is shown beside; null while hidden. */
	answer: HTMLElement | null
	/** Opens that answer's menu at a point; null while hidden. */
	open: ((at: { x: number; y: number }) => void) | null
	/** The pending hide after the mouse left (`hideDotsSoon`). */
	hideTimer: number
	/** Takes the button and its window's listener away (the plugin unloading). */
	remove(): void
}

/** Each window's ⋯, by its document (a pop-out window has its own). */
const dotsOf = new WeakMap<Document, Dots>()
/** Every window's ⋯, to take them all away when the plugin unloads (a closed pop-out's is held until then: a button). */
const allDots = new Set<Dots>()
/** How long the ⋯ stays after the mouse leaves the answer, in milliseconds: time to reach it. */
const dotsLinger = 300

/** The ⋯ of an element's window, made on first use. */
function dotsFor(doc: Document): Dots {
	const existing = dotsOf.get(doc)
	if (existing) return existing
	const button = doc.createElement('button')
	button.className = 'oxidian-answer-more'
	button.type = 'button'
	button.textContent = '⋯'
	button.setAttribute('aria-label', 'More for this answer')
	// Scrolling moves the answer away from where the button was placed.
	const onScroll = () => hideDots(dots)
	const dots: Dots = {
		button,
		answer: null,
		open: null,
		hideTimer: 0,
		remove: () => {
			hideDots(dots)
			doc.removeEventListener('scroll', onScroll, { capture: true })
			button.remove()
			dotsOf.delete(doc)
		}
	}
	// Pressing it mustn't take the focus or move the cursor out of the note.
	button.addEventListener('mousedown', (event) => {
		event.preventDefault()
		event.stopPropagation()
	})
	button.addEventListener('click', (event) => {
		event.preventDefault()
		event.stopPropagation()
		const box = button.getBoundingClientRect()
		const open = dots.open
		hideDots(dots)
		open?.({ x: box.left, y: box.bottom })
	})
	button.addEventListener('pointerenter', () => window.clearTimeout(dots.hideTimer))
	button.addEventListener('pointerleave', () => {
		if (dots.answer) hideDotsSoon(dots.answer)
	})
	doc.addEventListener('scroll', onScroll, { capture: true, passive: true })
	doc.body.appendChild(button)
	dotsOf.set(doc, dots)
	allDots.add(dots)
	return dots
}

/** Shows the ⋯ just after an answer, for its menu. */
function showDots(el: HTMLElement, open: (at: { x: number; y: number }) => void) {
	const dots = dotsFor(el.ownerDocument)
	window.clearTimeout(dots.hideTimer)
	dots.answer = el
	dots.open = open
	const box = el.getBoundingClientRect()
	dots.button.style.left = `${box.right + 2}px`
	dots.button.style.top = `${box.top + box.height / 2}px`
	dots.button.classList.add('is-shown')
}

/** Hides the ⋯ of an answer after a moment, unless the mouse reaches the ⋯ or the answer again. */
function hideDotsSoon(el: HTMLElement) {
	const dots = dotsOf.get(el.ownerDocument)
	if (!dots || dots.answer !== el) return
	window.clearTimeout(dots.hideTimer)
	dots.hideTimer = window.setTimeout(() => hideDots(dots), dotsLinger)
}

/**
 * @description Hides a window's ⋯, if it shows: once a menu is open, as an entry may take its answer away (Don't
 * calculate), and the mouse then never leaves the answer to hide it.
 * @param doc - the window's document
 */
export function hideAnswerDots(doc: Document) {
	const dots = dotsOf.get(doc)
	if (dots) hideDots(dots)
}

/** Hides a window's ⋯ now. */
function hideDots(dots: Dots) {
	window.clearTimeout(dots.hideTimer)
	dots.button.classList.remove('is-shown')
	dots.answer = null
	dots.open = null
}

/*
	──────────────────────────────
	      The menu's two modals
	──────────────────────────────
*/

/** "Convert to…": the units a quantity can be written in, searched by symbol or name. */
class UnitModal extends FuzzySuggestModal<string> {
	constructor(
		app: App,
		private readonly units: string[],
		private readonly chosen: (unit: string) => void
	) {
		super(app)
		this.setPlaceholder('Convert to…')
	}

	/** The units of the answer's kind, in the unit table's order. */
	getItems(): string[] {
		return this.units
	}

	/** A unit as searched: its symbol and its full name (`mi mile`). */
	getItemText(unit: string): string {
		const name = unitName(unit)
		return name ? `${unit} ${name}` : unit
	}

	/** A held Enter chooses nothing: it may still be the one that opened this. */
	selectSuggestion(value: FuzzyMatch<string>, evt: MouseEvent | KeyboardEvent): void {
		if (!isHeldEnter(evt)) super.selectSuggestion(value, evt)
	}

	/** Writes ` in <unit>` before the calculation's `=`. */
	onChooseItem(unit: string): void {
		this.chosen(unit)
	}
}

/** "Show the steps": an answer's working, drawn as maths, as it would be written into the note. */
class StepsModal extends Modal {
	readonly #component = new Component()

	constructor(
		app: App,
		private readonly working: Working,
		private readonly sourcePath: string
	) {
		super(app)
	}

	/** Draws the steps: the callout the note would get, unfolded. */
	onOpen(): void {
		holdsWhileOpen(this, 'the steps of an answer')
		this.setTitle('Steps')
		this.#component.load()
		const markdown = workingCallout(this.working)
			.split('\n')
			.slice(1)
			.map((line) => line.replace(/^> ?/, ''))
			.join('\n')
		void MarkdownRenderer.render(this.app, markdown, this.contentEl.createDiv({ cls: 'markdown-rendered' }), this.sourcePath, this.#component)
	}

	/** Lets go of what drawing the steps loaded. */
	onClose(): void {
		this.#component.unload()
		this.contentEl.empty()
	}
}
