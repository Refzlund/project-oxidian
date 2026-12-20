import { describe, expect, test } from 'bun:test'
import { pressPan, type PanPress } from './finger-pan'

/*
	Which presses pan the editor's view (`finger-pan.ts`): pointer type × tool × what's under the press. A drawing
	never asks fingers to pan (`fingerPans` false), and must keep the rule it had; a PDF's pages do.
*/

/** A press: a finger with Select on nothing selected, in a host that asks fingers to pan; `change` alters it. */
const press = (change: Partial<PanPress> = {}): PanPress => ({ pointerType: 'touch', button: 0, tool: 'select', role: 'tool', hostTool: false, fingerPans: true, onOwn: () => false, ...change })

describe('presses that pan, where the host asks a finger to (a PDF)', () => {
	test('a finger with Select on the pages, text, marks or links: a tap until it moves, then a pan', () => {
		expect(pressPan(press())).toBe('tap-or-pan')
	})

	test('a finger on what Select answers itself (selected, its handles, a task’s box) is the editor’s', () => {
		expect(pressPan(press({ onOwn: () => true }))).toBeNull()
	})

	test('what’s under the finger is asked only when it would otherwise pan', () => {
		let asked = 0
		const onOwn = () => (asked++, false)
		pressPan(press({ pointerType: 'mouse', onOwn }))
		pressPan(press({ pointerType: 'pen', onOwn }))
		pressPan(press({ tool: 'pen', onOwn }))
		expect(asked).toBe(0)
		pressPan(press({ onOwn }))
		expect(asked).toBe(1)
	})

	test('a mouse or a pen with Select selects as on a desktop: never panned', () => {
		expect(pressPan(press({ pointerType: 'mouse' }))).toBeNull()
		expect(pressPan(press({ pointerType: 'pen' }))).toBeNull()
	})

	test('a finger with a drawing tool or a host’s tool uses the tool (a phone with no pen draws with a finger)', () => {
		for (const tool of ['pen', 'highlighter', 'rectangle', 'text', 'eraser']) expect(pressPan(press({ tool }))).toBeNull()
		expect(pressPan(press({ tool: 'pdf-zoom-area', hostTool: true }))).toBeNull()
	})

	test('once palm rejection has seen a pen, a finger pans whatever the tool, from the start', () => {
		expect(pressPan(press({ tool: 'pen', role: 'pan' }))).toBe('pan')
		expect(pressPan(press({ role: 'pan' }))).toBe('pan')
	})

	test('the hand tool and the middle button pan from the start', () => {
		expect(pressPan(press({ tool: 'hand' }))).toBe('pan')
		expect(pressPan(press({ pointerType: 'mouse', button: 1 }))).toBe('pan')
	})
})

describe('a drawing (no `fingerPans`): as before', () => {
	test('a finger with Select draws a selection box (the tool’s)', () => {
		expect(pressPan(press({ fingerPans: false }))).toBeNull()
	})

	test('the hand tool, the middle button and palm rejection still pan', () => {
		expect(pressPan(press({ fingerPans: false, tool: 'hand' }))).toBe('pan')
		expect(pressPan(press({ fingerPans: false, pointerType: 'mouse', button: 1 }))).toBe('pan')
		expect(pressPan(press({ fingerPans: false, tool: 'pen', role: 'pan' }))).toBe('pan')
	})
})
