import { expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import { PenWatch } from './pen-watch'

/* Pens on the view, for palm rejection (`pen-watch.ts`): the editor's rule, for the view's own finger gestures. */

const view = doc.defaultView as unknown as typeof globalThis

/** A watch on an editor element; `palm` is the setting. */
function setup(palm: { on: boolean }) {
	const el = doc.body.createDiv()
	const owner = { registerDomEvent: (target: EventTarget, type: string, fn: EventListener, options?: AddEventListenerOptions) => target.addEventListener(type, fn, options) } as unknown as Component
	const pens = new PenWatch(() => palm.on)
	pens.listen(owner, el)
	const fire = (type: string, pointerType: string, target: EventTarget = el) => target.dispatchEvent(new view.PointerEvent(type, { pointerId: 4, pointerType, bubbles: true }))
	return { el, pens, fire }
}

test('a pen down is a resting hand’s cue until it lifts (anywhere); once used, fingers only move the view', () => {
	const palm = { on: true }
	const { el, pens, fire } = setup(palm)
	fire('pointerdown', 'touch')
	expect([pens.penDown, pens.fingersOnlyMove]).toEqual([false, false])
	fire('pointerdown', 'pen')
	expect([pens.penDown, pens.fingersOnlyMove]).toEqual([true, true])
	fire('pointerup', 'pen', view)
	expect([pens.penDown, pens.fingersOnlyMove]).toEqual([false, true])
	// (Palm rejection off: fingers are fingers.)
	palm.on = false
	expect([pens.penDown, pens.fingersOnlyMove]).toEqual([false, false])
	el.remove()
})
