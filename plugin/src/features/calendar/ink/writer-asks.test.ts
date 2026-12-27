import { afterAll, afterEach, expect, mock, test } from 'bun:test'
import { DialogStandIn, dialogs, pressEnter } from '../../../testing/dialog-stand-in'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { loadAnew } from '../../../testing/shared-process'
import { settle, useTestDom, window } from '../../maths-editor/test-dom'

/*
	What the writing screen asks before unsaved writing goes: a held Enter answers neither question, wherever in it the focus is. The screen
	itself, and the state it shows, stand in: there is writing, and it isn't saved.
*/

useTestDom()
Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent })

/** What the screen's component was given, newest last. */
const screens: { onBack(): void; onMonth(delta: number): void }[] = []
const svelte = { ...(await import('svelte')) }
const session = { ...(await import('./writer-session.svelte')) }
mock.module('obsidian', () => ({ ...obsidianStandIns, Modal: DialogStandIn }))
mock.module('./InkWriter.svelte', () => ({ default: {} }))
mock.module('./writer-session.svelte', () => ({ ...session, InkSession: class { unsaved = true } }))
mock.module('svelte', () => ({ ...svelte, mount: (_: unknown, { props }: { props: (typeof screens)[number] }) => (screens.push(props), {}), unmount: async () => {} }))
afterAll(() => {
	mock.module('./writer-session.svelte', () => session)
	mock.module('svelte', () => svelte)
})
afterEach(() => {
	for (const dialog of [...dialogs].reverse()) DialogStandIn.prototype.close.call(dialog)
	screens.length = 0
})

const app = { vault: { getFileByPath: () => null, getMarkdownFiles: () => [] } }
const host = { app, settings: () => ({ inkFolder: 'Ink', folders: [], propertyNames: {} }), zone: () => 'UTC' }

test.each([
	['leaving', 'Discard your writing?', 'Discard', () => screens[0].onBack(), { open: 0, shown: 1 }],
	['going to the next month', 'Save your writing?', 'Discard', () => screens[0].onMonth(1), { open: 1, shown: 2 }]
])('%s with unsaved writing: a held Enter answers nothing, a new one does', async (_, title, label, leave, after) => {
	const { openInkWriter } = await loadAnew<typeof import('./writer')>('features/calendar/ink/writer.ts')
	openInkWriter(host as never, '2026-12-16')
	await settle()
	leave()
	const question = dialogs[1]
	expect(question.title).toBe(title)
	;[...question.contentEl.querySelectorAll('button')].find((button) => button.textContent === label)!.focus()
	for (let i = 0; i < 3; i++) pressEnter(true)
	await settle()
	expect([dialogs.length, screens.length]).toEqual([2, 1])
	pressEnter()
	await settle()
	expect({ open: dialogs.length, shown: screens.length }).toEqual(after)
})
