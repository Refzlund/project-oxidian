import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { AutoScroll } from '../../auto-scroll/controller'
import { registerScrollSurface } from '../../auto-scroll/surfaces'
import { pdfScrollSurface, pdfWheelScroll, type WheelScrollHost } from './reader-input'

/*
	The PDF view's wheel and middle button (`reader-input.ts`): the surface driven through the real auto-scroll
	controller on happy-dom, over an editor laid out as the view's (the text layer behind the canvas, the
	toolbar, a text box with a link), and the wheel's hook. Then that the view connects both (`pdf-view.ts`,
	`Drawing.svelte`): nothing can open a view here, so that part reads the source, as `pdf-view-header.test.ts`
	does. It sees the connecting lines are there, which is what a merge or a tidy-up loses unnoticed (Arthur's
	"Mouse3 drag with text behind doesn't work" came back that way in review), not that they work.
*/

/** An editor as the PDF view lays it out, with the auto-scroll controller listening on its window. */
function setup({ enabled = true } = {}) {
	const window = new Window()
	const doc = window.document as unknown as Document
	doc.body.innerHTML = `
		<div class="oxidian-pdf-editor" id="editor"><div class="oxidian-drawing-editor">
			<div class="oxidian-drawing-background"><div class="oxidian-pdf-text"><span id="words">Words on a page</span></div></div>
			<svg class="oxidian-drawing-canvas" id="canvas"></svg>
			<div class="oxidian-drawing-toolbar" role="toolbar" id="toolbar"><button id="tool">Pen</button></div>
			<div class="oxidian-drawing-textbox"><a class="internal-link" id="link">Note</a> <label id="label">Tick</label></div>
			<div contenteditable="true" id="typing">Typing</div>
		</div></div>`
	const win = window as unknown as globalThis.Window
	// (happy-dom's frames are immediates, which under Bun starve the timers the tests wait on.)
	Object.assign(win, {
		requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16),
		cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
	})
	const autoScroll = new AutoScroll(() => enabled)
	const detach = autoScroll.attach(win)
	const scrolled = { x: 0, y: 0 }
	const nav = {
		scrollAxes: () => ({ x: false, y: true }),
		scrollBy: (dx: number, dy: number) => {
			scrolled.x += dx
			scrolled.y += dy
		}
	}
	let opened = true
	const off = registerScrollSurface(doc.getElementById('editor')!, pdfScrollSurface(nav, () => opened))
	/** What reached the page under the controller (the editor's own listeners, the text layer's selection). */
	const reached: string[] = []
	for (const type of ['pointerdown', 'mousedown']) doc.addEventListener(type, (e) => reached.push(`${type}:${(e.target as Element).id}`))
	const el = (id: string) => doc.getElementById(id)!
	return { window, doc, autoScroll, scrolled, reached, el, close: (yes: boolean) => (opened = !yes), done: () => (off(), detach(), window.close()) }
}

type Ctx = ReturnType<typeof setup>

/** A mouse event as Chromium sends it, on `target`. */
function mouse(ctx: Ctx, type: string, target: Element, init: MouseEventInit = {}) {
	const W = ctx.window as unknown as typeof globalThis
	const Ctor = type.startsWith('pointer') ? W.PointerEvent : W.MouseEvent
	const event = new Ctor(type, { bubbles: true, cancelable: true, pointerType: 'mouse', clientX: 100, clientY: 100, ...init } as PointerEventInit)
	target.dispatchEvent(event)
	return event
}

/** A middle press, a drag of `dy` down, and the release. */
function middleDrag(ctx: Ctx, target: Element, dy: number, init: MouseEventInit = {}) {
	mouse(ctx, 'pointerdown', target, { button: 1, buttons: 4, ...init })
	mouse(ctx, 'mousedown', target, { button: 1, buttons: 4, ...init })
	for (const type of ['pointermove', 'mousemove']) mouse(ctx, type, ctx.doc.body, { clientY: 100 + dy, buttons: 4 })
	for (const type of ['pointerup', 'mouseup']) mouse(ctx, type, ctx.doc.body, { button: 1, clientY: 100 + dy })
}

let current: Ctx | null = null
afterEach(() => {
	current?.done()
	current = null
})
const make = (options?: Parameters<typeof setup>[0]) => (current = setup(options))

describe('the middle button over the pages', () => {
	test('a drag pans them, over the text behind the canvas as over the canvas, and neither hears the press', () => {
		const ctx = make()
		middleDrag(ctx, ctx.el('words'), 60)
		// (The pages follow the pointer: dragged down, they show what's above.)
		expect(ctx.scrolled.y).toBe(-60)
		middleDrag(ctx, ctx.el('canvas'), -40)
		expect(ctx.scrolled.y).toBe(-20)
		expect(ctx.reached).toEqual([])
	})

	test('a click turns auto-scroll on', () => {
		const ctx = make()
		mouse(ctx, 'pointerdown', ctx.el('words'), { button: 1, buttons: 4 })
		mouse(ctx, 'mousedown', ctx.el('words'), { button: 1, buttons: 4 })
		mouse(ctx, 'mouseup', ctx.el('words'), { button: 1 })
		expect(ctx.autoScroll.phase).toBe('sticky')
	})

	test('the editor’s chrome, what a middle click acts on, and text being typed are left alone', () => {
		const ctx = make()
		for (const id of ['toolbar', 'tool', 'link', 'label', 'typing']) {
			ctx.reached.length = 0
			middleDrag(ctx, ctx.el(id), 60)
			expect([id, ctx.reached]).toEqual([id, [`pointerdown:${id}`, `mousedown:${id}`]])
		}
		expect(ctx.scrolled.y).toBe(0)
	})

	test('Alt (the canvas zooms), and no PDF shown yet, leave the press to the editor', () => {
		const ctx = make()
		middleDrag(ctx, ctx.el('canvas'), 60, { altKey: true })
		ctx.close(true)
		middleDrag(ctx, ctx.el('words'), 60)
		expect(ctx.scrolled.y).toBe(0)
		expect(ctx.reached).toEqual(['pointerdown:canvas', 'mousedown:canvas', 'pointerdown:words', 'mousedown:words'])
	})
})

describe('the wheel', () => {
	/** A hook over a recorded glide and view, notches 120 apart as Chromium on Windows reports them. */
	function wheel(options: Partial<WheelScrollHost> = {}) {
		const glided: number[] = []
		const scrolled: number[] = []
		const hook = pdfWheelScroll({
			step: () => 80,
			view: () => ({ width: 800, height: 600 }),
			readsNotches: true,
			reducedMotion: () => false,
			glide: { add: (_, dy) => glided.push(dy) },
			scrollBy: (_, dy) => scrolled.push(dy),
			...options
		})
		const event = (deltaY: number, wheelDeltaY: number) => ({ deltaMode: 0, deltaX: 0, deltaY, wheelDeltaX: 0, wheelDeltaY }) as unknown as WheelEvent
		return { hook, glided, scrolled, event }
	}

	test('a notch glides the step set; a touchpad’s movement moves at once; the editor leaves the wheel to it', () => {
		const { hook, glided, scrolled, event } = wheel()
		expect(hook(event(100, -120))).toBe(true)
		expect(hook(event(12.5, -15))).toBe(true)
		expect(glided).toEqual([80])
		expect(scrolled).toEqual([12.5])
	})

	test('with less motion asked for, or where notches can’t be told apart, it moves at once', () => {
		const still = wheel({ reducedMotion: () => true })
		still.hook(still.event(100, -120))
		expect([still.glided, still.scrolled]).toEqual([[], [80]])
		const mac = wheel({ readsNotches: false })
		mac.hook(mac.event(40, -120))
		expect([mac.glided, mac.scrolled]).toEqual([[], [40]])
	})
})

describe('the view connects them (read from the source)', () => {
	const read = (file: string) => Bun.file(join(import.meta.dir, file)).text()

	test('the editor’s host hands the wheel to `pdfWheelScroll`, whose glide steps by `glideBy`', async () => {
		const view = await read('pdf-view.ts')
		const editor = view.slice(view.indexOf('export class PdfEditor '), view.indexOf('export class PdfView '))
		const host = editor.slice(editor.indexOf('const host: DrawingHost = {'))
		expect(host.slice(0, host.indexOf('\n\t\t}\n'))).toContain('scrollWheel: (e) => this.#wheel(e)')
		expect(editor).toMatch(/this\.#wheel = pdfWheelScroll\(\{/)
		expect(editor).toMatch(/new WheelGlide\([^;]*this\.#nav\.glideBy\(dx, dy\)/)
	})

	test('the editor registers its element as auto-scroll’s surface while it is loaded', async () => {
		const view = await read('pdf-view.ts')
		const onload = view.slice(view.indexOf('\tonload(): void {'))
		expect(onload.slice(0, onload.indexOf('\n\t}\n'))).toContain('this.register(registerScrollSurface(this.#editor, pdfScrollSurface(this.#nav, () => !!this.#opened.current)))')
	})

	test('the drawing editor asks the host before it pans by the wheel', async () => {
		const drawing = await read('../../drawings/Drawing.svelte')
		const onWheel = drawing.slice(drawing.indexOf('\tfunction onWheel(e: WheelEvent) {'))
		expect(onWheel.slice(0, onWheel.indexOf('\n\t}\n'))).toContain('} else if (!host.scrollWheel?.(e)) camera = { ...camera, x: camera.x - dx, y: camera.y - dy }')
	})
})
