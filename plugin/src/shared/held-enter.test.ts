import { afterAll, afterEach, beforeAll, describe, expect, mock, onTestFinished, test } from 'bun:test'
import type { App } from 'obsidian'
import { settle, useTestDom, window } from '../features/maths-editor/test-dom'
import { DialogStandIn, dialogs, FuzzyStandIn, pressEnter, SettingStandIn, SuggestStandIn } from '../testing/dialog-stand-in'
import { obsidianStandIns } from '../testing/obsidian-stand-ins'
import { lend, loadAnew } from '../testing/shared-process'

/*
	The Enter that opens a dialog (on a button, a menu, the command palette) may still be held down when the dialog has the focus: it
	answers nothing, and the next press does. The dialogs that no other test file of theirs opens.
*/

useTestDom()
Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent })

/** The notices, each with the buttons in it. */
const notices: HTMLElement[] = []
class NoticeStandIn {
	readonly containerEl = document.createElement('div')
	constructor(message: string | HTMLElement) {
		this.containerEl.append(message)
		notices.push(this.containerEl)
	}
	hide() {}
}
class FileStandIn {
	constructor(
		readonly path: string,
		readonly name = path,
		readonly extension = path.slice(path.lastIndexOf('.') + 1)
	) {}
}
mock.module('obsidian', () => ({ ...obsidianStandIns, Modal: DialogStandIn, SuggestModal: SuggestStandIn, FuzzySuggestModal: FuzzyStandIn, Setting: SettingStandIn, Notice: NoticeStandIn, TFile: FileStandIn }))
// (Svelte's `mount` in bun is the server's, which throws: a component is a function here that fills the target. The files after this one get their own back.)
const svelte = { ...(await import('svelte')) }
afterAll(() => void mock.module('svelte', () => svelte))
mock.module('svelte', () => ({ mount: (component: (target: HTMLElement, props: unknown) => void, { target, props }: { target: HTMLElement; props: unknown }) => component(target, props), unmount: () => {}, flushSync: () => {}, untrack: <T>(fn: () => T) => fn() }))

let embed: typeof import('../features/drawings/embed-host')
let icons: typeof import('../features/drawings/icon-picker')
let format: typeof import('../features/sheets/format-code-modal')
let component: typeof import('../features/sheets/component-modal')
let pair: typeof import('../features/pdf/store/pair')
let claim: typeof import('../features/comments/claim-local')
beforeAll(async () => {
	embed = await import('../features/drawings/embed-host')
	icons = await import('../features/drawings/icon-picker')
	format = await import('../features/sheets/format-code-modal')
	component = await import('../features/sheets/component-modal')
	pair = await import('../features/pdf/store/pair')
	claim = await import('../features/comments/claim-local')
})
afterEach(() => {
	;[...dialogs].forEach((dialog) => dialog.close())
	notices.length = 0
})

const app = { loadLocalStorage: () => ['😀'], saveLocalStorage: () => {} } as unknown as App

/** Holds Enter on what has the focus now. */
const hold = () => [1, 2, 3].forEach(() => pressEnter(true))

test.each([
	['a name, for a drawing', () => embed.askName(app, 'Name the brush', 'Wide pen'), 'Wide pen'],
	['a web address, to change it', () => embed.askWebAddress(app, 'https://example.com/a'), 'https://example.com/a'],
	['an icon, with one used before', () => icons.pickIcon(app), '😀'],
	['a number format', () => format.askFormatCode(app, '0.00', 3), '0.00'],
	[
		'a component that puts the focus on its button',
		() =>
			component.askWith(
				app,
				'Insert chart',
				((target: HTMLElement, { finish }: { finish: (index: number) => void }) => {
					const button = target.appendChild(document.createElement('button'))
					button.addEventListener('click', () => finish(0))
					window.setTimeout(() => button.focus())
				}) as never,
				{}
			),
		0
	]
])('%s', async (_, ask, answer) => {
	let given: unknown = 'none yet'
	void (ask() as Promise<unknown>).then((value) => (given = value))
	await settle(20)
	const field = dialogs[0].contentEl.querySelector('input')
	if (field && !dialogs[0].contentEl.contains(document.activeElement)) field.focus()
	hold()
	await settle()
	expect([dialogs.length, given]).toEqual([1, 'none yet'])
	pressEnter()
	await settle()
	expect([dialogs.length, given]).toEqual([0, answer])
})

test.each([
	['a name', () => embed.askName(app, 'Name the brush', 'ペン')],
	['a web address', () => embed.askWebAddress(app, 'https://example.com/ペン')]
])('%s: the Enter that takes a word of an input method sends nothing', async (_, ask) => {
	void ask()
	dialogs[0].contentEl.querySelector('input')!.focus()
	pressEnter(false, { isComposing: true })
	expect(dialogs).toHaveLength(1)
	pressEnter()
	expect(dialogs).toHaveLength(0)
})

describe('a picker, whose first row an Enter takes', () => {
	const notes = ['First.md', 'Second.md'].map((path) => new FileStandIn(path))
	const [picture, paper] = [new FileStandIn('Map.png'), new FileStandIn('Paper.pdf')]
	const vault = { getMarkdownFiles: () => notes, getFiles: () => [...notes, picture, paper], cachedRead: async () => '# Plan\n', getAbstractFileByPath: () => null }
	const metadataCache = { getFileCache: () => null, fileToLinktext: ({ path }: FileStandIn) => path.replace(/\.md$/, '') }
	const pickers = { ...app, vault, metadataCache } as unknown as App

	test('the Enter that opened it takes no note, and the one that takes a note none of its parts', async () => {
		let link: string | null = 'none yet'
		void embed.pickEmbedTarget(pickers, 'Drawing.md').then((picked) => (link = picked))
		const prompts = () => dialogs.map((dialog) => (dialog as unknown as { placeholder: string }).placeholder)
		hold()
		expect(prompts()).toEqual([expect.stringContaining('Pick a note')])
		pressEnter()
		await settle(20)
		hold()
		await settle(20)
		expect([prompts(), link]).toEqual([[expect.stringContaining('What of')], 'none yet'])
		pressEnter()
		await settle(20)
		expect([dialogs.length, link]).toEqual([0, 'First'])
	})

	test.each([
		['a picture for a drawing', async () => (await import('../features/drawings/media')).pickImage(pickers), picture.path],
		['a PDF for a tool', async () => (await import('../features/pdf/tools/pick')).pickPdf(pickers), paper],
		[
			'a picture for a property',
			async () => {
				const { ImagePickerModal } = await loadAnew<typeof import('../features/image-properties/image-files')>('features/image-properties/image-files.ts')
				return new Promise((resolve) => new ImagePickerModal(pickers, resolve).open())
			},
			picture
		],
		[
			'a function',
			async () => {
				const { InsertFunctionModal } = await loadAnew<typeof import('../features/variables/insert-function')>('features/variables/insert-function.ts')
				return new Promise((resolve) => new InsertFunctionModal(pickers, resolve).open())
			},
			expect.objectContaining({ name: expect.any(String) })
		]
	])('%s', async (_, open, answer) => {
		let given: unknown = 'none yet'
		void open().then((value) => (given = value))
		for (let i = 0; i < 100 && !dialogs.length; i++) await settle()
		hold()
		await settle(20)
		expect([dialogs.length, given]).toEqual([1, 'none yet'])
		pressEnter()
		await settle(20)
		expect([dialogs.length, given]).toEqual([0, answer])
	})
})

test('a number format chosen from the examples: the Enter on the example applies nothing yet', async () => {
	const chosen = format.askFormatCode(app, '', 3)
	const example = dialogs[0].contentEl.querySelector<HTMLElement>('.oxidian-format-code-example')!
	example.focus()
	pressEnter()
	expect(document.activeElement?.tagName).toBe('INPUT')
	hold()
	expect(dialogs).toHaveLength(1)
	pressEnter()
	expect(await chosen).toBe(example.textContent)
})

describe('before something goes, or is signed', () => {
	/** Holds Enter on a dialog's button, wherever the focus came from, then presses it anew. */
	const holdThenPress = (label: string) => {
		const button = [...dialogs[0].contentEl.querySelectorAll('button')].find((b) => b.textContent === label)!
		button.focus()
		hold()
		expect(dialogs).toHaveLength(1)
		return () => (button.focus(), pressEnter())
	}

	test("a deleted PDF's notes stay until a press of their own", async () => {
		const trashed: string[] = []
		const deleted: ((file: unknown) => void)[] = []
		const note = new FileStandIn('Paper.pdf.annotations.md')
		const on = (name: string, run: (file: unknown) => void) => void (name === 'delete' && deleted.push(run))
		const files = new Map([[note.path, note]])
		const vault = { on, getFileByPath: (path: string) => files.get(path) ?? null, getAbstractFileByPath: (path: string) => files.get(path) ?? null, getFiles: () => [note], getMarkdownFiles: () => [note] }
		onTestFinished(lend(document.body, { toggleClass: () => {}, removeClass: () => {} }))
		onTestFinished(lend(document.head, { createEl: (tag: string) => document.createElement(tag) }))
		const plugin = {
			app: { vault, workspace: { on: () => {}, onLayoutReady: () => {} }, metadataCache: { on: () => {} }, fileManager: { trashFile: async ({ path }: FileStandIn) => trashed.push(path) } },
			settings: { data: { pdf: { hideCompanions: false }, integrations: { notebookNavigator: false } }, onChange: () => () => {} },
			register: () => {},
			registerEvent: () => {}
		}
		pair.registerCompanionNotes(plugin as never, 'pdf', () => true)
		for (const run of deleted) run(new FileStandIn('Paper.pdf'))
		const press = holdThenPress('Delete the note')
		expect(trashed).toEqual([])
		press()
		expect(trashed).toEqual([note.path])
	})
	test('comments from before sync are signed only by a press of its own', async () => {
		let answered = 0
		const takeDowns: (() => void)[] = []
		const createFragment = (fill: (el: unknown) => void) => {
			const el = document.createElement('div')
			const createEl = (tag: string, { text }: { text: string }, then: (made: HTMLElement) => void) => then(Object.assign(el.appendChild(document.createElement(tag)), { textContent: text }))
			fill(Object.assign(el, { appendText: (text: string) => el.append(text), createEl }))
			return el
		}
		onTestFinished(lend(globalThis, { createFragment }))
		const line = JSON.stringify({ at: '2026-12-12T10:00:00.000Z', id: 'tttttt01', type: 'thread', by: 'local', name: 'Ada' })
		claim.claimOffers({ app: { loadLocalStorage: () => null, saveLocalStorage: () => answered++ }, register: (takeDown: () => void) => void takeDowns.push(takeDown) } as never, {
			identity: () => ({ personId: 'p-ada', name: 'Ada' }),
			paths: () => ['A.md'],
			read: async () => `Text\n\n<!-- oxidian-comments\n${line}\n-->\n`
		})()
		await settle()
		// (As Oxidian stops, it goes with the code its button needs.)
		expect(takeDowns).toHaveLength(1)
		notices[0].querySelector('button')!.click()
		// (Not signing is an answer of its own, and remembered too.)
		const press = holdThenPress("Don't claim")
		await settle()
		expect(answered).toBe(0)
		press()
		await settle()
		expect(answered).toBe(1)
	})
})
