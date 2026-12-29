import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import * as Y from 'yjs'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { editorPage } from '../../testing/editor-page'
import { browserPath, compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'
import { dropClearMs, packetMs } from '../../shared/live-presence'
import { DRAFT_FIELD, MOTION_FIELD, PLACE_FIELD, type Draft, type LiveLink, type Motion, type PropertiesWait } from '../../shared/live-view'
import { annotationLine, emptyCompanion, parseCompanion, serializeCompanion } from '../pdf/core/companion'
import type { Annotation, Companion } from '../pdf/core/types'
import { EditorBridge, type EditorBridgeHost } from '../pdf/view/editor-bridge'
import type { OpenedPdf } from '../pdf/view/opened-pdf.svelte'
import { moveBy, reroute } from './edit'
import { asSaved, parseDrawing, serializeDrawing, type ParsedDrawing } from './format'
import { maxDraftElements, quantized } from './live-drafts'
import { addIdea, estimateText, mapDefaults, newRoot, settleMindMaps } from './mindmap'
import { mergeDrawings } from './merge'
import type { BoxElement, DrawingElement } from './model'
import type { DrawingSession } from './session.svelte'

/*
	──────────────────────────────
	   The editor's live wiring
	──────────────────────────────
	The drawing editor (`Drawing.svelte`) itself, compiled for bun and mounted on happy-dom with a live link whose
	awareness is a real `y-protocols` one: what it sends the others as a press or a text ends, read off the
	awareness as each update goes out. `drawing-presence.ts` and `live-presence.ts` are tested on their own; this
	grades the editor's choice between them, `drop` (something was committed) or `cancel` (nothing was), and what a
	drop carries: the text test caught the drop sending the text as it was BEFORE typing, read in an effect's
	teardown, which sees state as it was before the writes that ended it.
	→ NOTE: the first tests to mount the editor; the source-reading tests that say nothing can
	  (`drawn-hook.test.ts` and those citing it) predate this.

	→ NOTE: the session is a plain stand-in for `DrawingSession` (its runes can't run uncompiled here), set up before
	  the editor mounts (`prepare`) and not changed after, but for the drawing under a PDF's pages, which is made reactive.
	→ GOTCHA: happy-dom lays nothing out: the canvas is at the page's origin and 0 × 0, which `toWorld` reads as
	  client pixels = world units at zoom 1.
*/

useTestDom()

type Press = (type: string, x: number, y: number) => void

let component: CompiledComponent<Record<string, unknown>>
beforeAll(async () => {
	editorPage()
	component = await compileComponent(import.meta.dir, 'Drawing')
}, 120_000)
afterAll(() => component?.remove())

/** The editor mounted live in edit mode, every draft it sent (in order), what it saved, and its canvas. */
function mounted(elements: DrawingElement[] = [], host: Record<string, unknown> = {}, prepare: (session: DrawingSession) => void = () => {}, link: Partial<LiveLink> = { propertiesWait: () => null }) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const awareness = new Awareness(new Y.Doc())
	// (Somebody else is there: nobody is sent a pointer otherwise.)
	const other = new Awareness(new Y.Doc())
	other.setLocalStateField('user', { name: 'Someone' })
	applyAwarenessUpdate(awareness, encodeAwarenessUpdate(other, [other.clientID]), 'remote')
	other.destroy()
	/** The draft field as each update left it (null: none). */
	const sent: (Draft | null)[] = []
	awareness.on('update', () => sent.push((awareness.getLocalState()?.[DRAFT_FIELD] as Draft | null | undefined) ?? null))
	const saved: ParsedDrawing[] = []
	const session = {
		host: { renderText: () => () => {}, openLink: () => {}, ...host },
		onChange: (drawing: ParsedDrawing) => saved.push(drawing),
		drawing: { version: 1, elements },
		file: 'Drawing.md',
		path: 'Drawing.md',
		values: null,
		valuesVersion: 0,
		chartContext: null,
		pendingFrame: null,
		syncNotice: null,
		live: { changed: () => {}, awareness, readOnly: false, ...link },
		options: { grid: true, gridSize: 20, palmRejection: true, shapeSnap: true, menusOnHover: true, showActiveStyle: true, textStyles: true, mapDefaults, comments: true, brushes: [] },
		camera: { x: 0, y: 0, zoom: 1 },
		activeTool: 'select',
		commentTarget: null,
		hostSteps: 0
	} as unknown as DrawingSession
	prepare(session)
	const unmount = component.mount(target, { session, mode: 'edit' })
	const canvas = target.querySelector<SVGSVGElement>('svg.oxidian-drawing-canvas')!
	canvas.setPointerCapture = () => {}
	return {
		target,
		session,
		awareness,
		sent,
		saved,
		canvas,
		/** Where the others see this person's pointer (null: nowhere). */
		shownAt: () => {
			const place = awareness.getLocalState()?.[PLACE_FIELD] as { x: number | null; y: number | null } | undefined
			return typeof place?.x === 'number' ? [place.x, place.y] : null
		},
		done: () => {
			unmount()
			target.remove()
		}
	}
}

/** A mouse's left-button pointer event at (x, y) on the page. */
const pointer = (type: string, x: number, y: number) =>
	new (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent(type, { pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true })

/** Lets Svelte run its effects (and their cleanups) after an event. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Makes a session's drawing one the editor follows when it is set, as it does a real session's. */
async function followedDrawing() {
	const { createSubscriber } = await import(browserPath('svelte/reactivity', import.meta.dir))
	return (session: DrawingSession) => {
		let drawing = session.drawing
		let changed = () => {}
		const read = createSubscriber((update: () => void) => void (changed = update)) as () => void
		Object.defineProperty(session, 'drawing', { get: () => (read(), drawing), set: (next: ParsedDrawing) => ((drawing = next), changed()) })
	}
}

/** Presses a key in the editor, or in `on`. */
const pressKey = (on: Element, key: string) =>
	void on.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))

/** Puts text in a field, as typing does. */
function typeIn(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
	field.value = value
	field.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
}

/** The drafts sent while something was in hand (`held`), of the gesture `g`. */
const heldOf = (sent: readonly (Draft | null)[], g: string) => sent.filter((d) => d?.state === 'held' && (d.body as { g?: string } | null)?.g === g)

describe('what is in hand, and the note’s own properties', () => {
	test('it waits for them, and goes on once the server has them; a link that can’t say has it wait (mutants: never asked; unknown taken for none)', async () => {
		const wait = { now: 'unsent' as PropertiesWait }
		for (const [link, sends] of [[{ propertiesWait: () => wait.now }, true], [{}, false]] as const) {
			wait.now = 'unsent'
			const { session, sent, saved, canvas, done } = mounted([], {}, () => {}, link)
			session.setTool!('line')
			canvas.dispatchEvent(pointer('pointerdown', 100, 100))
			canvas.dispatchEvent(pointer('pointermove', 200, 160))
			await Bun.sleep(packetMs * 2)
			expect(sent.filter(Boolean)).toEqual([])

			wait.now = null
			canvas.dispatchEvent(pointer('pointermove', 220, 160))
			await Bun.sleep(packetMs * 2)
			expect(heldOf(sent, 'path').length > 0).toBe(sends)

			// (What is drawn is saved all the same.)
			canvas.dispatchEvent(pointer('pointerup', 220, 160))
			await settle()
			expect(saved).toHaveLength(1)
			done()
		}
	})
})

describe('a press with the Line tool, live', () => {
	test('a line too short to keep is given up: the others are never told it was dropped, and the draft goes', async () => {
		const { session, sent, saved, canvas, done } = mounted()
		session.setTool!('line')
		canvas.dispatchEvent(pointer('pointerdown', 100, 100))
		canvas.dispatchEvent(pointer('pointermove', 101, 101))
		canvas.dispatchEvent(pointer('pointerup', 101, 101))
		await settle()

		// (The premise: the line was in hand, and went to the others as held, so there was something to end.)
		const held = heldOf(sent, 'path')
		expect(held.length).toBeGreaterThan(0)
		expect((held[0]!.body as { put: { type: string }[] }).put[0].type).toBe('line')
		// Nothing was committed: nothing saved, never sent as dropped (which the others would keep for 2 s), and gone.
		expect(saved).toHaveLength(0)
		expect(sent.some((d) => d?.state === 'dropped')).toBe(false)
		expect(sent.at(-1)).toBeNull()
		done()
	})

	test('a line long enough to keep is committed: it goes to the others as dropped, as saved', async () => {
		const { session, sent, saved, canvas, done } = mounted()
		session.setTool!('line')
		canvas.dispatchEvent(pointer('pointerdown', 100, 100))
		canvas.dispatchEvent(pointer('pointermove', 200, 160))
		canvas.dispatchEvent(pointer('pointerup', 200, 160))
		await settle()

		expect(heldOf(sent, 'path').length).toBeGreaterThan(0)
		expect(saved).toHaveLength(1)
		const last = sent.at(-1)
		expect(last?.state).toBe('dropped')
		// The line as saved, where it was let go (a draft carries it rounded to hundredths).
		expect((last!.body as { put: DrawingElement[] }).put).toEqual(saved[0].elements.map(quantized))
		done()
	})
})

describe('what is drawn here and deleted', () => {
	const rect = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10 } as DrawingElement
	/** A drawing as somebody who reads the file has it. */
	const read = (drawing: ParsedDrawing) => parseDrawing(serializeDrawing(drawing))
	/** A stroke of the pen on a canvas that starts between two pixels, and what the editor saved. */
	async function drawn() {
		const editor = mounted([rect])
		// (Lines go to the grid's points; ink stays where it is drawn.)
		editor.canvas.getBoundingClientRect = () => ({ left: 0.1234, top: 0.4567, right: 800.1234, bottom: 600.4567, width: 800, height: 600, x: 0.1234, y: 0.4567 }) as DOMRect
		editor.session.setTool!('pen')
		editor.canvas.dispatchEvent(pointer('pointerdown', 100, 101))
		editor.canvas.dispatchEvent(pointer('pointermove', 140, 111))
		editor.canvas.dispatchEvent(pointer('pointermove', 200, 161))
		editor.canvas.dispatchEvent(pointer('pointerup', 200, 161))
		await settle()
		return { ...editor, drawing: editor.saved.at(-1)! }
	}

	test('is held as the file has it, so its deletion is seen as one, here or there', async () => {
		const { saved, drawing, done } = await drawn()
		expect(saved).toHaveLength(1)
		expect(drawing.elements).toHaveLength(2)
		// (The premise: the canvas starts off the pixels, so the stroke does.)
		expect(drawing.elements[1].x % 1).not.toBe(0)
		expect(drawing.elements).toEqual(read(drawing).elements)
		const without = { ...drawing, elements: [rect] }
		// Deleted here, merged with the file as it was saved; and deleted there, merged with what is held here.
		expect(mergeDrawings(drawing, without, read(drawing)).drawing.elements.map((el) => el.id)).toEqual(['r'])
		expect(mergeDrawings(read(drawing), drawing, without).drawing.elements.map((el) => el.id)).toEqual(['r'])
		done()
	})

	test('what wasn’t touched stays the very same object', async () => {
		const { drawing, done } = await drawn()
		expect(drawing.elements[0]).toBe(rect)
		done()
	})
})

describe('a PDF’s pages under the editor', () => {
	// (Its height isn't a whole number of hundredths, as many a PDF's: nor is where page 2, and what is on it, is for the editor.)
	const paper = { mediaBox: [0, 0, 612, 791.8912], cropBox: [0, 0, 612, 791.8912], rotate: 0 }
	const ink = (id: string, page: number, y: number) => ({ id, type: 'stroke', page, map: 0, x: 200, y, w: 20, h: 10, points: [[0, 0, 0.5], [20, 10, 0.5]] }) as unknown as Annotation

	/** The editor on a PDF of two pages with a stroke on the second, where a stroke is drawn. */
	async function drawnOnPage2() {
		const follow = await followedDrawing()
		let companion: Companion = { ...emptyCompanion(), annotations: [ink('there', 2, 700)] }
		const opened = {
			file: { path: 'Paper.pdf' },
			geometries: [paper, paper],
			arrangement: { slots: [], matrices: [] },
			layer: { setLayout() {}, setAnnotations() {} },
			store: {
				get companion() {
					return companion
				},
				change: (edit: (c: Companion) => Companion) => {
					companion = edit(companion)
					return true
				}
			}
		} as unknown as OpenedPdf
		const editor = mounted([], { ownCoordinates: true, created: (el: DrawingElement) => bridge.created(opened, el) }, (session) => {
			follow(session)
			session.onChange = (next) => bridge.changed(opened, next)
		})
		const layout: ReturnType<EditorBridgeHost['layoutOptions']> = { rotation: 0, mode: 'column', roomToWrite: 0 }
		const bridge: EditorBridge = new EditorBridge({ session: editor.session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => layout, refused() {} })
		editor.session.file = 'Paper.pdf'
		bridge.layout(opened)
		await settle()
		const page = () => opened.arrangement.slots[1].page
		const at = { x: page().x + 50.1234, y: page().y + 160.4567 }
		/** The mouse at a place under the canvas (the editor's camera isn't at the origin once it showed the PDF). */
		const press = (type: string, x: number, y: number, on: Element = editor.canvas) => {
			const { camera } = editor.session
			on.dispatchEvent(pointer(type, x * camera.zoom + camera.x, y * camera.zoom + camera.y))
		}
		/** Draws with the pen; `meanwhile` happens with the stroke in hand. */
		const draw = async (meanwhile = async () => {}) => {
			press('pointerdown', at.x, at.y)
			press('pointermove', at.x + 40, at.y + 10)
			await meanwhile()
			press('pointermove', at.x + 90, at.y + 60)
			press('pointerup', at.x + 90, at.y + 60)
			await settle()
		}
		editor.session.setTool!('pen')
		await draw()
		return {
			...editor,
			page,
			draw,
			at,
			press,
			ids: () => companion.annotations.map((a) => a.id),
			/** An annotation as the note has it (undefined: it has none). */
			noted: (id: string) => companion.annotations.filter((a) => a.id === id).map(annotationLine)[0],
			/** What the editor shows for one. */
			shown: (id: string) => bridge.canvasElements().find((el) => el.id === id)!,
			/** The note read again, as somebody else changed it; `then` comes before the editor could take it. */
			arrives: async (change: (annotations: Annotation[]) => Annotation[], then = () => {}) => {
				companion = { ...companion, annotations: change(parseCompanion(serializeCompanion(companion)).annotations) }
				bridge.storeChanged(opened)
				then()
				await settle()
			},
			/** The pages two beside each other. */
			spread: () => {
				layout.mode = 'spread'
				bridge.layout(opened, false)
			},
			undo: async (redo = false) => {
				editor.session.handleShortcut!('z', redo)
				await settle()
			}
		}
	}

	test('undo takes back a stroke drawn here though somebody else wrote below the page before, which moved this one', async () => {
		const { page, ids, arrives, undo, done } = await drawnOnPage2()
		const top = page().y
		expect(ids()).toHaveLength(2)
		const mine = ids()[1]
		await arrives((there) => [...there, ink('theirs', 1, -70)])
		expect(page().y).toBeGreaterThan(top)
		expect(ids()).toEqual(['there', mine, 'theirs'])
		// (And once more, now that the pages moved: it is told from what the editor saved last.)
		await arrives((there) => [...there, ink('later', 1, 300)])
		await undo()
		expect(ids()).toEqual(['there', 'theirs', 'later'])
		done()
	})

	test('ink somebody else brings to the front while a stroke is in hand stays there', async () => {
		const { ids, draw, arrives, done } = await drawnOnPage2()
		const [there, mine] = ids()
		await draw(() => arrives((all) => [...all].reverse()))
		expect(ids().slice(0, 2)).toEqual([mine, there])
		expect(ids()).toHaveLength(3)
		done()
	})

	test('a stroke in hand carries on as somebody else’s ink moves the page', async () => {
		const { page, at, ids, noted, shown, arrives, draw, undo, done } = await drawnOnPage2()
		const top = page().y
		const mine = ids()[1]
		await draw(() => arrives((there) => [...there, ink('theirs', 1, -70)]))
		expect(page().y).toBeGreaterThan(top)
		expect(ids()).toHaveLength(4)
		// (Where the pen was, on the page that is there now.)
		const drawn = ids()[3]
		expect(noted(drawn)).toContain('"page":2')
		expect(shown(drawn).x).toBeCloseTo(at.x)
		expect(shown(drawn).y).toBeCloseTo(at.y)
		await undo()
		expect(ids()).toEqual(['there', mine, 'theirs'])
		await undo()
		expect(ids()).toEqual(['there', 'theirs'])
		done()
	})

	test.each([['a pan', 'hand'], ['a selection box', 'select']])('%s in hand as somebody else’s ink moves the page: undo and redo still have what was drawn here', async (_, tool) => {
		const { session, press, page, ids, noted, arrives, draw, undo, done } = await drawnOnPage2()
		const top = page().y
		await draw()
		const [, mine, undone] = ids()
		const lines = [mine, undone].map(noted)
		await undo()
		session.setTool!(tool)
		// (Beside the page, where nothing is.)
		press('pointerdown', page().x - 100, top)
		press('pointermove', page().x - 60, top + 40)
		await arrives((there) => [...there, ink('theirs', 1, -70)])
		expect(page().y).toBeGreaterThan(top)
		press('pointerup', page().x - 60, top + 40)
		await undo(true)
		expect([mine, undone].map(noted)).toEqual(lines)
		await undo()
		await undo()
		expect(ids()).toEqual(['there', 'theirs'])
		done()
	})

	const holds: [string, string, (editor: Awaited<ReturnType<typeof drawnOnPage2>>, mine: string, meanwhile: () => Promise<void>) => Promise<void>][] = [
		['a drag', 'select', async ({ press, at }, _mine, meanwhile) => {
			press('pointerdown', at.x, at.y)
			press('pointermove', at.x + 30, at.y + 20)
			await meanwhile()
			press('pointermove', at.x + 60, at.y + 200)
			press('pointerup', at.x + 60, at.y + 200)
		}],
		['a drag let go without another move', 'select', async ({ press, at }, _mine, meanwhile) => {
			press('pointerdown', at.x, at.y)
			press('pointermove', at.x + 60, at.y + 200)
			await meanwhile()
			press('pointerup', at.x + 60, at.y + 200)
		}],
		['a resize', 'select', async ({ session, target, press, shown }, mine, meanwhile) => {
			session.select!([mine])
			await settle()
			const { x, y, w, h } = shown(mine)
			const corner = target.querySelector('[data-handle="se"]')!
			press('pointerdown', x + w, y + h, corner)
			press('pointermove', x + w + 20, y + h + 20, corner)
			await meanwhile()
			press('pointermove', x + w + 60, y + h + 40, corner)
			press('pointerup', x + w + 60, y + h + 40, corner)
		}],
		['the eraser', 'eraser', async ({ press, at }, _mine, meanwhile) => {
			press('pointerdown', at.x + 40, at.y - 60)
			press('pointermove', at.x + 40, at.y + 60)
			await meanwhile()
			press('pointermove', at.x + 80, at.y - 60)
			press('pointerup', at.x + 80, at.y - 60)
		}],
		['a click', 'select', async ({ press, at }, _mine, meanwhile) => {
			press('pointerdown', at.x, at.y)
			await meanwhile()
			press('pointerup', at.x, at.y)
		}]
	]
	test.each(holds)('%s in hand as somebody else’s ink moves the page ends on it as it does with nobody else there, and so does undo', async (name, tool, act) => {
		/** What is on page 2 after the gesture, and after undoing it, each as it was with `theirs` arriving meanwhile or not. */
		const run = async (theirs: boolean) => {
			const editor = await drawnOnPage2()
			const { session, page, ids, noted, arrives, undo, done } = editor
			const top = page().y
			const mine = ids()[1]
			// (The pieces an eraser leaves have ids of their own each time, as has the stroke.)
			const lines = () => ids().filter((id) => id !== 'theirs').map((id) => ({ ...JSON.parse(noted(id)!), id: null }))
			const before = lines()
			session.setTool!(tool)
			await settle()
			await act(editor, mine, async () => {
				if (!theirs) return
				await arrives((notes) => [...notes, ink('theirs', 1, -70)])
				// (Nothing moves under the hand.)
				expect(page().y).toBe(top)
			})
			await settle()
			expect(page().y > top).toBe(theirs)
			const after = lines()
			if (name !== 'a click') await undo()
			expect(lines()).toEqual(before)
			done()
			return { before, after }
		}
		const alone = await run(false)
		const among = await run(true)
		if (name !== 'a click') expect(alone.after).not.toEqual(alone.before)
		expect(among).toEqual(alone)
	})

	test('pages that move again before the editor took what arrived leave every mark on its page', async () => {
		const { session, page, ids, noted, arrives, spread, undo, done } = await drawnOnPage2()
		const { x } = page()
		const mine = ids()[1]
		const lines = ['there', mine].map(noted)
		await arrives((there) => [...there, ink('theirs', 1, 300)], spread)
		expect(page().x).toBeGreaterThan(x)
		session.insert!([{ id: 'next', type: 'stroke', x: page().x + 100, y: page().y + 100, w: 10, h: 10, size: 4, points: [[0, 0, 0.5], [10, 10, 0.5]] }])
		expect(['there', mine].map(noted)).toEqual(lines)
		await undo()
		await undo()
		expect(ids()).toEqual(['there', 'theirs'])
		done()
	})

	test('a text being typed stays open as somebody else’s ink moves the page, and is saved where it was put on it', async () => {
		const { target, session, press, page, ids, noted, arrives, undo, done } = await drawnOnPage2()
		const top = page().y
		const mine = ids()[1]
		const field = () => target.querySelector<HTMLTextAreaElement>('textarea.oxidian-drawing-textarea')
		/** Puts a text on page 2, the same place on it each time, and types; `meanwhile` happens before it is done. */
		const typed = async (meanwhile = async () => {}) => {
			session.setTool!('text')
			press('pointerdown', page().x + 200, page().y + 400)
			press('pointerup', page().x + 200, page().y + 400)
			await settle()
			field()!.value = 'Hello there'
			field()!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
			await meanwhile()
			expect(field()?.value).toBe('Hello there')
			field()!.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
			await settle()
			return ids().find((id) => !['there', mine, 'theirs'].includes(id))!
		}
		const place = (id: string) => (({ page, x, y, text }) => ({ page, x, y, text }))(JSON.parse(noted(id)!))
		const quiet = place(await typed())
		await undo()
		expect(ids()).toEqual(['there', mine])

		const there = noted('there')
		const text = await typed(() => arrives((there) => [...there, ink('theirs', 1, -70)]))
		expect(page().y).toBeGreaterThan(top)
		expect(place(text)).toEqual(quiet)
		expect(quiet).toMatchObject({ page: 2, text: 'Hello there' })
		await undo()
		expect(ids()).toEqual(['there', mine, 'theirs'])
		expect(noted('there')).toBe(there)
		done()
	})

	test.each([
		['a click', false, (press: Press, { x, y }: { x: number; y: number }) => press('pointerup', x, y)],
		['a drag there and back', true, (press: Press, { x, y }: { x: number; y: number }) => (press('pointermove', x, y), press('pointerup', x, y))],
		['a drag given up', true, (press: Press, { x, y }: { x: number; y: number }, session: DrawingSession) => (session.cancelPress!(), press('pointerup', x, y))]
	])('what somebody else deletes while it is in hand stays deleted after %s', async (_how, drags, end) => {
		const { ids, noted, arrives, draw, press, at, session, done } = await drawnOnPage2()
		const [mine] = ids().filter((id) => id !== 'there')
		session.setTool!('select')
		// (Or a drag there and back ends on the nearest line of it.)
		session.options.grid = false
		await settle()
		press('pointerdown', at.x, at.y)
		if (drags) press('pointermove', at.x + 40, at.y + 40)
		await arrives((there) => there.filter((a) => a.id !== mine))
		end(press, at, session)
		await settle()
		session.setTool!('pen')
		await draw()
		expect(ids()).toHaveLength(2)
		expect(noted(mine)).toBeUndefined()
		done()
	})

	test.each([['read', false], ['typed in', true]])('a text open as somebody else deletes it: %s', async (_how, typed) => {
		const { target, ids, arrives, draw, session, done } = await drawnOnPage2()
		await arrives((there) => [...there, { ...ink('words', 2, 500), type: 'text', text: 'Some words', w: 90, h: 24 } as unknown as Annotation])
		session.setTool!('select')
		session.select!(['words'])
		await settle()
		target.querySelector('.oxidian-drawing-editor')!.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
		await settle()
		const field = target.querySelector<HTMLTextAreaElement>('textarea.oxidian-drawing-textarea')
		expect(field).not.toBeNull()
		if (typed) {
			field!.value = 'Other words'
			field!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
		}
		await arrives((there) => there.filter((a) => a.id !== 'words'))
		session.setTool!('pen')
		await draw()
		expect(ids().includes('words')).toBe(typed)
		done()
	})

	test('what somebody else deletes while it is dragged somewhere else stays, where it was put', async () => {
		const { ids, arrives, press, at, session, done } = await drawnOnPage2()
		const [mine] = ids().filter((id) => id !== 'there')
		session.setTool!('select')
		await settle()
		press('pointerdown', at.x, at.y)
		press('pointermove', at.x + 40, at.y + 40)
		await arrives((there) => there.filter((a) => a.id !== mine))
		press('pointerup', at.x + 40, at.y + 40)
		await settle()
		expect(ids()).toContain(mine)
		done()
	})

	test('undo doesn’t bring back what somebody else deleted: what was there stays as it was given (`ownCoordinates`)', async () => {
		const { ids, arrives, undo, done } = await drawnOnPage2()
		await arrives((there) => there.filter((a) => a.id !== 'there'))
		expect(ids()).toHaveLength(1)
		await undo()
		expect(ids()).toEqual([])
		done()
	})
})

describe('what somebody else changes while it is in hand here', () => {
	const box = (id: string, x: number, extra: object = {}) => ({ id, type: 'rectangle', x, y: 100, w: 100, h: 60, ...extra }) as unknown as DrawingElement
	const words = (id: string, extra: object = {}) => ({ id, type: 'text', x: 100, y: 100, w: 100, h: 30, text: 'Old words', fontSize: 20, ...extra }) as unknown as DrawingElement
	const line = (id: string, y = 100) => ({ id, type: 'line', x: 100, y, w: 200, h: 0, points: [[0, 0], [200, 0]] }) as unknown as DrawingElement

	/** The editor on a drawing somebody else changes too, with no grid. */
	async function shared(elements: DrawingElement[]) {
		const follow = await followedDrawing()
		const renderText = (el: HTMLElement, text: string) => ((el.textContent = text), () => {})
		const editor = mounted(elements, { renderText }, (session) => {
			follow(session)
			const { onChange } = session
			session.onChange = (next) => {
				onChange(next)
				session.drawing = next
			}
			session.options.grid = false
		})
		const { session, target, canvas } = editor
		await settle()
		const drawn = () => session.drawing!.elements
		const change = async (next: DrawingElement[]) => {
			session.drawing = { ...session.drawing!, elements: next }
			await settle()
		}
		return {
			...editor,
			ids: () => drawn().map((el) => el.id),
			get: (id: string) => drawn().find((el) => el.id === id),
			press: (type: string, x: number, y: number, on: Element = canvas) => void on.dispatchEvent(pointer(type, x, y)),
			/** Somebody else changes some of an element, deletes it, brings it to the front, or adds one. */
			changes: (id: string, fields: object) => change(drawn().map((el) => (el.id === id ? ({ ...el, ...fields } as DrawingElement) : el))),
			deletes: (id: string) => change(drawn().filter((el) => el.id !== id)),
			brings: (id: string) => change([...drawn().filter((el) => el.id !== id), drawn().find((el) => el.id === id)!]),
			adds: (el: DrawingElement) => change([...drawn(), el]),
			/** This person does something else, which saves all the editor holds. */
			next: async () => {
				session.insert!([box('next', 900)])
				await settle()
			},
			undo: async () => {
				session.handleShortcut!('z', false)
				await settle()
			},
			/** Selects an element and opens its text. */
			open: async (id: string) => {
				session.setTool!('select')
				session.select!([id])
				await settle()
				pressKey(target.querySelector('.oxidian-drawing-editor')!, 'Enter')
				await settle()
				return target.querySelector<HTMLTextAreaElement>('textarea.oxidian-drawing-textarea')!
			}
		}
	}

	test.each([['a text', words('t')], ['a label', box('t', 100, { text: 'Old words' })]])('%s open and left as it was: their words stay, and there is nothing to save or undo', async (_, el) => {
		const { open, changes, saved, get, next, undo, ids, done } = await shared([el])
		const field = await open('t')
		await changes('t', { text: 'Their words' })
		pressKey(field, 'Escape')
		await settle()
		expect(saved).toHaveLength(0)
		await next()
		expect(get('t')!.text).toBe('Their words')
		// (One step back takes back `next`, and there is none before it.)
		await undo()
		await undo()
		expect(ids()).toEqual(['t'])
		expect(get('t')!.text).toBe('Their words')
		done()
	})

	test('a text open and typed in: what was typed stands, and undo gives their words', async () => {
		const { open, changes, get, undo, done } = await shared([words('t')])
		const field = await open('t')
		typeIn(field, 'My words')
		await changes('t', { text: 'Their words' })
		pressKey(field, 'Escape')
		await settle()
		expect(get('t')!.text).toBe('My words')
		await undo()
		expect(get('t')!.text).toBe('Their words')
		done()
	})

	test.each([['left as it was', false], ['typed in', true]])('a text open as it is deleted and put back somewhere else, %s: it is where they put it', async (_, typed) => {
		const { open, deletes, adds, next, get, done } = await shared([words('t')])
		const field = await open('t')
		if (typed) typeIn(field, 'My words')
		await deletes('t')
		await adds(words('t', { x: 400 }))
		pressKey(field, 'Escape')
		await settle()
		await next()
		expect(get('t')).toMatchObject({ x: 400, text: typed ? 'My words' : 'Old words' })
		done()
	})

	test('a line’s label opened and left empty: gone with the line they delete, and else nothing to save or undo', async () => {
		const { session, press, target, deletes, changes, ids, get, saved, next, undo, done } = await shared([line('l'), line('m', 300)])
		/** Opens the empty label of the line at `y`, and leaves it so; `meanwhile` happens with it open. */
		const looked = async (y: number, meanwhile: () => Promise<void>) => {
			session.setTool!('text')
			press('pointerdown', 150, y)
			press('pointerup', 150, y)
			await settle()
			const field = target.querySelector<HTMLTextAreaElement>('textarea.oxidian-drawing-textarea')
			expect(field?.value).toBe('')
			await meanwhile()
			pressKey(field!, 'Escape')
			await settle()
		}
		await looked(100, () => deletes('l'))
		await looked(300, () => changes('m', { stroke: 'red' }))
		expect(saved).toHaveLength(0)
		await next()
		expect(ids()).toEqual(['m', 'next'])
		expect(get('m')).toEqual({ ...line('m', 300), stroke: 'red' })
		await undo()
		await undo()
		expect(ids()).toEqual(['m'])
		done()
	})

	test('a line’s label typed is on it where it was clicked, and one undo takes it away', async () => {
		const { session, press, target, get, undo, done } = await shared([line('l')])
		session.setTool!('text')
		press('pointerdown', 150, 100)
		press('pointerup', 150, 100)
		await settle()
		const field = target.querySelector<HTMLTextAreaElement>('textarea.oxidian-drawing-textarea')!
		typeIn(field, 'Label')
		pressKey(field, 'Escape')
		await settle()
		expect(get('l')).toMatchObject({ text: 'Label', labelAt: 0.25 })
		await undo()
		expect(get('l')).toEqual(line('l'))
		done()
	})

	/** Drags with Select from one place to another; `meanwhile` happens before it is let go. */
	const drag = async ({ session, press }: Pick<Awaited<ReturnType<typeof shared>>, 'session' | 'press'>, from: [number, number], to: [number, number], meanwhile = async () => {}) => {
		session.setTool!('select')
		await settle()
		press('pointerdown', ...from)
		press('pointermove', ...to)
		await meanwhile()
		press('pointerup', ...to)
		await settle()
	}

	test.each(['pressed', 'dragged', 'open', 'typed in', 'marquee', 'stroke'])('a shape they bring to the front stays there, whatever is in hand here: %s', async (hand) => {
		const editor = await shared([box('a', 100), words('b', { x: 150 }), words('t', { x: 400 })])
		const { session, press, open, brings, ids, next, undo, done } = editor
		const field = hand === 'open' || hand === 'typed in' ? await open('t') : null
		if (field) {
			if (hand === 'typed in') typeIn(field, 'My words')
			await brings('a')
			pressKey(field, 'Escape')
			await settle()
		} else {
			session.setTool!(hand === 'stroke' ? 'pen' : 'select')
			await settle()
			const [x, y] = hand === 'marquee' || hand === 'stroke' ? [700, 500] : [110, 150]
			press('pointerdown', x, y)
			if (hand !== 'pressed') press('pointermove', x + 40, y + 40)
			await brings('a')
			press('pointerup', x + (hand === 'pressed' ? 0 : 40), y + (hand === 'pressed' ? 0 : 40))
			await settle()
		}
		await next()
		const order = () => ids().filter((id) => ['a', 'b', 't'].includes(id))
		expect(order()).toEqual(['b', 't', 'a'])
		// (Undoing what was done here leaves it there too.)
		await undo()
		await undo()
		expect(order()).toEqual(['b', 't', 'a'])
		done()
	})

	test('a shape dragged here as they colour and move it is where it was dropped, in their colour; undo takes back the drag alone', async () => {
		const editor = await shared([box('a', 100, { fill: 'blue' })])
		const { changes, get, undo, done } = editor
		await drag(editor, [120, 120], [160, 150], () => changes('a', { fill: 'red', x: 500 }))
		expect(get('a')).toMatchObject({ x: 140, y: 130, fill: 'red' })
		await undo()
		expect(get('a')).toEqual(box('a', 500, { fill: 'red' }))
		done()
	})

	const arrow = { ...line('l', 130), type: 'arrow', x: 200, start: { id: 'a' }, end: { id: 'b' } } as unknown as DrawingElement

	/** Somebody else moves a shape down to `y`, the lines on it going along as their editor routes them. */
	const moves = async ({ session }: Pick<Awaited<ReturnType<typeof shared>>, 'session'>, id: string, y: number) => {
		const { elements } = session.drawing!
		session.drawing = { ...session.drawing!, elements: asSaved(moveBy(elements, new Set([id]), 0, y - elements.find((el) => el.id === id)!.y)) }
		await settle()
	}

	test('a shape dropped here as they moved it and the one its arrow goes to: the arrow is on both where they are', async () => {
		const editor = await shared([box('a', 100), box('b', 400), arrow])
		await drag(editor, [120, 120], [160, 150], async () => {
			await moves(editor, 'a', 300)
			await moves(editor, 'b', 500)
		})
		const drawn = editor.session.drawing!.elements
		expect(editor.get('a')).toMatchObject({ x: 140, y: 130 })
		expect(editor.get('b')).toMatchObject({ x: 400, y: 500 })
		expect(editor.get('l')).toEqual(asSaved(reroute([box('a', 140, { y: 130 }), box('b', 400, { y: 500 }), arrow]))[2])
		expect(drawn.map((el) => el.id)).toEqual(['a', 'b', 'l'])
		editor.done()
	})

	/** Undoes and does again what was done here, and gives what is there after each. */
	const thereAndBack = async ({ session, undo, ids }: Pick<Awaited<ReturnType<typeof shared>>, 'session' | 'undo' | 'ids'>) => {
		await undo()
		const undone = ids()
		session.handleShortcut!('z', true)
		await settle()
		return [undone, ids()]
	}

	test.each([['dragged', ['a', 'b']], ['deleted', ['b']]] as const)('an arrow they delete after the box it is on was %s here stays deleted, undone and done again', async (how, left) => {
		const editor = await shared([box('a', 100), box('b', 400), arrow])
		const { session, target, get, deletes } = editor
		if (how === 'dragged') await drag(editor, [120, 120], [160, 150])
		else {
			session.select!(['a'])
			await settle()
			pressKey(target.querySelector('.oxidian-drawing-editor')!, 'Delete')
			await settle()
		}
		expect(get('l')).not.toEqual(arrow)
		await deletes('l')
		expect(await thereAndBack(editor)).toEqual([['a', 'b'], [...left]])
		editor.done()
	})

	test('a bend they put into the arrow of a box dragged here stays, let go or undone', async () => {
		const bend = (editor: Awaited<ReturnType<typeof shared>>) => editor.changes('l', { points: [[0, 0, 0], [140, 90, 0], [280, 0, 0]] })
		const after = await shared([box('a', 100), box('b', 400), arrow])
		await drag(after, [120, 120], [160, 150])
		await bend(after)
		await after.undo()
		expect((after.get('l') as { points: number[][] }).points).toHaveLength(3)
		after.done()

		const during = await shared([box('a', 100), box('b', 400), arrow])
		await drag(during, [120, 120], [160, 150], () => bend(during))
		expect((during.get('l') as { points: number[][] }).points).toHaveLength(3)
		during.done()
	})

	test('an arrow they colour after the box it was on was deleted or dragged here is on it again, undone', async () => {
		const editor = await shared([box('a', 100), box('b', 400), arrow])
		const { session, target, get, changes, undo } = editor
		session.select!(['a'])
		await settle()
		pressKey(target.querySelector('.oxidian-drawing-editor')!, 'Delete')
		await settle()
		await changes('l', { stroke: 'red' })
		await undo()
		expect(get('l')).toMatchObject({ stroke: 'red', start: { id: 'a' }, end: { id: 'b' } })
		session.handleShortcut!('z', true)
		await settle()
		expect(get('l')).toMatchObject({ stroke: 'red', end: { id: 'b' } })
		expect((get('l') as { start?: unknown }).start).toBeUndefined()
		editor.done()

		const dragged = await shared([box('a', 100), box('b', 400), arrow])
		await drag(dragged, [120, 120], [160, 150])
		await dragged.changes('l', { stroke: 'red' })
		await dragged.undo()
		expect(dragged.get('l')).toMatchObject({ stroke: 'red', x: 200, y: 130, w: 200, h: 0 })
		dragged.done()
	})

	/** A map of three ideas, sized as its device measures text. */
	const mapOf = (measure: typeof estimateText) => {
		let map: DrawingElement[] = [newRoot('root', { x: 500, y: 500 }, measure)]
		for (const id of ['one', 'two', 'three']) map = addIdea(map, 'root', id, measure, { side: 'right' })!
		return asSaved(settleMindMaps(map.map((el) => ({ ...el, text: `Idea ${el.id}` }) as DrawingElement), measure))
	}

	test('an idea they delete after another was deleted here, which only moved it up, stays deleted', async () => {
		const editor = await shared(mapOf(estimateText))
		const { session, target, get, deletes, done } = editor
		const { y } = get('three')!
		session.select!(['one'])
		await settle()
		pressKey(target.querySelector('.oxidian-drawing-editor')!, 'Delete')
		await settle()
		expect(get('three')!.y).toBeLessThan(y)
		await deletes('three')
		expect(await thereAndBack(editor)).toEqual([['root', 'one', 'two'], ['root', 'two']])
		done()
	})

	test('an idea they delete after its map was only measured in other fonts here stays deleted', async () => {
		const editor = await shared([box('a', 100), ...mapOf((text, size) => estimateText(text, size) * 1.3)])
		const { get, deletes, done } = editor
		const was = [get('root'), get('three')]
		await drag(editor, [120, 120], [160, 150])
		expect(get('root')!.w).toBeLessThan(was[0]!.w)
		expect(get('three')!.w).toBeLessThan(was[1]!.w)
		await deletes('three')
		expect(await thereAndBack(editor)).toEqual([['a', 'root', 'one', 'two'], ['a', 'root', 'one', 'two']])
		done()
	})

	test('a map they delete after it was dragged here is there again as a whole with undo', async () => {
		const editor = await shared(mapOf(estimateText))
		const { session, get, ids, undo, done } = editor
		const { x, y, w, h } = get('root') as BoxElement
		await drag(editor, [x + w / 2, y + h / 2], [x + w / 2 + 60, y + h / 2 + 40])
		expect(get('root')!.x).toBeCloseTo(x + 60)
		session.drawing = { ...session.drawing!, elements: [] }
		await settle()
		await undo()
		expect(ids()).toEqual(['root', 'one', 'two', 'three'])
		done()
	})

	const [dragged, resized, turned] = [{ handle: null, x: 150, y: 130 }, { handle: 'se', x: 200, y: 160 }, { handle: 'rotate-ne', x: 205, y: 95 }]
	test.each([
		['a drag', dragged, false],
		['a resize', resized, false],
		['a turn', turned, false],
		['a drag, as they move the shape and its arrow,', dragged, true],
		['a resize, as they move the shape and its arrow,', resized, true],
		['a turn, as they move the shape and its arrow,', turned, true]
	])('%s there and back saves nothing, takes no undo step and leaves redo', async (_, { handle, x, y }, moved) => {
		const editor = await shared([box('a', 100), box('b', 400), ...(moved ? [arrow] : [])])
		const { session, target, press, saved, get, undo, done } = editor
		await drag({ session, press }, [450, 130], [450, 330])
		await undo()
		expect(saved).toHaveLength(2)
		session.select!(['a'])
		await settle()
		const on = handle ? target.querySelector(`[data-handle="${handle}"]`)! : undefined
		expect(on).not.toBeNull()
		press('pointerdown', x, y, on)
		press('pointermove', x + 40, y + 40, on)
		await settle()
		if (moved) await moves(editor, 'a', 180)
		const there = [get('a'), get('l')]
		press('pointermove', x, y, on)
		press('pointerup', x, y, on)
		await settle()
		expect(saved).toHaveLength(2)
		expect([get('a'), get('l')]).toEqual(there)
		expect(there[0]).toEqual(box('a', 100, moved ? { y: 180 } : {}))
		session.handleShortcut!('z', true)
		await settle()
		expect(get('b')!.y).toBe(300)
		done()
	})

	test('an idea dragged there and back saves nothing, though the one before it is gone', async () => {
		let map: DrawingElement[] = [newRoot('root', { x: 300, y: 300 }, estimateText)]
		for (const id of ['first', 'second']) map = addIdea(map, 'root', id, estimateText, { side: 'right' })!
		const { session, press, saved, get, done } = await shared(asSaved(settleMindMaps(map.filter((el) => el.id !== 'first'), estimateText)))
		session.setTool!('select')
		await settle()
		const second = get('second') as BoxElement
		const [x, y] = [second.x + second.w / 2, second.y + second.h / 2]
		press('pointerdown', x, y)
		press('pointermove', x + 30, y + 5)
		press('pointermove', x, y)
		press('pointerup', x, y)
		await settle()
		expect(saved).toHaveLength(0)
		expect(get('second')).toEqual(second)
		done()
	})

	test('a line on the shape dragged here stays deleted, let go without another move', async () => {
		const editor = await shared([box('a', 100), { ...line('l', 130), x: 200, start: { id: 'a' } } as DrawingElement])
		const { deletes, ids, get, undo, done } = editor
		await drag(editor, [120, 120], [160, 150], () => deletes('l'))
		expect(get('a')).toMatchObject({ x: 140, y: 130 })
		expect(ids()).toEqual(['a'])
		await undo()
		expect(ids()).toEqual(['a'])
		done()
	})

	test('two shapes pressed together that they delete one after the other are both gone', async () => {
		const { session, press, deletes, ids, next, done } = await shared([box('a', 100), box('b', 300)])
		session.setTool!('select')
		session.select!(['a', 'b'])
		await settle()
		press('pointerdown', 120, 120)
		await deletes('a')
		await deletes('b')
		press('pointerup', 120, 120)
		await settle()
		await next()
		expect(ids()).toEqual(['next'])
		done()
	})

	test('a shape pressed as they delete it is selected no more, the one selected with it still is', async () => {
		const { session, press, deletes, done } = await shared([box('a', 100), box('b', 300)])
		session.setTool!('select')
		session.select!(['a', 'b'])
		await settle()
		press('pointerdown', 120, 120)
		await deletes('a')
		press('pointerup', 120, 120)
		await settle()
		expect([...session.selectedIds]).toEqual(['b'])
		done()
	})

	/** Runs `test` on a page that lays every text out as 140 × 40; `laidOut` has the editor measure them. */
	async function inOtherFonts(test: (laidOut: () => Promise<void>) => Promise<void>) {
		const seen = new Map<() => void, number>()
		const Observer = globalThis.ResizeObserver
		globalThis.ResizeObserver = class {
			constructor(private measure: () => void) {}
			observe = () => void seen.set(this.measure, 0)
			unobserve = () => {}
			disconnect = () => void seen.delete(this.measure)
		} as unknown as typeof ResizeObserver
		// (An element in the canvas is only an `Element` in happy-dom, which has no such sizes.)
		const proto = (window as unknown as { Element: typeof Element }).Element.prototype as HTMLElement
		Object.defineProperties(proto, { offsetWidth: { configurable: true, get: () => 139 }, offsetHeight: { configurable: true, get: () => 40 } })
		try {
			await test(async () => {
				for (const measure of [...seen.keys()]) measure()
				await Bun.sleep(40)
			})
		} finally {
			globalThis.ResizeObserver = Observer
			for (const key of ['offsetWidth', 'offsetHeight']) delete (proto as unknown as Record<string, unknown>)[key]
		}
	}

	test.each([['only shown', false], ['pressed', true]])('a text that measures bigger here, %s as they delete it, stays deleted', (_, pressed) =>
		inOtherFonts(async (laidOut) => {
			const { session, press, deletes, saved, ids, get, next, done } = await shared([words('t', { autoSize: true }), words('u', { x: 400, autoSize: true })])
			session.setTool!('select')
			await settle()
			if (pressed) press('pointerdown', 120, 110)
			await laidOut()
			expect(saved).toHaveLength(0)
			await deletes('t')
			if (pressed) press('pointerup', 120, 110)
			await settle()
			await next()
			expect(ids()).toEqual(['u', 'next'])
			// (The premise: they were measured, and that size is saved with what is done next.)
			expect(get('u')).toMatchObject({ w: 140, h: 40 })
			done()
		})
	)

	/** The field of a frame's name, opened. */
	const naming = async ({ target, canvas }: Pick<Awaited<ReturnType<typeof shared>>, 'target' | 'canvas'>) => {
		canvas.dispatchEvent(new (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent('dblclick', { clientX: 100, clientY: 130, bubbles: true }))
		await settle()
		return target.querySelector<HTMLInputElement>('input.oxidian-drawing-rename')!
	}

	test.each([
		['left as it was', '', false, ['b']],
		['typed in before', 'My name', true, ['f', 'b']],
		['typed in after', 'My name', false, ['f', 'b']],
		['emptied', ' ', true, ['b']]
	])('a frame’s name open, %s, as they delete the frame', async (_, name, before, left) => {
		const editor = await shared([box('f', 100, { type: 'frame', name: 'Old name' }), box('b', 500)])
		const { target, deletes, changes, saved, ids, get, undo, done } = editor
		const field = await naming(editor)
		if (name && before) typeIn(field, name)
		await deletes('f')
		// (And once more, with the frame only here.)
		await changes('b', { fill: 'red' })
		if (name && !before) typeIn(field, name)
		pressKey(field, 'Enter')
		await settle()
		expect(target.querySelector('input.oxidian-drawing-rename')).toBeNull()
		expect(ids()).toEqual(left)
		expect(get('f')?.name).toBe(left.length > 1 ? 'My name' : undefined)
		expect(saved).toHaveLength(left.length - 1)
		// (The keys are the editor's again. Undone, the name was never typed, so the frame is gone.)
		await editor.next()
		expect(ids()).toEqual([...left, 'next'])
		await undo()
		expect(ids()).toEqual(left)
		await undo()
		expect(ids()).toEqual(['b'])
		done()
	})

	test('a frame’s name open as they delete the frame, and something put in from outside: the frame isn’t saved again', async () => {
		const editor = await shared([box('f', 100, { type: 'frame', name: 'Old name' }), box('b', 500)])
		await naming(editor)
		await editor.deletes('f')
		await editor.next()
		expect(editor.ids()).toEqual(['b', 'next'])
		expect(editor.target.querySelector('input.oxidian-drawing-rename')).toBeNull()
		editor.done()
	})

	test.each([['left as it was', false], ['typed in', true]])('a frame’s name open, %s, as they rename it', async (_, typed) => {
		const editor = await shared([box('f', 100, { type: 'frame', name: 'Old name' })])
		const { changes, saved, get, done } = editor
		const field = await naming(editor)
		expect(field.value).toBe('Old name')
		if (typed) typeIn(field, 'My name')
		await changes('f', { name: 'Their name' })
		pressKey(field, 'Enter')
		await settle()
		expect(get('f')!.name).toBe(typed ? 'My name' : 'Their name')
		expect(saved).toHaveLength(typed ? 1 : 0)
		done()
	})
})

/** The event of the mouse leaving an element for another. */
function leaving(type: 'pointerleave' | 'pointerout', to: Element | null) {
	const PointerEvent = (window as unknown as { PointerEvent: typeof globalThis.PointerEvent }).PointerEvent
	return new PointerEvent(type, { relatedTarget: to, bubbles: type === 'pointerout' })
}

describe('the pointer over a host’s layer under the canvas (a PDF’s words), live', () => {
	const layered = () => {
		let words!: HTMLElement
		const editor = mounted([], {
			background: {
				mount: (el: HTMLElement) => {
					words = el.ownerDocument.createElement('span')
					el.appendChild(words)
				},
				view: () => {},
				unmount: () => {}
			}
		})
		/** The mouse goes from one element to another, as the browser says it. */
		const moves = async (from: Element, to: Element | null, x: number, y: number) => {
			const layer = from === editor.canvas ? from : from.parentElement!
			layer.dispatchEvent(leaving('pointerleave', to))
			if (to) await over(to, x, y)
			else await Bun.sleep(packetMs + 20)
		}
		const over = async (on: Element, x: number, y: number) => {
			on.dispatchEvent(pointer('pointermove', x, y))
			await Bun.sleep(packetMs + 20)
		}
		return { ...editor, words, moves, over }
	}

	test('stays where it is on the page for the others, and follows it there', async () => {
		const { canvas, words, moves, over, shownAt, done } = layered()
		await over(canvas, 100, 100)
		expect(shownAt()).toEqual([100, 100])
		await moves(canvas, words, 110, 100)
		expect(shownAt()).toEqual([110, 100])
		await over(words, 140, 105)
		expect(shownAt()).toEqual([140, 105])
		await moves(words, canvas, 150, 110)
		expect(shownAt()).toEqual([150, 110])
		done()
	})

	test('goes from the words to beside the page, and on to the canvas, without ever being gone for them', async () => {
		const { target, awareness, canvas, words, moves, over, shownAt, done } = layered()
		const editorItself = target.querySelector('.oxidian-drawing-editor')!
		await over(words, 100, 100)
		const seen: unknown[] = []
		awareness.on('update', () => seen.push(shownAt()))
		await moves(words, editorItself, 100, 140)
		expect(shownAt()).toEqual([100, 140])
		await over(editorItself, 100, 160)
		expect(shownAt()).toEqual([100, 160])
		editorItself.dispatchEvent(leaving('pointerout', canvas))
		await over(canvas, 100, 180)
		await moves(canvas, words, 100, 100)
		await moves(words, canvas, 100, 190)
		expect(shownAt()).toEqual([100, 190])
		expect(seen).not.toContain(null)
		done()
	})

	test('is gone for them once it goes from beside the page to the tools', async () => {
		const { target, words, moves, shownAt, done } = layered()
		const editorItself = target.querySelector('.oxidian-drawing-editor')!
		const tool = editorItself.querySelector('button')!
		await moves(words, editorItself, 100, 140)
		expect(shownAt()).toEqual([100, 140])
		editorItself.dispatchEvent(leaving('pointerout', tool))
		await Bun.sleep(packetMs + 20)
		expect(shownAt()).toBeNull()
		tool.dispatchEvent(pointer('pointermove', 100, 10))
		await Bun.sleep(packetMs + 20)
		expect(shownAt()).toBeNull()
		done()
	})

	test('is gone for them once it leaves either for somewhere else', async () => {
		const { target, canvas, words, moves, over, shownAt, done } = layered()
		await over(words, 100, 100)
		await moves(words, target.ownerDocument.body, 0, 0)
		// (The body takes no part in it: nothing puts the pointer back.)
		expect(shownAt()).toBeNull()
		await over(canvas, 120, 100)
		expect(shownAt()).toEqual([120, 100])
		await moves(canvas, null, 0, 0)
		expect(shownAt()).toBeNull()
		done()
	})
})

describe('the way of the pointer, live: of something in hand, or only the pointer’s', () => {
	/** How far across the pointer was in each sample that went with nothing in hand beside it. */
	const bareWay = (awareness: Awareness) => {
		const way: number[] = []
		awareness.on('update', () => {
			const state = awareness.getLocalState()
			if (!state?.[DRAFT_FIELD]) way.push(...((state?.[MOTION_FIELD] as Motion | null | undefined)?.samples ?? []).map((sample) => sample[1]))
		})
		return way
	}
	/** Hovers, then presses and drags at some speed over a few packets, lets go and hovers again. */
	const drags = async (on: Element) => {
		on.dispatchEvent(hover(50))
		await Bun.sleep(packetMs + 20)
		on.dispatchEvent(pointer('pointerdown', 100, 100))
		for (const x of [100, 110, 120, 130, 140, 150]) {
			on.dispatchEvent(pointer('pointermove', x, 100))
			await Bun.sleep(30)
		}
		on.dispatchEvent(pointer('pointerup', 150, 100))
		// (What was committed stays in the state for a moment, as put down.)
		await Bun.sleep(dropClearMs + packetMs + 20)
		on.dispatchEvent(hover(300))
		await Bun.sleep(packetMs + 20)
	}
	const hover = (x: number) => new (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: x, clientY: 100, bubbles: true })
	const dragged = (way: readonly number[]) => way.filter((x) => x >= 100 && x < 150)

	test.each([
		['the eraser, where there is nothing yet', 'eraser'],
		['the pen', 'pen']
	] as const)('%s: goes with what is in hand', async (_, tool) => {
		const { session, awareness, sent, canvas, done } = mounted()
		session.setTool!(tool)
		const way = bareWay(awareness)
		await drags(canvas)
		expect(dragged(way)).toEqual([])
		expect(way).toContain(50)
		expect(way).toContain(300)
		expect(sent.some((d) => d?.state === 'held')).toBe(true)
		expect(sent.at(-1)).toBeNull()
		done()
	})

	test('more shapes resized at once than a draft carries: the same', async () => {
		const many = Array.from({ length: maxDraftElements + 1 }, (_, i): BoxElement => ({ id: `r${i}`, type: 'rectangle', x: 0, y: 0, w: 100, h: 100 }))
		const { session, awareness, sent, saved, canvas, done } = mounted(many)
		session.select!(many.map(({ id }) => id))
		await settle()
		const way = bareWay(awareness)
		await drags(canvas.querySelector('[data-handle="se"]')!)
		// (The premise: all of them were resized, by the corner that was pressed.)
		expect(saved.at(-1)?.elements.filter((el) => el.w > 120)).toHaveLength(many.length)
		expect(dragged(way)).toEqual([])
		expect(way).toContain(300)
		expect(sent.filter(Boolean).every((d) => d!.body === null)).toBe(true)
		done()
	})

	test('something of the host’s dragged on its layer, which says nothing of it: the same', async () => {
		let layer!: HTMLElement
		const { awareness, sent, done } = mounted([], { background: { mount: (el: HTMLElement) => void (layer = el), view: () => {}, unmount: () => {} } })
		const way = bareWay(awareness)
		await drags(layer)
		expect(dragged(way)).toEqual([])
		expect(way).toContain(300)
		expect(sent.at(-1)).toBeNull()
		done()
	})

	test('a tool of the host’s that says nothing of what it drags: the same', async () => {
		const { session, awareness, sent, canvas, done } = mounted([], { hostTools: [{ id: 'cut-out', icon: 'crop', label: 'Cut out' }] })
		session.setTool!('cut-out')
		const way = bareWay(awareness)
		await drags(canvas)
		expect(dragged(way)).toEqual([])
		expect(way).toContain(300)
		expect(sent.at(-1)).toBeNull()
		done()
	})

	test('something the host holds, while a box selects on the canvas: the same', async () => {
		const { session, awareness, canvas, done } = mounted()
		session.hostDraft!.hold({ area: 1 })
		const way = bareWay(awareness)
		await drags(canvas)
		expect(dragged(way)).toEqual([])
		done()
	})

	test('who may only read has nothing in hand: the pointer glides on alone', async () => {
		let layer!: HTMLElement
		const { awareness, done } = mounted([], { background: { mount: (el: HTMLElement) => void (layer = el), view: () => {}, unmount: () => {} } }, undefined, { propertiesWait: () => null, readOnly: true })
		const way = bareWay(awareness)
		await drags(layer)
		expect(dragged(way).length).toBeGreaterThan(2)
		done()
	})

	test.each([
		['pointerup', false],
		['pointercancel', false],
		['pointerup', true]
	] as const)('let go of outside the editor, it isn’t in hand any more (%s, in a pop-out window: %p)', async (type, isMoved) => {
		let layer!: HTMLElement
		const { target, sent, done } = mounted([], { background: { mount: (el: HTMLElement) => void (layer = el), view: () => {}, unmount: () => {} } })
		const where = isMoved ? new Window() : window
		if (isMoved) {
			// (Obsidian moves the view's elements over; here only what says which window they are in.)
			const root = target.querySelector('.oxidian-drawing-editor')!
			Object.defineProperty(root, 'ownerDocument', { configurable: true, value: where.document })
			layer.dispatchEvent(pointer('pointerover', 100, 100))
		}
		for (const x of [100, 110, 120, 130, 140]) {
			layer.dispatchEvent(pointer('pointermove', x, 100))
			await Bun.sleep(30)
		}
		expect(sent.at(-1)).toMatchObject({ state: 'held', body: null })
		where.dispatchEvent(pointer(type, 900, 900) as never)
		await Bun.sleep(packetMs + 20)
		expect(sent.at(-1)).toBeNull()
		done()
	})

	test('while a text box is open, with nothing typed yet: the same; a shape pressed and not moved yet is only pointed at', async () => {
		const { target, session, awareness, canvas, done } = mounted([{ id: 'a', type: 'rectangle', x: 90, y: 90, w: 100, h: 20 }])
		const way = bareWay(awareness)
		canvas.dispatchEvent(pointer('pointerdown', 100, 100))
		canvas.dispatchEvent(pointer('pointermove', 101, 100))
		await Bun.sleep(packetMs + 20)
		expect(way).toContain(101)
		canvas.dispatchEvent(pointer('pointerup', 101, 100))
		session.setTool!('text')
		canvas.dispatchEvent(pointer('pointerdown', 400, 400))
		canvas.dispatchEvent(pointer('pointerup', 400, 400))
		await settle()
		expect(target.querySelector('textarea.oxidian-drawing-textarea')).not.toBeNull()
		for (const x of [500, 510, 520, 530, 540]) {
			canvas.dispatchEvent(hover(x))
			await Bun.sleep(30)
		}
		await Bun.sleep(packetMs + 20)
		expect(way.filter((x) => x >= 500)).toEqual([])
		done()
	})

	test('selecting with a box makes nothing: the pointer glides on alone', async () => {
		const { awareness, sent, canvas, done } = mounted()
		const way = bareWay(awareness)
		await drags(canvas)
		expect(dragged(way).length).toBeGreaterThan(2)
		expect(sent.filter(Boolean)).toEqual([])
		done()
	})
})

describe('a text typed in, live', () => {
	test('finishing typing drops it with what was typed: the others keep it until the change arrives', async () => {
		const { target, session, sent, saved, canvas, done } = mounted()
		session.setTool!('text')
		canvas.dispatchEvent(pointer('pointerdown', 200, 200))
		canvas.dispatchEvent(pointer('pointerup', 200, 200))
		await settle()

		const field = target.querySelector<HTMLTextAreaElement>('textarea.oxidian-drawing-textarea')!
		expect(field).not.toBeNull()
		field.value = 'Hello there'
		field.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
		await settle()
		// (The premise: the text box was in hand from when it opened, and went to the others as held.)
		expect(heldOf(sent, 'text').length).toBeGreaterThan(0)
		expect(saved).toHaveLength(0)

		field.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
		await settle()

		expect(target.querySelector('textarea.oxidian-drawing-textarea')).toBeNull()
		expect(saved).toHaveLength(1)
		const last = sent.at(-1)
		expect(last?.state).toBe('dropped')
		const body = last!.body as { g: string; put: { id: string; text?: string }[] }
		expect(body.g).toBe('text')
		expect(body.put[0].text).toBe('Hello there')
		expect(body.put[0].id).toBe(saved[0].elements[0].id)
		done()
	})
})

describe('the pen on a zoomed drawing', () => {
	/** Zooms by Ctrl + wheel, one 15% step per notch, and returns the zoom now. */
	async function zoomBy(canvas: SVGSVGElement, session: DrawingSession, notches: number) {
		const Wheel = (window as unknown as { WheelEvent: typeof WheelEvent }).WheelEvent
		for (let i = 0; i < Math.abs(notches); i++) {
			const e = new Wheel('wheel', { deltaY: notches > 0 ? -100 : 100, clientX: 0, clientY: 0, bubbles: true, cancelable: true })
			// (happy-dom's wheel events carry no keys and no place.)
			for (const [key, value] of Object.entries({ ctrlKey: true, clientX: 0, clientY: 0 })) Object.defineProperty(e, key, { value })
			canvas.dispatchEvent(e)
		}
		await settle()
		return session.camera.zoom
	}
	/** The points of SVG path data. */
	const pointsOf = (d: string) => {
		const n = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
		return Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]])
	}

	test('small loops at 400%: what is shown while drawing is under the pen, and is what the lift saves', async () => {
		const { target, session, canvas, done } = mounted()
		const zoom = await zoomBy(canvas, session, 10)
		expect(zoom).toBeGreaterThan(3)
		session.setTool!('pen')
		// Loops 16 px across, as small handwriting is.
		const at = (i: number) => [200 + i * 0.4 + Math.sin(i / 5) * 8, 200 + Math.cos(i / 5) * 8] as const
		canvas.dispatchEvent(pointer('pointerdown', ...at(0)))
		for (let i = 1; i <= 120; i++) canvas.dispatchEvent(pointer('pointermove', ...at(i)))
		await settle()
		const ink = () => [...target.querySelectorAll<SVGPathElement>('svg.oxidian-drawing-canvas path')].map((p) => p.getAttribute('d') ?? '').filter((d) => d.startsWith('M') && d.length > 400)
		const live = ink()
		expect(live).toHaveLength(1)

		canvas.dispatchEvent(pointer('pointerup', ...at(120)))
		await settle()
		const kept = ink()
		expect(kept).toHaveLength(1)

		const [shown, saved] = [pointsOf(live[0]), pointsOf(kept[0])]
		const nearest = (p: readonly number[], line: number[][]) => Math.min(...line.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))
		for (const p of saved) expect(nearest(p, shown) * zoom).toBeLessThan(2.5)
		// Its ink reaches 2 px from the pen's path (a 4 px pen), and a little for the easing.
		const { camera } = session
		const path = Array.from({ length: 1201 }, (_, i) => at(i / 10)).map(([x, y]) => [(x - camera.x) / zoom, (y - camera.y) / zoom])
		for (const p of shown) expect(nearest(p, path) * zoom).toBeLessThan(3.2)
		done()
	})

	test('a pencil has its grain at any zoom: every mask asked for is there, live and saved', async () => {
		const line = { type: 'stroke', x: 0, w: 10, h: 0, points: [[0, 0, 0.5], [10, 0, 0.5]], brush: 'pencil' }
		// (The first's fineness is its own, the second's from its pen, the third's as the second's.)
		const { target, done } = mounted([{ ...line, id: 'p', y: 0, size: 4, grain: 0.125 }, { ...line, id: 'q', y: 50, size: 4 }, { ...line, id: 'r', y: 90, size: 1, grain: 1 }] as unknown as DrawingElement[])
		await settle()
		const asked = [...target.querySelectorAll('.oxidian-drawing-el [mask]')].map((el) => el.getAttribute('mask')!.slice(5, -1))
		expect(asked).toHaveLength(3)
		expect(new Set(asked).size).toBe(2)
		for (const id of asked) {
			const mask = target.querySelector(`mask[id="${id}"]`)
			const paper = mask?.querySelector('rect')?.getAttribute('fill')?.slice(5, -1)
			expect(target.querySelector(`pattern[id="${paper}"] image`)?.getAttribute('href')).toStartWith('data:image/bmp;base64,')
		}
		done()
	})

	const draw = async (canvas: SVGSVGElement) => {
		canvas.dispatchEvent(pointer('pointerdown', 100, 100))
		for (let i = 1; i <= 20; i++) canvas.dispatchEvent(pointer('pointermove', 100 + i * 4, 100 + i))
		canvas.dispatchEvent(pointer('pointerup', 180, 120))
		await settle()
	}

	test('pen and highlighter are as thick on screen at any zoom; their strokes then scale with the drawing', async () => {
		for (const notches of [0, 10, -8]) {
			const { session, saved, canvas, done } = mounted()
			const zoom = await zoomBy(canvas, session, notches)
			if (notches) expect(Math.abs(Math.log2(zoom))).toBeGreaterThan(1)
			else expect(zoom).toBe(1)
			for (const [tool, onScreen] of [['pen', 4], ['highlighter', 16]] as const) {
				session.setTool!(tool)
				await draw(canvas)
				const stroke = saved.at(-1)!.elements.at(-1) as DrawingElement & { size: number }
				expect(stroke.type).toBe('stroke')
				expect(stroke.size * zoom).toBeCloseTo(onScreen, 1)
				// (And it's where it was drawn: 80 px across on screen.)
				expect(stroke.w * zoom).toBeCloseTo(80, 1)
			}
			done()
		}
	})
})
