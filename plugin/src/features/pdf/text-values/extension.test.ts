import { afterAll, describe, expect, mock, test } from 'bun:test'
import * as obsidian from 'obsidian'
import { join } from 'node:path'
import type { App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import type { DrawingSession } from '../../drawings/session.svelte'
import { VariablesService } from '../../variables/service'
import { emptyCompanion } from '../core/companion'
import type { Companion, InkAnnotation, PageGeometry } from '../core/types'
import { arrange } from '../view/canvas-elements'
import type { PdfViewContext } from '../view/extensions'
import type { OpenedPdf } from '../view/opened-pdf.svelte'

/*
	A PDF's text boxes show their answers once left, as while they're typed: the values follow the editor's own
	changes, which reach the companion's store and never `session.drawing` (`editor-bridge.ts`), and they follow
	them at once, not a debounce later. `watch` stands in as Svelte runs it (`run` again when what `read` reads
	changes, here on `settle()`); Obsidian's `debounce` never runs, so nothing passes by waiting for one.
*/

/** Each `watch` made: what it reads, what it runs, and what it read last. */
const watches = new Set<{ read: () => unknown; run: (value: unknown) => void; last: unknown }>()
/** Runs every watch whose read changed, as Svelte's flush does after a change. */
function settle() {
	for (const w of watches) {
		const now = w.read()
		if (Object.is(now, w.last)) continue
		w.last = now
		w.run(now)
	}
}
const watchPath = join(import.meta.dir, '../view/watch.svelte.ts')
// (Put back after this file, as the module itself, for the files run after it.)
const realWatch = { ...(await import(watchPath)) }
mock.module(watchPath, () => ({
	watch: (read: () => unknown, run: (value: unknown) => void) => {
		const w = { read, run, last: read() }
		watches.add(w)
		run(w.last)
		return () => watches.delete(w)
	}
}))

/** Debounced calls waiting for their time, which never comes here. */
const waiting = new Set<() => void>()
const original = { ...obsidian }
mock.module('obsidian', () => ({
	...original,
	debounce: (fn: () => void) => Object.assign(() => void waiting.add(fn), { cancel: () => void waiting.delete(fn), run() {} })
}))
afterAll(() => {
	mock.module('obsidian', () => original)
	mock.module(watchPath, () => realWatch)
})

const { textValuesExtension } = await import('./extension')

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
/** A text box on page 1, in the page's user space (`y` counts up from the page's foot). */
const box = (id: string, y: number, text: string) => ({ id, type: 'text', page: 1, map: 0, x: 72, y, w: 200, h: 24, text }) as InkAnnotation

/**
 * A PDF view's context with the extension mounted, its companion note on disk holding `onDisk`. `edit` changes
 * the annotations as the editor's changes do (the store, never `session.drawing`); `values` reads what the boxes show.
 */
async function mounted(annotations: InkAnnotation[], onDisk = '---\nauthor: Ada\n---\n') {
	const app = {
		vault: { getFileByPath: (path: string) => (path === 'Paper.pdf.annotations.md' ? { path } : null), cachedRead: async () => onDisk },
		metadataCache: { on: () => ({}), offref() {}, getFirstLinkpathDest: () => null, getFileCache: () => ({ frontmatter: { author: 'Ada' } }) },
		workspace: { on: () => ({}), offref() {} }
	} as unknown as App
	const on = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' }
	const plugin = { app, settings: { data: { variables: on, math: on }, onChange: () => () => {} } } as unknown as OxidianPlugin
	let companion: Companion = { ...emptyCompanion(), annotations }
	const store = {
		path: 'Paper.pdf.annotations.md',
		get companion() {
			return companion
		}
	}
	const pdf = { store, arrangement: arrange([letter], 0, { mode: 'column' }, []) } as unknown as OpenedPdf
	const session = { drawing: { version: 1, elements: [] }, values: null, valuesVersion: 0 } as unknown as DrawingSession
	const ctx = { app, plugin, session, pdf } as unknown as PdfViewContext
	const stop = textValuesExtension(new VariablesService(app)).mount!(ctx) as () => void
	// The companion's first read.
	await Bun.sleep(0)
	return {
		session,
		stop,
		edit(change: (now: InkAnnotation[]) => InkAnnotation[]) {
			companion = { ...companion, annotations: change(companion.annotations as InkAnnotation[]) }
			settle()
		},
		/** Each box's answers as values, by id. */
		answers: () => new Map([...(session.values?.answers ?? [])].map(([id, list]) => [id, list.map((a) => ('value' in a.result ? a.result.value : a.result))]))
	}
}

describe("a PDF's text boxes show their answers", () => {
	test('a box typed in the view shows its answer as soon as it is left, with nothing worked out from the disk', async () => {
		const view = await mounted([])
		const before = view.session.valuesVersion
		view.edit((now) => [...now, box('a', 100, '1 + 1 =')])
		// (No await and no debounce run: the answer is there for the text's first drawing once left.)
		expect(view.answers().get('a')).toEqual([2])
		expect(view.session.valuesVersion).toBeGreaterThan(before)
		view.stop()
	})

	test('$…$ maths asking with its own = answers too, and an edited box answers its new text', async () => {
		const view = await mounted([box('a', 100, '1 + 1 =')])
		expect(view.answers().get('a')).toEqual([2])
		view.edit((now) => [...now, box('b', 200, '$1 + 1 =$')])
		expect(view.answers().get('b')).toEqual([2])
		view.edit((now) => now.map((a) => (a.id === 'a' ? { ...a, text: '2 + 3 =' } : a)))
		expect(view.answers().get('a')).toEqual([5])
		view.stop()
	})

	test('a box reads the values assigned in boxes above it, in the pages’ reading order', async () => {
		const view = await mounted([box('b', 300, '$x * 2 =')])
		// (Added after it, but higher on the page.)
		view.edit((now) => [...now, box('a', 600, '**$x = 4**')])
		expect(view.answers().get('b')).toEqual([8])
		view.stop()
	})

	test("the companion's own properties stay read: its text is read again only when a note changes", async () => {
		const view = await mounted([])
		view.edit((now) => [...now, box('a', 100, 'By {{author}}')])
		const placed = view.session.values!.texts.get('a')!
		expect(view.session.values!.evaluation.resolve(placed.references[0].target, placed.references[0].start)).toMatchObject({ value: 'Ada' })
		// (Nothing waits on a debounce for the box's own change.)
		expect(waiting.size).toBe(0)
		view.stop()
	})
})
