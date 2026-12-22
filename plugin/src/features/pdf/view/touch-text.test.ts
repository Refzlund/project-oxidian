import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import { longPressDelay } from '../../../shared/long-press'
import { displayMatrix, toDisplay, toUser } from '../core/coords'
import type { PageGeometry, UserPoint } from '../core/types'
import { pageText, placeRuns, type PageText } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { placedText, trimmedStretch, type PlacedText, type Stretch } from './mark-ends'
import { PenWatch } from './pen-watch'
import { extendedFrom, stretchEnds, TouchText, wordAt } from './touch-text'

/*
	Selecting text with a finger (`touch-text.ts`): the word a long-press picks and how a drag extends it, on real
	PDF text (the corpus's `text` PDF, page 1: "Quarterly report", "Account number 1234-5678-9012", "Contact: Jane
	Doe, jane@example.com"); then the view's part, driven with a finger's events as Android sends them, in a page
	without the editor.
*/

/*
	→ GOTCHA: runes aren't compiled in a plain test (`watch.svelte.ts` reads `$effect` as a global), so `watch` gets a
	  stand-in that runs once, as an effect does when made.
*/
beforeAll(() => {
	Object.assign(globalThis, { $effect: Object.assign((fn: () => void) => fn(), { root: (fn: () => void) => (fn(), () => {}) }) })
})
afterAll(() => {
	delete (globalThis as { $effect?: unknown }).$effect
})

describe('the words a finger picks, on real PDF text', () => {
	let page: PageText
	let placed: PlacedText
	beforeAll(async () => {
		const pdf = await readWithPdfjs((await corpusFile('text')).bytes)
		page = pageText((await (await pdf.getPage(1)).getTextContent()) as never)
		await pdf.destroy()
		placed = placedText(page)
	})

	/** Where some words are in the page's text (their first occurrence). */
	const word = (words: string): Stretch => {
		const start = page.text.indexOf(words)
		if (start < 0) throw new Error(`“${words}” isn't on the page`)
		return { start, end: start + words.length }
	}
	/** A point inside a character's box, `share` of the way across, at mid-height. */
	const inside = (at: number, share = 0.5): UserPoint => {
		const [left, bottom, right, top] = placed.byOffset[at]!.box
		return { x: left + (right - left) * share, y: (bottom + top) / 2 }
	}
	const wordsOf = (stretch: Stretch | null) => (stretch ? page.text.slice(stretch.start, stretch.end) : null)

	test('a long-press anywhere in a word picks the whole word, never the space after it', () => {
		const report = word('report')
		expect(wordsOf(wordAt(placed, inside(report.start, 0.1)))).toBe('report')
		expect(wordsOf(wordAt(placed, inside(report.end - 1, 0.9)))).toBe('report')
		expect(wordsOf(wordAt(placed, inside(word('Account').start + 3)))).toBe('Account')
	})

	test('on a sign between words it picks that sign alone; on a number, the number between the dashes', () => {
		expect(wordsOf(wordAt(placed, inside(word(':').start)))).toBe(':')
		expect(wordsOf(wordAt(placed, inside(word('5678').start + 1)))).toBe('5678')
	})

	test('past a line’s end, the line’s last word', () => {
		const last = placed.byOffset[word('report').end - 1]!.box
		expect(wordsOf(wordAt(placed, { x: last[2] + 30, y: (last[1] + last[3]) / 2 }))).toBe('report')
	})

	test('moving the finger after a long-press extends the word to there, either way, whole characters', () => {
		const number = word('number')
		expect(wordsOf(extendedFrom(placed, number, word('5678').end))).toBe('number 1234-5678')
		expect(wordsOf(extendedFrom(placed, number, word('Account').start))).toBe('Account number')
		// (Inside the word: the word.)
		expect(wordsOf(extendedFrom(placed, number, number.start + 2))).toBe('number')
		// (Onto the space before it: the end rests on the last character, not the gap.)
		expect(wordsOf(extendedFrom(placed, number, number.end + 1))).toBe('number')
	})

	test('a text tool’s drag selects between where it began and the finger, either way, trimmed of space', () => {
		const from = word('Jane').start
		expect(wordsOf(trimmedStretch(placed, from, word('Doe').end))).toBe('Jane Doe')
		expect(wordsOf(trimmedStretch(placed, word('Doe').end, from))).toBe('Jane Doe')
		// (From a space to a space around a word: the word.)
		expect(wordsOf(trimmedStretch(placed, from - 1, word('Jane').end + 1))).toBe('Jane')
		// (Nothing but space between: nothing.)
		expect(trimmedStretch(placed, word('Jane').end, word('Jane').end + 1)).toBeNull()
	})
})

/* ── The view's part ───────────────────────────────────────────────────── */

const view = doc.defaultView as unknown as typeof globalThis
const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const matrix = displayMatrix(letter)

/** "Hello world" at (100, 500), 10 pt, 60 points wide, placed on its glyphs: "Hello" 0–15 along, "world" 18–60. */
const item: TextItem = { str: 'Hello world', dir: 'ltr', transform: [10, 0, 0, 10, 100, 500], width: 60, height: 10, fontName: 'f', hasEOL: false }
const placedPage = placeRuns(pageText({ items: [item], styles: {} }), [[0, 3, 6, 9, 12, 15, 18, 26, 34, 42, 50, 60]])

/** The client point of a page point: page 1 at the world's origin, zoom 1, so a world point is a client point. */
const client = (point: UserPoint) => {
	const shown = toDisplay(matrix, point)
	return { clientX: shown.x, clientY: shown.y }
}
/** Over "Hello", "world", and the page away from the text. */
const onHello = client({ x: 105, y: 503 })
const onWorld = client({ x: 158, y: 503 })
/** Before "Hello"'s first letter, where a text tool's drag over the whole line begins. */
const beforeHello = client({ x: 100.5, y: 503 })
const offText = client({ x: 300, y: 200 })

/**
 * A PDF view's editor element with page 1's text layer, the editor's canvas over it, and the finger's selection
 * listening; what it handed the view is recorded.
 */
function setup(options: { tool?: string; read?: () => Promise<PageText> } = {}) {
	const el = doc.body.createDiv({ cls: 'oxidian-pdf-editor' })
	// (As `render/page-layer.ts` lays the pages out under the editor's background.)
	const background = el.createDiv({ cls: 'oxidian-drawing-background' })
	const pages = background.createDiv({ cls: 'oxidian-pdf-pages' }).createDiv({ cls: 'oxidian-pdf-world' })
	const layer = pages.createDiv({ cls: 'oxidian-pdf-page', attr: { 'data-page': 1 } }).createDiv({ cls: 'textLayer oxidian-pdf-text' })
	const span = layer.createSpan({ text: 'Hello world', attr: { 'data-idx': 0 } })
	const canvas = el.createDiv({ cls: 'oxidian-drawing-canvas' })
	const calls = { cancelled: 0, read: 0, held: [] as boolean[] }
	const session = { activeTool: options.tool ?? 'select', camera: { x: 0, y: 0, zoom: 1 }, cancelPress: () => calls.cancelled++ }
	const pens = new PenWatch(() => true)
	const pdf = { arrangement: { slots: [{ page: { x: 0, y: 0, w: 612, h: 792 } }], matrices: [matrix] }, texts: { placed: options.read ?? (async () => placedPage) } }
	const text = new TouchText({
		el,
		session: session as never,
		opened: () => pdf as never,
		camera: () => session.camera,
		pagesPlaced: () => 0,
		worldAt: (x, y) => ({ x, y }),
		pageAt: (world) => ({ page: 1, point: toUser(matrix, world) }),
		// (On the words' line, left of 200: the text, as `pointsAtText` reads the text runs.)
		onText: (e) => session.activeTool === 'select' && e.clientX >= 100 && e.clientX <= 200 && Math.abs(e.clientY - onHello.clientY) < 10,
		holdPopup: (on) => calls.held.push(on),
		readSelection: () => calls.read++,
		pan: () => {},
		pens
	})
	const disposers: (() => void)[] = []
	const owner = {
		registerDomEvent: (target: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions) => {
			target.addEventListener(type, fn, opts)
			disposers.push(() => target.removeEventListener(type, fn, opts))
		},
		register: (fn: () => void) => void disposers.push(fn)
	} as unknown as Component
	pens.listen(owner, el)
	text.listen(owner)
	/** A finger's event on `target` (the canvas: the pointer tool's touches land on it), at a client point. */
	const finger = (type: string, at: { clientX: number; clientY: number }, target: Element = canvas, pointerType = 'touch') => {
		const e = new view.PointerEvent(type, { pointerId: 7, pointerType, button: 0, bubbles: true, cancelable: true, ...at })
		target.dispatchEvent(e)
		return e
	}
	/** A menu event, as Android sends one when its long-press fires; whether something kept it shut. */
	const menu = (at: { clientX: number; clientY: number }, target: Element = canvas) => {
		const e = new view.MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...at })
		target.dispatchEvent(e)
		return e.defaultPrevented
	}
	const selected = () => doc.getSelection()?.toString() ?? ''
	const handles = () => el.querySelector('.oxidian-pdf-handles.is-touch-selection')!
	return {
		el,
		span,
		canvas,
		session,
		calls,
		text,
		finger,
		menu,
		selected,
		handles,
		close: () => {
			disposers.forEach((fn) => fn())
			doc.getSelection()?.removeAllRanges()
			el.remove()
		}
	}
}

/** Lets the page's text be read (a promise) and the selection set. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('with the pointer tool, a finger’s long-press on text', () => {
	test('Android’s long-press (its menu) selects the word under the finger, the menu kept shut and the editor’s pan dropped', async () => {
		const { finger, menu, selected, calls, handles, close } = setup()
		finger('pointerdown', onHello)
		expect(menu(onHello)).toBe(true)
		await settle()
		expect(selected()).toBe('Hello')
		expect(calls.cancelled).toBe(1)
		// Moving the finger before letting go extends it.
		finger('pointermove', onWorld)
		expect(selected()).toBe('Hello world')
		finger('pointerup', onWorld)
		expect(handles().classList.contains('is-shown')).toBe(true)
		// (The pop-up reads it from the lift itself, `highlighter.ts`: nothing more is asked.)
		expect(calls.read).toBe(0)
		close()
	})

	test('held still without a system menu (iOS), the wait selects it', async () => {
		const { finger, selected, close } = setup()
		finger('pointerdown', onHello)
		await new Promise((resolve) => setTimeout(resolve, longPressDelay + 30))
		await settle()
		expect(selected()).toBe('Hello')
		finger('pointerup', onHello)
		close()
	})

	test('the lift after it is no tap: its click goes nowhere (a link under it isn’t followed)', async () => {
		const { el, finger, menu, canvas, close } = setup()
		finger('pointerdown', onHello)
		menu(onHello)
		await settle()
		finger('pointerup', onHello)
		const click = new view.PointerEvent('click', { pointerType: 'touch', bubbles: true, cancelable: true, ...onHello })
		let reached = false
		canvas.addEventListener('click', () => (reached = true))
		// (The pages' clicks listen on the editor's element too, after: `page-pointer.ts`, which follows links.)
		let pagesHeard = false
		el.addEventListener('click', () => (pagesHeard = true), { capture: true })
		canvas.dispatchEvent(click)
		expect(reached).toBe(false)
		expect(pagesHeard).toBe(false)
		close()
	})

	test('on a control over the pages (the pop-up), a long-press is the control’s: no word, no menu kept shut', async () => {
		const { el, finger, menu, selected, close } = setup()
		const swatch = el.createDiv({ cls: 'oxidian-pdf-popup' }).createDiv()
		finger('pointerdown', onHello, swatch)
		expect(menu(onHello, swatch)).toBe(false)
		await new Promise((resolve) => setTimeout(resolve, longPressDelay + 30))
		expect(selected()).toBe('')
		finger('pointerup', onHello, swatch)
		close()
	})

	test('off the text, a long-press is the editor’s menu', async () => {
		const { finger, menu, selected, close } = setup()
		finger('pointerdown', offText)
		expect(menu(offText)).toBe(false)
		await settle()
		expect(selected()).toBe('')
		finger('pointerup', offText)
		close()
	})

	test('a finger that moved first is a pan: no word, even if a menu comes', async () => {
		const { finger, menu, selected, calls, close } = setup()
		finger('pointerdown', onHello)
		finger('pointermove', { clientX: onHello.clientX, clientY: onHello.clientY + 40 })
		menu(onHello)
		await new Promise((resolve) => setTimeout(resolve, longPressDelay + 30))
		expect(selected()).toBe('')
		expect(calls.cancelled).toBe(0)
		finger('pointerup', onHello)
		close()
	})

	test('a mouse or a pen is as before: no long-press of the finger’s', async () => {
		const { finger, menu, selected, close } = setup()
		finger('pointerdown', onHello, undefined, 'mouse')
		expect(menu(onHello)).toBe(false)
		await settle()
		expect(selected()).toBe('')
		finger('pointerup', onHello, undefined, 'mouse')
		close()
	})

	test('once a pen has been used, a finger (a resting hand) selects nothing', async () => {
		const { finger, menu, selected, close } = setup()
		finger('pointerdown', offText, undefined, 'pen')
		finger('pointerup', offText, undefined, 'pen')
		finger('pointerdown', onHello)
		expect(menu(onHello)).toBe(false)
		await settle()
		expect(selected()).toBe('')
		close()
	})
})

describe('with Select text, a finger’s drag', () => {
	test('selects from where it was pressed to the finger; the browser starts no selection of its own meanwhile', async () => {
		const { finger, span, selected, handles, close } = setup({ tool: 'pdf-select-text' })
		finger('pointerdown', beforeHello, span)
		await settle()
		const start = new view.Event('selectstart', { bubbles: true, cancelable: true })
		span.dispatchEvent(start)
		expect(start.defaultPrevented).toBe(true)
		finger('pointermove', onWorld, span)
		expect(selected()).toBe('Hello world')
		finger('pointerup', onWorld, span)
		expect(handles().classList.contains('is-shown')).toBe(true)
		close()
	})

	test('quicker than the page’s text is read, it selects once it’s read, and the pop-up reads it then', async () => {
		let read: (text: PageText) => void = () => {}
		const { finger, span, selected, calls, handles, close } = setup({ tool: 'pdf-select-text', read: () => new Promise((resolve) => (read = resolve)) })
		finger('pointerdown', beforeHello, span)
		finger('pointermove', onWorld, span)
		finger('pointerup', onWorld, span)
		expect(selected()).toBe('')
		read(placedPage)
		await settle()
		expect(selected()).toBe('Hello world')
		expect(handles().classList.contains('is-shown')).toBe(true)
		expect(calls.read).toBe(1)
		close()
	})

	test('a tap selects nothing (it’s the pages’ click: a link, a mark)', async () => {
		const { finger, span, selected, handles, close } = setup({ tool: 'pdf-select-text' })
		finger('pointerdown', onHello, span)
		await settle()
		finger('pointerup', onHello, span)
		expect(selected()).toBe('')
		expect(handles().classList.contains('is-shown')).toBe(false)
		close()
	})
})

describe('the handles of a finger’s selection', () => {
	test('dragging the end moves it, the pop-up keeping out of the way, and reads the selection when let go', async () => {
		const { finger, menu, el, selected, calls, close } = setup()
		finger('pointerdown', onHello)
		menu(onHello)
		await settle()
		finger('pointerup', onHello)
		expect(selected()).toBe('Hello')
		const end = el.querySelector<HTMLElement>('.is-touch-selection .oxidian-pdf-handle.is-end')!
		// Pressed at the end's edge ("Hello" ends 15 points along: x 115), dragged onto "world", let go.
		finger('pointerdown', client({ x: 115, y: 503 }), end)
		expect(calls.held).toEqual([true])
		finger('pointermove', client({ x: 158, y: 503 }), end)
		expect(selected()).toBe('Hello world')
		finger('pointerup', client({ x: 158, y: 503 }), end)
		expect(calls.held).toEqual([true, false])
		expect(calls.read).toBe(1)
		close()
	})

	test('go when something else changes the selection (a tap elsewhere, a mouse, a mark made)', async () => {
		const { finger, menu, span, handles, close } = setup()
		finger('pointerdown', onHello)
		menu(onHello)
		await settle()
		finger('pointerup', onHello)
		expect(handles().classList.contains('is-shown')).toBe(true)
		// The selection's own change, told after it: the handles stay.
		doc.dispatchEvent(new view.Event('selectionchange'))
		expect(handles().classList.contains('is-shown')).toBe(true)
		doc.getSelection()!.setBaseAndExtent(span.firstChild!, 6, span.firstChild!, 11)
		doc.dispatchEvent(new view.Event('selectionchange'))
		expect(handles().classList.contains('is-shown')).toBe(false)
		close()
	})
})

describe('a finger’s tap that nothing took', () => {
	test('lets go of text selected on the pages, which closes its pop-up', async () => {
		const { span, canvas, selected, close } = setup()
		doc.getSelection()!.setBaseAndExtent(span.firstChild!, 0, span.firstChild!, 5)
		expect(selected()).toBe('Hello')
		canvas.dispatchEvent(new view.PointerEvent('click', { pointerType: 'mouse', bubbles: true, cancelable: true, ...offText }))
		expect(selected()).toBe('Hello')
		canvas.dispatchEvent(new view.PointerEvent('click', { pointerType: 'touch', bubbles: true, cancelable: true, ...offText }))
		expect(selected()).toBe('')
		close()
	})
})

describe('where a stretch is in a text layer', () => {
	test('in the run numbered as Obsidian numbers it, counted in its characters', () => {
		const layer = doc.createElement('div')
		layer.createSpan({ text: 'Hello world', attr: { 'data-idx': 0 } })
		const ends = stretchEnds(layer, placedPage, { start: 6, end: 11 })!
		expect(ends.anchor.offset).toBe(6)
		expect(ends.focus.offset).toBe(11)
		expect(ends.anchor.node.textContent).toBe('Hello world')
		// (A layer not drawn yet: nowhere.)
		expect(stretchEnds(doc.createElement('div'), placedPage, { start: 6, end: 11 })).toBeNull()
	})
})
