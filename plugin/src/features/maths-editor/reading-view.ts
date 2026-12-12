/*
	──────────────────────────────
	   Maths drawn by Oxidian in rendered Markdown
	──────────────────────────────
	Reading view, embedded notes, hover previews, and the widgets Live Preview draws from Markdown (a
	callout, a table's cells) all render through Obsidian's Markdown renderer and its post-processors.
	This one draws their formulas with MathLive's static renderer, so they look like Live Preview's.
	Nothing here edits: Reading view is read-only, and the maths is edited in Live Preview.

	→ KEY: Obsidian draws maths in a post-processor of its own: it takes each `.math` element not yet
	  `is-loaded`, reads the TeX from the element's text, and replaces it with MathJax's drawing once
	  MathJax has loaded (app.js of Obsidian 1.15.1, the post-processor on `.math:not(.is-loaded)`). This
	  one is registered to run before it (`readingViewOrder`), draws the element and marks it `is-loaded`,
	  so Obsidian's passes it by. Run after it, Obsidian's would still draw over ours: it collects the
	  elements at once and draws them later.
	→ NOTE: formulas MathLive can't carry (`runtime.carries`: comments, definitions, colours…) keep
	  MathJax's drawing, as they keep Obsidian's in Live Preview; so does one MathLive fails to draw.
*/

import { undrawnClass, type MathRuntime } from './mathlive-runtime'

/** Where this post-processor runs among Obsidian's: before its maths (at the default, 0). */
export const readingViewOrder = -100

/**
 * @description Draws the formulas of a piece of rendered Markdown with MathLive (see the file note), as
 * a Markdown post-processor. Side effects: each drawn `.math` element's content, and its `is-loaded` class.
 * @param el - the rendered section
 * @param runtime - MathLive, loaded
 */
export function drawRenderedMaths(el: HTMLElement, runtime: MathRuntime) {
	for (const math of el.querySelectorAll<HTMLElement>('.math:not(.is-loaded)')) {
		const latex = math.textContent ?? ''
		if (!runtime.carries(latex)) continue
		const drawn = runtime.renderStatic(math.ownerDocument, latex, math.classList.contains('math-block'))
		// One MathLive can't draw is left to Obsidian's MathJax, which may manage it, rather than shown as LaTeX.
		if (drawn.classList.contains(undrawnClass)) continue
		math.replaceChildren(drawn)
		math.classList.add('is-loaded')
	}
}
