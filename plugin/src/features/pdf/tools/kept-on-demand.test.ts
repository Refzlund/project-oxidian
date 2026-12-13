import { afterEach, describe, expect, mock, test } from 'bun:test'
import '../../../testing/obsidian-dom'
import { corpusFile } from '../testing/corpus'
import { readEncryption } from '../write/load'
import { FakeFile, fakeApp } from './fake-app'

/** Every notice shown: its text, how long it stays, what it was given, and whether it was hidden. */
const notices: { text: string; duration?: number; message: string | DocumentFragment; hidden: boolean }[] = []
/** Every dialog opened, by its text; `answer` is the button a stand-in person presses in the next one. */
const dialogs: string[] = []
let answer = 'Cancel'
mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		entry: (typeof notices)[number]
		constructor(message: string | DocumentFragment, duration?: number) {
			this.entry = { text: typeof message === 'string' ? message : (message.textContent ?? ''), duration, message, hidden: false }
			notices.push(this.entry)
		}
		hide() {
			this.entry.hidden = true
		}
	},
	Modal: class {
		contentEl = createEl('div')
		onClose = () => {}
		setTitle() {}
		open() {
			dialogs.push(this.contentEl.textContent ?? '')
			queueMicrotask(() => [...this.contentEl.querySelectorAll('button')].find((button) => button.textContent === answer)?.click())
		}
		close() {
			this.onClose()
		}
	},
	normalizePath: (path: string) => path,
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) })
}))

const { organiseAction, splitAction, mergeAction } = await import('./actions')
const { keptOnDemandCap } = await import('./links')
const { ToolCancelled } = await import('./cancelled')
const { setOnDemandFiles } = await import('../store/on-demand')

/** A placeholder note's frontmatter. */
const head = '---\ntags: reading\n---\n'

/**
 * A vault with A.pdf (three pages) and `count` notes `Held/N01.md`… that sync keeps on demand, each linking page 3
 * on the server, and a stand-in sync (`online`; `onAsk` runs as each is asked for).
 */
async function vaultWithHeld(count: number) {
	const { bytes } = await corpusFile('text')
	const name = (i: number) => `Held/N${String(i).padStart(2, '0')}.md`
	const local: Record<string, string> = {}
	for (let i = 1; i <= count; i++) local[name(i)] = head
	const v = fakeApp({ 'A.pdf': bytes, ...local })
	const held = new Set(Object.keys(local))
	const sync = { online: true, asked: [] as string[], onAsk: () => {} }
	setOnDemandFiles(() => ({
		placeholderOf: (path: string) => (held.has(path) ? { size: 1000 } : null),
		fileIdOf: (path: string) => `id:${path}`,
		async downloadNow(path: string) {
			sync.asked.push(path)
			sync.onAsk()
			if (!held.has(path)) return true
			if (!sync.online) return false
			await v.app.vault.modify(v.file(path), `${head}See [[A.pdf#page=3]].\n`)
			held.delete(path)
			return true
		},
		markUsed: async () => {},
		connected: true,
		events: { on: () => () => {} }
	}))
	const input = { file: v.file('A.pdf'), bytes, pages: 3, encryption: await readEncryption(bytes) }
	return { v, sync, name, bytes, input }
}

/** Deletes page 1 of A.pdf in place: page 3 becomes page 2. */
const dropFirst = (v: Awaited<ReturnType<typeof vaultWithHeld>>) => organiseAction(v.v.app as never, v.input as never, [{ kind: 'delete', pages: [1] }], 3, 'apply')

/** The last notice about links (the page change's own). */
const linksNotice = () => [...notices].reverse().find((notice) => /links|Split|Saved/.test(notice.text) && !notice.text.startsWith('Downloading'))

afterEach(() => {
	setOnDemandFiles(() => null)
	notices.length = 0
	dialogs.length = 0
	answer = 'Cancel'
})

describe('a page change with notes kept on demand', () => {
	test('at most the cap: downloaded without a question, with progress, and each followed', async () => {
		const held = await vaultWithHeld(3)
		await dropFirst(held)
		expect(dialogs).toEqual([])
		expect(held.sync.asked).toHaveLength(3)
		for (let i = 1; i <= 3; i++) expect(held.v.textOf(held.name(i))).toBe(`${head}See [[A.pdf#page=2]].\n`)
		const progress = notices.find((notice) => notice.text.startsWith('Downloading notes kept on demand'))
		expect(progress?.hidden).toBe(true)
		expect(linksNotice()?.text).not.toContain('kept on demand')
	})

	test('past the cap it asks first, with the count and the size; Download and update downloads and follows them all', async () => {
		const held = await vaultWithHeld(keptOnDemandCap + 1)
		answer = 'Download and update'
		await dropFirst(held)
		expect(dialogs).toHaveLength(1)
		expect(dialogs[0]).toContain(`${keptOnDemandCap + 1} notes on this device are kept on demand. Their links to A.pdf can only be updated after downloading them (about 25 KB).`)
		for (let i = 1; i <= keptOnDemandCap + 1; i++) expect(held.v.textOf(held.name(i))).toBe(`${head}See [[A.pdf#page=2]].\n`)
	})

	test('Skip them: the PDF changes, the notes are left as they are, and the notice names them and what it means', async () => {
		const held = await vaultWithHeld(keptOnDemandCap + 1)
		answer = 'Skip them'
		await dropFirst(held)
		expect(held.sync.asked).toEqual([])
		expect(held.v.record.writes).toContain('modify A.pdf')
		expect(held.v.textOf(held.name(1))).toBe(head)
		const notice = linksNotice()
		expect(notice?.duration).toBe(0)
		expect(notice?.text).toContain(`${keptOnDemandCap + 1} notes kept on demand on this device weren’t downloaded, so their links to A.pdf weren’t updated and may now point at the wrong pages:`)
		expect(notice?.text).toContain(held.name(1))
		expect([...(notice?.message as DocumentFragment).querySelectorAll('button')].map((button) => button.textContent)).not.toContain('Download and check them')
	})

	test('Cancel: nothing is written, nothing downloaded, and the tool says so without failing', async () => {
		const held = await vaultWithHeld(keptOnDemandCap + 1)
		answer = 'Cancel'
		const writes = [...held.v.record.writes]
		await expect(dropFirst(held)).rejects.toBeInstanceOf(ToolCancelled)
		expect(held.v.record.writes).toEqual(writes)
		expect(held.v.bytesOf('A.pdf')).toEqual(held.bytes)
		expect(held.sync.asked).toEqual([])
	})

	test('Stop part way: those downloaded follow, the rest are left as they are and named', async () => {
		const held = await vaultWithHeld(keptOnDemandCap + 4)
		answer = 'Download and update'
		held.sync.onAsk = () => {
			if (held.sync.asked.length !== 3) return
			const progress = notices.find((notice) => notice.text.startsWith('Downloading notes kept on demand'))
			const stop = [...(progress?.message as DocumentFragment).querySelectorAll('button')].find((button) => button.textContent === 'Stop')
			stop?.click()
		}
		await dropFirst(held)
		expect(held.sync.asked).toHaveLength(3)
		for (let i = 1; i <= 3; i++) expect(held.v.textOf(held.name(i))).toBe(`${head}See [[A.pdf#page=2]].\n`)
		expect(held.v.textOf(held.name(4))).toBe(head)
		expect(linksNotice()?.text).toContain(`${keptOnDemandCap + 1} notes kept on demand on this device weren’t downloaded`)
	})

	test('offline: the PDF changes, and the notes that couldn’t be downloaded are named', async () => {
		const held = await vaultWithHeld(2)
		held.sync.online = false
		await dropFirst(held)
		expect(held.v.record.writes).toContain('modify A.pdf')
		expect(held.v.textOf(held.name(1))).toBe(head)
		expect(linksNotice()?.text).toContain('2 notes kept on demand on this device weren’t downloaded')
	})
})

describe('merge and split with “Trash the original”', () => {
	test('a split keeps the original when a note kept on demand was left, and says why in the same notice', async () => {
		const held = await vaultWithHeld(1)
		held.sync.online = false
		await splitAction(held.v.app as never, held.input as never, { kind: 'every', size: 2 }, true)
		expect(held.v.paths()).toContain('A.pdf')
		expect(held.v.record.trashedFiles).toEqual([])
		const notice = linksNotice()
		expect(notice?.text).toContain('A.pdf was kept, not trashed: links to it in notes kept on demand weren’t updated')
		expect(notice?.text).toContain(held.name(1))
	})

	test('a merge keeps the original when notes kept on demand were skipped, and trashes it when every one was followed', async () => {
		const skipped = await vaultWithHeld(keptOnDemandCap + 1)
		answer = 'Skip them'
		await mergeAction(skipped.v.app as never, [{ input: skipped.input, pages: [1, 2, 3] }] as never, 'Copy', true)
		expect(skipped.v.paths()).toContain('A.pdf')
		expect(linksNotice()?.text).toContain('A.pdf was kept, not trashed')

		setOnDemandFiles(() => null)
		notices.length = 0
		const followed = await vaultWithHeld(2)
		await mergeAction(followed.v.app as never, [{ input: followed.input, pages: [1, 2, 3] }] as never, 'Copy', true)
		expect(followed.v.paths()).not.toContain('A.pdf')
		expect(followed.v.textOf(followed.name(1))).toBe(`${head}See [[Copy.pdf#page=3]].\n`)
		expect(linksNotice()?.text).toContain('The original is in the trash')
	})
})
