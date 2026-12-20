import { describe, expect, test } from 'bun:test'
import { Glob } from 'bun'
import { Window } from 'happy-dom'
import { Platform } from 'obsidian'
import type OxidianPlugin from '../main'
import { registerOwnTouches, touchOwner } from './own-touches'

/** A stand-in element: its classes, its computed `touch-action`, its parent. */
interface FakeEl {
	parentElement: FakeEl | null
	cls: string
	action: string
	getAttribute(name: string): string | null
}

/** @description A chain of elements, outermost first; returns them in that order. */
function chain(...links: [cls: string, action: string][]): FakeEl[] {
	const out: FakeEl[] = []
	for (const [cls, action] of links) {
		const parent = out.at(-1) ?? null
		out.push({
			parentElement: parent,
			cls,
			action,
			getAttribute: (n) => (n === 'class' ? cls : null)
		})
	}
	return out
}

const actionOf = (el: FakeEl) => el.action

describe('which surface keeps a touch from becoming the sidebar swipe', () => {
	test('a stroke on a drawing: the touch lands on a path, the svg around it owns it', () => {
		const [, svg, path] = chain(['workspace-leaf-content', 'auto'], ['oxidian-drawing-canvas', 'none'], ['', 'auto'])
		expect(touchOwner(path, actionOf)).toBe(svg)
	})

	test('a text node starts the walk at its element', () => {
		const [stage, label] = chain(['oxi-ink-stage svelte-1x', 'none'], ['oxi-ink-label', 'auto'])
		expect(touchOwner({ parentElement: label }, actionOf)).toBe(stage)
	})

	test('the nearest owner wins', () => {
		const [, inner] = chain(['oxidian-drawing-canvas', 'none'], ['oxidian-drawing-scrollbar', 'none'])
		expect(touchOwner(inner, actionOf)).toBe(inner)
	})

	test('a surface that lets fingers scroll still swipes (Obsidian handles scrolling itself)', () => {
		const [, grid] = chain(['workspace', 'auto'], ['oxidian-sheet-grid', 'pan-x pan-y'])
		expect(touchOwner(grid, actionOf)).toBeNull()
	})

	test("another plugin's or Obsidian's element is left alone, even with touch-action none", () => {
		const [, other] = chain(['workspace', 'auto'], ['excalidraw-canvas', 'none'])
		expect(touchOwner(other, actionOf)).toBeNull()
		// "oxi" must start a class: "boxi-…" is not Oxidian's.
		const [lookalike] = chain(['boxi-thing', 'none'])
		expect(touchOwner(lookalike, actionOf)).toBeNull()
	})

	test('nothing touched, nothing owned', () => {
		expect(touchOwner<FakeEl>(null, actionOf)).toBeNull()
	})
})

/*
	The guard finds a surface by its class (`oxi-` / `oxidian-`). A `touch-action: none` rule whose selector
	names no such class would slip past it, and that surface would drag the sidebar again.
*/
describe('every touch-action: none in Oxidian sits on a class the guard recognises', () => {
	test('stylesheets and components', async () => {
		const root = `${import.meta.dir}/../..`
		const files = ['styles.css', ...new Glob('src/**/*.svelte').scanSync(root)]
		const misses: string[] = []
		let seen = 0
		for (const file of files) {
			const whole = await Bun.file(`${root}/${file}`).text()
			// A component's CSS is its <style> block. An inline `style="touch-action: none"` needs no guard:
			// Obsidian reads inline styles itself (SpacePlot's interactive plot does that).
			const text = file.endsWith('.svelte') ? (whole.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '') : whole
			// Each rule: its selector, then its body (no nesting in these files).
			const css = text.replace(/\/\*[\s\S]*?\*\//g, '')
			for (const rule of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
				if (!/touch-action:\s*none/.test(rule[2])) continue
				seen++
				// The element the rule styles is the last compound of each selector: it must carry the class.
				for (const part of rule[1].split(',')) {
					const styled =
						part
							.trim()
							.split(/[\s>+~]+/)
							.at(-1) ?? ''
					if (!/\.oxi(dian)?-/.test(styled)) misses.push(`${file}: ${part.trim()}`)
				}
			}
		}
		expect(misses).toEqual([])
		// The census read real rules (13 in styles.css and 2 in components when written).
		expect(seen).toBeGreaterThanOrEqual(15)
	})
})

/*
	The listener against Obsidian's own rule. `skipsSwipe` is Obsidian 1.15.1's check, from `function Eb` in its
	app.js, word for word: walking up from the touch, it stops (no swipe) at
	`r.instanceOf(HTMLElement)&&r.dataset.ignoreSwipe||(r.instanceOf(HTMLElement)||r.instanceOf(SVGElement))&&r.style.touchAction==="none"`.
	Its listener sits on the workspace and hears the touch bubbling, after Oxidian's capture listener.
*/
describe('a touch on an Oxidian surface, as Obsidian sees it', () => {
	/** @description A happy-dom page with the listener registered, the stylesheet, and Obsidian's verdict per touch. */
	function page() {
		const win = new Window()
		const doc = win.document
		doc.head.innerHTML = '<style>.oxidian-drawing-canvas, .oxi-ink-stage { touch-action: none }</style>'
		doc.body.innerHTML = `
			<div class="workspace">
				<div class="leaf"><svg class="oxidian-drawing-canvas"><path id="stroke"></path></svg></div>
				<div class="oxi-ink-stage"><span id="ink">x</span></div>
				<div class="markdown"><p id="text">note</p></div>
			</div>`
		const HTMLEl = win.HTMLElement as unknown as typeof HTMLElement
		const SVGEl = win.SVGElement as unknown as typeof SVGElement
		const skipsSwipe = (from: Node | null) => {
			for (let r = from; r; r = r.parentNode) {
				if ((r instanceof HTMLEl && r.dataset.ignoreSwipe) || ((r instanceof HTMLEl || r instanceof SVGEl) && r.style.touchAction === 'none')) return true
			}
			return false
		}
		let skipped = null as boolean | null
		doc.querySelector('.workspace')!.addEventListener('touchstart', (e) => {
			skipped = skipsSwipe(e.target as unknown as Node)
		})
		const plugin = {
			registerDomEvent: (t: EventTarget, type: string, fn: EventListener, o: AddEventListenerOptions) => t.addEventListener(type, fn, o)
		}
		registerOwnTouches(plugin as unknown as OxidianPlugin, win as unknown as globalThis.Window)
		const touch = (id: string) => {
			skipped = null
			doc.getElementById(id)!.dispatchEvent(new win.Event('touchstart', { bubbles: true }))
			return skipped as boolean | null
		}
		return { win, doc, touch }
	}

	const mobile = Platform as { isMobile?: boolean }
	test('a stroke on a drawing (an svg) or on the ink pad is not a swipe; on a note it is', () => {
		mobile.isMobile = true
		try {
			const { touch } = page()
			expect(touch('stroke')).toBe(true)
			expect(touch('ink')).toBe(true)
			expect(touch('text')).toBe(false)
		} finally {
			delete mobile.isMobile
		}
	})

	test('the inline value lasts only for the touch', async () => {
		mobile.isMobile = true
		try {
			const { doc, touch, win } = page()
			const svg = doc.querySelector('svg') as unknown as SVGElement
			touch('stroke')
			await new Promise((done) => win.setTimeout(done, 0))
			expect(svg.style.touchAction).toBe('')
		} finally {
			delete mobile.isMobile
		}
	})

	test('on a computer nothing is registered', () => {
		const { touch } = page()
		expect(touch('stroke')).toBe(false)
	})
})
