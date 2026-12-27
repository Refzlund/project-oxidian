import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import type { StyleRule } from '@oxidian/calendar'
// The element helpers Obsidian adds (`createDiv`, `setCssStyles`); see include.test.ts.
import '../../../testing/obsidian-dom'
import { pressEnter } from '../../../testing/dialog-stand-in'
import { compileComponent, type CompiledComponent } from '../../../testing/rune-modules'
import { lend } from '../../../testing/shared-process'
import { settle, useTestDom, window } from '../../maths-editor/test-dom'

/*
	The panels under a calendar's toolbar buttons, with the real Style panel: opening one with the keyboard puts the focus on its first button.
*/

useTestDom()
type Mount = (target: HTMLElement, props: Record<string, unknown>) => () => void

let panel: CompiledComponent<Record<string, unknown>>
let addToolbarButtons: typeof import('./toolbar-buttons').addToolbarButtons
const svelte = { ...(await import('svelte')) }
const undo: (() => void)[] = []
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { KeyboardEvent: page.KeyboardEvent, Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	undo.push(lend(globalThis, { createDiv: ({ cls }: { cls: string }) => Object.assign(document.createElement('div'), { className: cls }) }))
	panel = await compileComponent(import.meta.dir, 'StylePanel')
	// (A component is a function here that fills the target: the compiled one, on its own runtime.)
	mock.module('svelte', () => ({ ...svelte, mount: (component: Mount, { target, props }: { target: HTMLElement; props: Record<string, unknown> }) => component(target, props), unmount: async (end: () => void) => end() }))
	mock.module('./StylePanel.svelte', () => ({ default: panel.mount }))
	mock.module('./RemindersPanel.svelte', () => ({ default: () => () => {} }))
	;({ addToolbarButtons } = await import('./toolbar-buttons'))
}, 60_000)
afterAll(() => {
	mock.module('svelte', () => svelte)
	undo.forEach((run) => run())
	panel.remove()
})

test('the Enter that opens the Style panel adds no style while it is held, and a new one does', async () => {
	const root = document.body.appendChild(document.createElement('div'))
	root.innerHTML = '<div class="bases-header"><div class="bases-toolbar"></div></div><div class="bases-view"></div>'
	let saved: StyleRule[] = []
	const unload: (() => void)[] = []
	const host = { app: {}, properties: () => [], styleRules: () => [], saveStyleRules: (rules: StyleRule[]) => (saved = rules) }
	addToolbarButtons({ register: (run: () => void) => unload.push(run) } as never, root.querySelector<HTMLElement>('.bases-view')!, host as never)
	root.querySelector<HTMLElement>('[aria-haspopup="dialog"]')!.focus()
	pressEnter()
	for (let i = 0; i < 5; i++) {
		pressEnter(true)
		await settle()
	}
	const styles = () => document.querySelectorAll('.oxc-toolbar-panel .oxc-style-rule').length
	expect([document.activeElement?.textContent?.trim(), styles()]).toEqual(['Add style', 0])
	pressEnter()
	await settle()
	expect(styles()).toBe(1)
	// (Closing the panel saves.)
	unload.forEach((run) => run())
	expect(saved).toHaveLength(1)
	root.remove()
})
