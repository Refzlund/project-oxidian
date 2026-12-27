import { afterEach, beforeAll, expect, mock, test } from 'bun:test'
import { DialogStandIn, dialogs, pressEnter, SettingStandIn } from '../../testing/dialog-stand-in'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

useTestDom()
Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent })
mock.module('obsidian', () => ({ ...obsidianStandIns, Modal: DialogStandIn, Setting: SettingStandIn }))

let registerExamplesNote: typeof import('./examples-note').registerExamplesNote
beforeAll(async () => void ({ registerExamplesNote } = await import('./examples-note')))
afterEach(() => [...dialogs].forEach((dialog) => dialog.close()))

test('the Enter that chose the command writes no note while it is held, and a new one does', async () => {
	const written: string[] = []
	let choose = (_checking: boolean): boolean => false
	registerExamplesNote({
		addCommand: ({ checkCallback }: { checkCallback: typeof choose }) => (choose = checkCallback),
		settings: { data: { math: { enabled: true, examplesNote: '' } }, changed: () => {} },
		app: {
			vault: { getFileByPath: () => null, create: async (path: string) => (written.push(path), { path }) },
			workspace: { getLeaf: () => ({ openFile: async () => {} }) }
		}
	} as never)
	choose(false)
	await settle(20)
	const field = dialogs[0].contentEl.querySelector('input')!
	field.focus()
	for (let i = 0; i < 5; i++) pressEnter(true)
	await settle()
	expect([dialogs.length, field.value, written]).toEqual([1, 'Maths examples.md', []])
	pressEnter()
	await settle()
	expect([dialogs.length, written]).toEqual([0, ['Maths examples.md']])
})
