import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { workHeld } from '../../../shared/held-work'
import { doc } from '../../../testing/obsidian-dom'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import type { PdfViewContext } from '../view/extensions'
import { FormsOverlay, type FormsLib } from './overlay'
import type { WidgetData } from './values'

/*
	The forms overlay as a view runs it: a fake PDF.js (its annotation layer and storage), a fake companion
	store, and a stand-in for `watch` that runs a watch again when what it reads changed (`flush`).
*/

/** The globals the overlay uses that bun has no page for: set from happy-dom's window for these tests. */
const globals = {
	Element: (doc.defaultView as unknown as { Element: unknown }).Element,
	requestAnimationFrame: (run: (time: number) => void) => setTimeout(() => run(0), 0) as unknown as number,
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	window: doc.defaultView
}
/** What those globals were before, put back after the tests. */
const before = new Map<string, unknown>()
beforeAll(() => {
	for (const [name, value] of Object.entries(globals)) {
		before.set(name, (globalThis as Record<string, unknown>)[name])
		;(globalThis as Record<string, unknown>)[name] = value
	}
})
afterAll(() => {
	for (const [name, value] of before) (globalThis as Record<string, unknown>)[name] = value
})

/** PDF.js's `AnnotationStorage`, as far as the overlay uses it; each one made is kept, newest last. */
class FakeStorage {
	/** Every storage made, newest last: the overlay makes its own from the document's. */
	static made: FakeStorage[] = []
	/** Entries by widget id. */
	values = new Map<string, Record<string, unknown>>()
	/** Records the storage in `made`. */
	constructor() {
		FakeStorage.made.push(this)
	}
	/** As PDF.js's: the default given, with the entry kept merged into it. */
	getValue(key: string, defaultValue: Record<string, unknown>) {
		return Object.assign(defaultValue, this.values.get(key))
	}
	/** As PDF.js's: merged into the entry kept. */
	setValue(key: string, value: Record<string, unknown>) {
		this.values.set(key, { ...this.values.get(key), ...value })
	}
	/** Forgets an entry: the widget shows the PDF's own value again. */
	remove(key: string) {
		this.values.delete(key)
	}
}

/** One text field, `name`, whose own value in the PDF is "own". */
const nameField: WidgetData = { id: '1R', subtype: 'Widget', fieldType: 'Tx', fieldName: 'name', fieldValue: 'own', rect: [72, 700, 272, 720] }

/** A kept value of `name`. */
const kept = (value: string): Annotation => ({ id: 'k', type: 'field', page: 1, map: 1, name: 'name', value }) as Annotation

/** Runs watches again when what they read changed (`flush`), as Svelte's effects would. */
function follower() {
	const watches: { read: () => unknown; run: (value: never) => void; last: unknown }[] = []
	const follow = <T>(read: () => T, run: (value: T) => void) => {
		const watch = { read, run: run as (value: never) => void, last: read() }
		watches.push(watch)
		run(watch.last as T)
		return () => void watches.splice(watches.indexOf(watch), 1)
	}
	const flush = () => {
		for (const watch of [...watches]) {
			const value = watch.read()
			if (Object.is(value, watch.last)) continue
			watch.last = value
			watch.run(value as never)
		}
	}
	return { follow, flush }
}

/**
 * A view of one letter page holding `nameField`, its companion keeping `annotations`, and the overlay over it.
 * What PDF.js's layer drew is recorded: each drawing, and the value each widget showed.
 */
function viewWith(annotations: Annotation[], options: { readOnly?: boolean } = {}) {
	let companion: Companion = { ...emptyCompanion(), annotations }
	const listeners = new Set<(companion: Companion, origin: unknown) => void>()
	const change = (next: Companion, origin: unknown) => {
		if (options.readOnly) return false
		companion = next
		for (const listener of listeners) listener(companion, origin)
		return true
	}
	const store = {
		get companion() {
			return companion
		},
		readOnly: options.readOnly ?? false,
		subscribe(listener: (companion: Companion, origin: unknown) => void) {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
		add: (annotation: Annotation, origin: unknown) => change({ ...companion, annotations: [...companion.annotations, annotation] }, origin),
		update: (id: string, patch: Partial<Annotation>, origin: unknown) => change({ ...companion, annotations: companion.annotations.map((a) => (a.id === id ? ({ ...a, ...patch } as Annotation) : a)) }, origin)
	}
	const drawn: { shown: Map<string, unknown> }[] = []
	const page = { getAnnotations: async () => [nameField], getViewport: () => ({}) }
	const pdf = {
		doc: { annotationStorage: new FakeStorage(), getPage: async () => page },
		store,
		arrangement: { slots: [{ page: { x: 0, y: 0, w: 612, h: 792 } }] },
		geometries: [{ rotate: 0 }],
		turns: [0]
	}
	let refusals = 0
	const el = doc.createElement('div')
	el.createDiv({ cls: 'oxidian-drawing-editor' })
	// (The container measures 0 × 0 here: a camera 10 px in puts the page under the view.)
	const ctx = {
		el,
		pdf,
		pagesPlaced: 0,
		session: { camera: { x: -10, y: -10, zoom: 1 }, activeTool: 'select' },
		refused: () => refusals++
	}
	/** PDF.js's annotation layer: an input per widget, showing what the storage holds for it. */
	class FakeLayer {
		/** The element the layer draws into (a page section's `.annotationLayer`). */
		#div: HTMLElement
		/** Takes the element to draw into, as PDF.js's does. */
		constructor(options: Record<string, unknown>) {
			this.#div = options.div as HTMLElement
		}
		/** Draws the widgets' inputs and records the value each showed. */
		async render(params: Record<string, unknown>) {
			const storage = params.annotationStorage as FakeStorage
			const shown = new Map<string, unknown>()
			for (const widget of params.annotations as WidgetData[]) {
				const value = storage.getValue(widget.id, { value: widget.fieldValue }).value
				shown.set(widget.id, value)
				this.#div.createEl('input', { attr: { 'data-element-id': widget.id, value: String(value) } })
			}
			drawn.push({ shown })
		}
	}
	const lib = { AnnotationLayer: FakeLayer } as unknown as FormsLib
	const { follow, flush } = follower()
	const overlay = new FormsOverlay(ctx as unknown as PdfViewContext, lib, follow)
	return {
		ctx,
		pdf,
		overlay,
		flush,
		drawn,
		refusals: () => refusals,
		/** The companion as another device, an undo or an edited note left it. */
		setElsewhere: (next: Annotation[]) => change({ ...companion, annotations: next }, null),
		/** The overlay's own storage. */
		storage: () => FakeStorage.made.at(-1)!,
		section: () => el.querySelector<HTMLElement>('.oxidian-pdf-form-page'),
		input: () => el.querySelector<HTMLInputElement>('[data-element-id="1R"]')!
	}
}

/** Lets placing (a frame) and drawing (PDF.js's promises) finish. */
const settle = async () => {
	for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 1))
}

describe('values kept elsewhere', () => {
	test('a value removed elsewhere (undo, another device, the note edited) shows the PDF’s own again', async () => {
		const view = viewWith([kept('Ada')])
		await settle()
		expect(view.drawn.at(-1)?.shown.get('1R')).toBe('Ada')
		view.setElsewhere([])
		await settle()
		expect(view.drawn.at(-1)?.shown.get('1R')).toBe('own')
		view.overlay.destroy()
	})

	test('a field changed elsewhere is drawn again with its new value', async () => {
		const view = viewWith([kept('Ada')])
		await settle()
		view.setElsewhere([kept('Grace')])
		await settle()
		expect(view.drawn.map((d) => d.shown.get('1R'))).toEqual(['Ada', 'Grace'])
		view.overlay.destroy()
	})

	test('a change that isn’t to a field (a stroke, a highlight) draws no field again', async () => {
		const view = viewWith([kept('Ada')])
		await settle()
		view.setElsewhere([kept('Ada'), { id: 's', type: 'stroke', page: 1, map: 1 } as unknown as Annotation])
		await settle()
		expect(view.drawn.length).toBe(1)
		view.overlay.destroy()
	})
})

describe('typing in', () => {
	test('a value typed while the companion can’t be changed is refused with the view’s notice', async () => {
		const view = viewWith([], { readOnly: true })
		await settle()
		view.storage().setValue('1R', { value: 'Grace' })
		view.input().dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('change', { bubbles: true }))
		expect(view.refusals()).toBe(1)
		view.overlay.destroy()
	})

	test('a value still being typed is held, and kept as the view closes', async () => {
		const view = viewWith([])
		await settle()
		view.storage().setValue('1R', { value: 'Gra' })
		expect(workHeld()).not.toContain('a field of a form')
		view.input().dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
		expect(workHeld()).toContain('a field of a form')
		view.overlay.destroy()
		expect(workHeld()).not.toContain('a field of a form')
		expect(view.pdf.store.companion.annotations.map((a) => (a as { value?: unknown }).value)).toEqual(['Gra'])
	})

	test('a value typed is kept in the companion, and draws nothing again', async () => {
		const view = viewWith([])
		await settle()
		view.storage().setValue('1R', { value: 'Grace' })
		view.input().dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('change', { bubbles: true }))
		await settle()
		expect(view.pdf.store.companion.annotations.map((a) => (a as { value?: unknown }).value)).toEqual(['Grace'])
		expect([view.refusals(), view.drawn.length]).toEqual([0, 1])
		view.overlay.destroy()
	})
})

describe('placing', () => {
	test('the fields move with their page when the pages are placed again, the camera unmoved', async () => {
		const view = viewWith([])
		await settle()
		expect(view.section()?.style.left).toBe('0px')
		view.pdf.arrangement.slots[0] = { page: { x: 3, y: 6, w: 612, h: 792 } }
		view.ctx.pagesPlaced++
		view.flush()
		await settle()
		expect([view.section()?.style.left, view.section()?.style.top]).toEqual(['3px', '6px'])
		view.overlay.destroy()
	})
})
