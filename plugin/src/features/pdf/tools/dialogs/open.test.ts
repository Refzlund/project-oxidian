import { describe, expect, mock, test } from 'bun:test'
import type { App, TFile } from 'obsidian'

/*
	Which dialog a tool opens, and with what: the dialogs are Svelte components (not loadable in bun), so each is
	replaced by a marker, and `askWith` records what it was asked to show.
*/

const dialogs = ['Compress', 'Crop', 'Images', 'Markdown', 'Merge', 'Numbers', 'Organise', 'Password', 'Rotate', 'Scan', 'Searchable', 'Split', 'Watermark']
for (const name of dialogs) mock.module(`./${name}Dialog.svelte`, () => ({ default: { dialog: name } }))

/** What each `askWith` call was given: the dialog's marker and its props. */
const asked: { dialog: unknown; props: Record<string, unknown> }[] = []
mock.module('../../../sheets/component-modal', () => ({
	askWith: async (_app: unknown, _title: string, component: { dialog: string }, props: Record<string, unknown>) => {
		asked.push({ dialog: component.dialog, props })
		return null
	}
}))
mock.module('../session.svelte', () => ({
	loadInput: async (_app: unknown, file: TFile) => ({ file, pages: 10 }),
	loadUnlocked: async (_app: unknown, file: TFile) => ({ file, pages: 10 }),
	PreviewHolder: class {
		close() {}
	}
}))
mock.module('../actions', () => ({ saveScan: async () => {}, searchableScan: async () => new Uint8Array() }))
mock.module('../pick', () => ({ askPassword: async () => null }))

const { openToolDialog } = await import('./open')

const start = { app: {} as App, files: [{ path: 'Paper.pdf', name: 'Paper.pdf' } as TFile], currentPage: 7, phone: false }

describe('the page in view reaches the tools that work on one page', () => {
	test.each(['page-numbers', 'crop', 'images'] as const)('%s', async (id) => {
		asked.length = 0
		await openToolDialog(id, start)
		expect(asked.at(-1)?.props.currentPage).toBe(7)
	})
})
