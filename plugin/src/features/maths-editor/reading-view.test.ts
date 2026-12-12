import { describe, expect, test } from 'bun:test'
import { useTestDom, window } from './test-dom'

/*
	Rendered Markdown's maths, drawn by Oxidian: the `.math` elements Obsidian's renderer leaves for its
	MathJax post-processor, with their TeX as their text (app.js of Obsidian 1.15.1).
*/

useTestDom()
const { drawRenderedMaths, readingViewOrder } = await import('./reading-view')
const { runtime } = await import('./test-editor')
const { undrawnClass } = await import('./mathlive-runtime')

/** A rendered section as Obsidian's renderer leaves it, before its post-processors run. */
function rendered(html: string): HTMLElement {
	const section = window.document.createElement('div') as unknown as HTMLElement
	section.innerHTML = html
	return section
}

describe('rendered Markdown’s maths', () => {
	test('each formula is drawn by MathLive’s static renderer and marked done, so Obsidian’s MathJax passes it by', () => {
		const section = rendered('<p>Area <span class="math math-inline">\\pi r^2</span></p><div class="math math-block">\\sum_{i=1}^{n} i &lt; 1</div>')
		drawRenderedMaths(section, runtime)
		const [inline, block] = section.querySelectorAll<HTMLElement>('.math')
		expect(inline.classList.contains('is-loaded')).toBe(true)
		expect(inline.innerHTML).toBe(runtime.renderStatic(window.document as unknown as Document, '\\pi r^2', false).outerHTML)
		// The TeX is the element's text: escaped in the markup, as Obsidian writes it.
		expect(block.innerHTML).toBe(runtime.renderStatic(window.document as unknown as Document, '\\sum_{i=1}^{n} i < 1', true).outerHTML)
		// In display style (its limits above and below), not as in a sentence.
		expect(block.innerHTML).not.toBe(runtime.renderStatic(window.document as unknown as Document, '\\sum_{i=1}^{n} i < 1', false).outerHTML)
		expect(block.classList.contains('is-loaded')).toBe(true)
	})

	test('a formula MathLive fails to draw is left to Obsidian’s MathJax, not shown as its LaTeX', () => {
		const section = rendered('<span class="math math-inline">x^2</span>')
		const failing = {
			...runtime,
			renderStatic: (doc: Document, latex: string) => Object.assign(doc.createElement('span'), { className: undrawnClass, textContent: latex })
		}
		drawRenderedMaths(section, failing)
		const math = section.querySelector<HTMLElement>('.math')!
		expect(math.classList.contains('is-loaded')).toBe(false)
		expect(math.querySelector(`.${undrawnClass}`)).toBeNull()
	})

	test('a formula MathLive can’t carry keeps Obsidian’s drawing', () => {
		const section = rendered('<span class="math math-inline">x % note</span>')
		drawRenderedMaths(section, runtime)
		const math = section.querySelector<HTMLElement>('.math')!
		expect(math.classList.contains('is-loaded')).toBe(false)
		expect(math.textContent).toBe('x % note')
	})

	test('a formula Obsidian has drawn already is left alone', () => {
		const section = rendered('<span class="math math-inline is-loaded"><mjx-container>drawn</mjx-container></span>')
		drawRenderedMaths(section, runtime)
		expect(section.querySelector('.math mjx-container')?.textContent).toBe('drawn')
	})

	test('it runs before Obsidian’s own maths post-processor (at the default order, 0)', () => {
		expect(readingViewOrder).toBeLessThan(0)
	})
})
