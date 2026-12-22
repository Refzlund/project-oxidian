import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { editorPage } from '../../testing/editor-page'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'
import { DRAFT_FIELD, type Draft } from '../../shared/live-view'
import type { ParsedDrawing } from './format'
import { quantized } from './live-drafts'
import { mapDefaults } from './mindmap'
import type { DrawingElement } from './model'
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
	  the editor mounts and not changed after: nothing here needs the editor to follow it.
	→ GOTCHA: happy-dom lays nothing out: the canvas is at the page's origin and 0 × 0, which `toWorld` reads as
	  client pixels = world units at zoom 1.
*/

useTestDom()

let component: CompiledComponent<Record<string, unknown>>
beforeAll(async () => {
	editorPage()
	component = await compileComponent(import.meta.dir, 'Drawing')
}, 120_000)
afterAll(() => component?.remove())

/** The editor mounted live in edit mode, every draft it sent (in order), what it saved, and its canvas. */
function mounted() {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const awareness = new Awareness(new Y.Doc())
	/** The draft field as each update left it (null: none). */
	const sent: (Draft | null)[] = []
	awareness.on('update', () => sent.push((awareness.getLocalState()?.[DRAFT_FIELD] as Draft | null | undefined) ?? null))
	const saved: ParsedDrawing[] = []
	const session = {
		host: { renderText: () => () => {}, openLink: () => {} },
		onChange: (drawing: ParsedDrawing) => saved.push(drawing),
		drawing: { version: 1, elements: [] },
		file: 'Drawing.md',
		path: 'Drawing.md',
		values: null,
		valuesVersion: 0,
		chartContext: null,
		pendingFrame: null,
		syncNotice: null,
		live: { changed: () => {}, awareness, readOnly: false },
		options: { grid: true, gridSize: 20, palmRejection: true, shapeSnap: true, menusOnHover: true, showActiveStyle: true, textStyles: true, mapDefaults, comments: true, brushes: [] },
		camera: { x: 0, y: 0, zoom: 1 },
		activeTool: 'select',
		commentTarget: null,
		hostSteps: 0
	} as unknown as DrawingSession
	const unmount = component.mount(target, { session, mode: 'edit' })
	const canvas = target.querySelector<SVGSVGElement>('svg.oxidian-drawing-canvas')!
	canvas.setPointerCapture = () => {}
	return {
		target,
		session,
		sent,
		saved,
		canvas,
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

/** The drafts sent while something was in hand (`held`), of the gesture `g`. */
const heldOf = (sent: readonly (Draft | null)[], g: string) => sent.filter((d) => d?.state === 'held' && (d.body as { g?: string } | null)?.g === g)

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
