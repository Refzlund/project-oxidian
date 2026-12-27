import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import * as obsidian from 'obsidian'
import { join } from 'node:path'
import type { App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { installDomGlobals } from '../../../testing/obsidian-dom'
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

/** Debounced calls waiting for their time, which comes only when a test calls `elapse`. */
const waiting = new Set<() => void>()
/** The time debounced calls wait for passes: each runs once. */
const elapse = () => [...waiting].forEach((fn) => (waiting.delete(fn), fn()))
const original = { ...obsidian }
mock.module('obsidian', () => ({
	...original,
	debounce: (fn: () => void) => Object.assign(() => void waiting.add(fn), { cancel: () => void waiting.delete(fn), run() {} })
}))
beforeAll(installDomGlobals)
afterAll(() => {
	mock.module('obsidian', () => original)
	mock.module(watchPath, () => realWatch)
})

const { shownTexts, textValuesExtension } = await import('./extension')

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
/** A text box on page 1, in the page's user space (`y` counts up from the page's foot). */
const box = (id: string, y: number, text: string) => ({ id, type: 'text', page: 1, map: 0, x: 72, y, w: 200, h: 24, text }) as InkAnnotation

/**
 * A PDF view's context with the extension mounted, its companion note on disk holding `onDisk`. `edit` changes
 * the annotations as the editor's changes do (the store, never `session.drawing`); `values` reads what the boxes show.
 * @param only - the pages an embed edited in place shows, of three; without it the view shows the PDF's one page
 */
async function mounted(annotations: InkAnnotation[], onDisk = '---\nauthor: Ada\n---\n', only?: number[]) {
	/** The companion's properties as Obsidian has read them. */
	let properties: Record<string, unknown> = { author: 'Ada' }
	/** What hears Obsidian's metadata `changed`. */
	let metadataChanged: (file: { path: string }) => void = () => {}
	const app = {
		vault: { getFileByPath: (path: string) => (path === 'Paper.pdf.annotations.md' ? { path } : null), cachedRead: async () => onDisk },
		metadataCache: {
			on: (_name: string, heard: typeof metadataChanged) => ((metadataChanged = heard), {}),
			offref() {},
			getFirstLinkpathDest: (name: string) => (name === 'Budget' ? { path: 'Budget.md', extension: 'md' } : null),
			getFileCache: (file: { path: string }) => ({ frontmatter: file.path === 'Budget.md' ? { variables: { total: 1250 } } : properties })
		},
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
	const geometries = only ? [letter, letter, letter] : [letter]
	const pdf = { store, geometries, arrangement: arrange(geometries, 0, { mode: 'column', only }, []) } as unknown as OpenedPdf
	const session = { drawing: { version: 1, elements: [] }, values: null, valuesVersion: 0 } as unknown as DrawingSession
	const ctx = { app, plugin, session, pdf } as unknown as PdfViewContext
	const stop = textValuesExtension(new VariablesService(app)).mount!(ctx) as () => void
	// The companion's first read.
	await Bun.sleep(0)
	return {
		session,
		stop,
		/** What a copy or a print would write for each box, and whether it says the text holds another note's value, by id. */
		written: () => (companion.annotations as InkAnnotation[]).map((a) => (({ text, fromOtherNotes }) => [a.id, text, fromOtherNotes])(shownTexts(ctx)!(a as never))),
		edit(change: (now: InkAnnotation[]) => InkAnnotation[]) {
			companion = { ...companion, annotations: change(companion.annotations as InkAnnotation[]) }
			settle()
		},
		/** A note's metadata changed (the companion's `path` when it's written), and the debounce's wait passed. */
		async noteChanged(path: string, text?: string) {
			if (text !== undefined) onDisk = text
			metadataChanged({ path })
			elapse()
			await Bun.sleep(0)
		},
		/** Obsidian reads other properties in the companion: it tells so with `noteChanged`. */
		propertiesRead: (now: Record<string, unknown>) => void (properties = now),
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

describe('a change Variables does not read works nothing out again', () => {
	/** The companion as this view writes it: its properties, then its block with the boxes' places. */
	const written = (boxes: InkAnnotation[]) => `---\nauthor: Ada\n---\n\`\`\`oxidian-pdf\n${boxes.map((b) => JSON.stringify(b)).join('\n')}\n\`\`\`\n`

	test('a box sized to its text, moved or coloured: the same values, no box drawn again', async () => {
		const boxes = [box('a', 600, '**$x = 4**'), box('b', 300, '$x * 2 =')]
		const view = await mounted(boxes)
		const values = view.session.values
		const version = view.session.valuesVersion
		expect(view.answers().get('b')).toEqual([8])
		view.edit((now) => now.map((a) => (a.id === 'b' ? { ...a, w: 260, h: 31 } : a)))
		view.edit((now) => now.map((a) => (a.id === 'a' ? { ...a, x: 90, y: 620, stroke: 'red' } : a)))
		expect(view.session.values).toBe(values)
		expect(view.session.valuesVersion).toBe(version)
		view.stop()
	})

	test('its own companion written with the new size: nothing; its properties changed: worked out again', async () => {
		const boxes = [box('a', 600, 'By {{author}}')]
		const view = await mounted(boxes, written(boxes))
		const version = view.session.valuesVersion
		const resized = boxes.map((a) => ({ ...a, w: 260 }))
		view.edit(() => resized)
		await view.noteChanged('Paper.pdf.annotations.md', written(resized))
		expect(view.session.valuesVersion).toBe(version)
		await view.noteChanged('Paper.pdf.annotations.md', written(resized).replace('Ada', 'Grace'))
		expect(view.session.valuesVersion).toBeGreaterThan(version)
		view.stop()
	})

	test('its properties read by Obsidian only after the view read the note: worked out again, and once', async () => {
		const boxes = [box('a', 600, 'By {{author}}')]
		const view = await mounted(boxes, written(boxes).replace('Ada', 'Grace'))
		expect(view.written()).toEqual([['a', 'By Ada', false]])
		view.propertiesRead({ author: 'Grace' })
		await view.noteChanged('Paper.pdf.annotations.md')
		expect(view.written()).toEqual([['a', 'By Grace', false]])
		const version = view.session.valuesVersion
		view.propertiesRead({ author: 'Grace' })
		await view.noteChanged('Paper.pdf.annotations.md')
		expect(view.session.valuesVersion).toBe(version)
		view.stop()
	})

	test('a move that changes the reading order, and another note changing, are worked out again', async () => {
		const view = await mounted([box('a', 600, '**$x = 4**'), box('b', 300, '$x * 2 =')])
		// (`b` now above `a`: `$x` isn't assigned yet where it's read.)
		view.edit((now) => now.map((a) => (a.id === 'b' ? { ...a, y: 700 } : a)))
		expect(view.answers().get('b')).toEqual([expect.objectContaining({ error: expect.any(String) })])
		const version = view.session.valuesVersion
		await view.noteChanged('Budget.md')
		expect(view.session.valuesVersion).toBeGreaterThan(version)
		view.stop()
	})
})

test('only a text that reads a value counts as holding one from another note, not every text beside it', async () => {
	const view = await mounted([box('a', 700, '**$x = {{Budget$total}}**'), box('b', 600, '$x * 2 ='), box('c', 500, 'By {{author}}'), box('d', 400, '6 * 7 =')])
	expect(view.written()).toEqual([
		['a', '$x = 1250', true],
		['b', '$x * 2 = 2500', true],
		['c', 'By Ada', false],
		['d', '6 * 7 = 42', false]
	])
	view.stop()
})

test('an embed edited in place reads what is assigned on the pages it doesn’t show, in the pages’ order', async () => {
	const on = (page: number, id: string, text: string) => ({ ...box(id, 500, text), page }) as InkAnnotation
	const view = await mounted([on(2, 'b', '$x * 2 ='), on(1, 'a', '**$x = 4**'), on(3, 'c', '**$x = 7**')], undefined, [2])
	expect(view.answers().get('b')).toEqual([8])
	view.stop()
})
