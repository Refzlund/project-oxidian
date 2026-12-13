import { afterEach, describe, expect, mock, test } from 'bun:test'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import '../../../testing/obsidian-dom'
import { corpusFile } from '../testing/corpus'
import { readEncryption } from '../write/load'
import { readWithPdfjs, testDocumentParams } from '../write/pdfjs-in-tests'
import { FakeFile, fakeApp } from './fake-app'

/** Every notice shown: its text, how long it stays, what it was given, and whether it was hidden. */
const notices: { text: string; duration?: number; message: string | DocumentFragment; hidden: boolean }[] = []
/** Every dialog opened, by its text; `answer` is the button a stand-in person presses in the next one (`Escape`: none, closing it). */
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
			queueMicrotask(() => {
				const button = [...this.contentEl.querySelectorAll('button')].find((candidate) => candidate.textContent === answer)
				if (button) button.click()
				else if (answer === 'Escape') this.close()
			})
		}
		close() {
			this.onClose()
		}
	},
	normalizePath: (path: string) => path,
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) }),
	// Obsidian's PDF.js stands in as pdfjs-dist, opened with the test fonts (`pdfjs-in-tests.ts`), for crop's text runs.
	loadPdfJs: async () => ({ ...pdfjs, getDocument: (params: object) => pdfjs.getDocument({ ...params, ...testDocumentParams }) })
}))

const { cropAction, organiseAction, rotateAction, splitAction, mergeAction } = await import('./actions')
const { keptOnDemandCap } = await import('./links')
const { ToolCancelled } = await import('./cancelled')
const { setOnDemandFiles } = await import('../store/on-demand')

/** A placeholder note's frontmatter. */
const head = '---\ntags: reading\n---\n'

/** Waits `ms` milliseconds. */
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A vault with A.pdf (three pages), `extra` files, and `count` notes `Held/N01.md`… that sync keeps on demand,
 * each linking page 3 on the server; and a stand-in sync that, as the engine does, answers in ONE queue, one ask
 * after another (`online`; `delay` ms per download; `onAsk` runs as each is asked for; `records` false: it has
 * no record of any path; `orphans`: placeholders it has on record at paths with no file).
 */
async function vaultWithHeld(count: number, extra: Record<string, string> = {}) {
	const { bytes } = await corpusFile('text')
	const name = (i: number) => `Held/N${String(i).padStart(2, '0')}.md`
	const local: Record<string, string> = {}
	for (let i = 1; i <= count; i++) local[name(i)] = head
	const v = fakeApp({ 'A.pdf': bytes, ...local, ...extra })
	const held = new Set(Object.keys(local))
	const sync = { online: true, asked: [] as string[], onAsk: () => {}, delay: 0, records: true, orphans: [] as string[], held }
	let queue: Promise<unknown> = Promise.resolve()
	setOnDemandFiles(() => ({
		placeholderOf: (path: string) => (held.has(path) && sync.records ? { size: 1000 } : null),
		fileIdOf: (path: string) => (sync.records ? `id:${path}` : null),
		placeholders: () => [...(sync.records ? held : []), ...sync.orphans],
		downloadNow(path: string) {
			const turn = queue.then(async () => {
				sync.asked.push(path)
				sync.onAsk()
				if (!held.has(path)) return true
				if (!sync.online) return false
				if (sync.delay) await sleep(sync.delay)
				await v.app.vault.modify(v.file(path), `${head}See [[A.pdf#page=3]].\n`)
				held.delete(path)
				return true
			})
			queue = turn.catch(() => {})
			return turn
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

	for (const count of [3, keptOnDemandCap + 4]) {
		test(`Cancel during the download (${count} notes): the tool stops before writing anything, and nothing changes`, async () => {
			const held = await vaultWithHeld(count)
			answer = 'Download and update'
			held.sync.onAsk = () => {
				if (held.sync.asked.length !== 2) return
				const progress = notices.find((notice) => notice.text.startsWith('Downloading notes kept on demand'))
				const cancel = [...(progress?.message as DocumentFragment).querySelectorAll('button')].find((button) => button.textContent === 'Cancel')
				cancel?.click()
			}
			const writes = () => held.v.record.writes.filter((write) => !write.startsWith('modify Held/'))
			const before = writes()
			const error = await dropFirst(held).then(
				() => null,
				(thrown: unknown) => thrown
			)
			expect(error).toBeInstanceOf(ToolCancelled)
			// The note being downloaded when Cancel was pressed finishes; none after it is asked for.
			expect(held.sync.asked).toHaveLength(2)
			expect(held.v.bytesOf('A.pdf')).toEqual(held.bytes)
			expect(writes()).toEqual(before)
			// What sync downloaded is the note as it is on the server: no link in it was changed.
			for (let i = 1; i <= 2; i++) expect(held.v.textOf(held.name(i))).toBe(`${head}See [[A.pdf#page=3]].\n`)
			expect(notices.find((notice) => notice.text.startsWith('Downloading notes kept on demand'))?.hidden).toBe(true)
		})
	}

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

/** Moves page 3 of A.pdf to the front, in place: page 3 becomes page 1. */
const lastFirst = (held: Awaited<ReturnType<typeof vaultWithHeld>>) => organiseAction(held.v.app as never, held.input as never, [{ kind: 'move', pages: [3], before: 1 }], 3, 'apply')

/** Splits A.pdf into pages 1–2 and 3, trashing it, from the bytes its dialog read (`held.input`). */
const splitTrashing = (held: Awaited<ReturnType<typeof vaultWithHeld>>) => splitAction(held.v.app as never, held.input as never, { kind: 'every', size: 2 }, true)

/** How often A.pdf was rewritten in place. */
const pdfWrites = (held: Awaited<ReturnType<typeof vaultWithHeld>>) => held.v.record.writes.filter((write) => write === 'modify A.pdf').length

/** Makes the vault's PDF reads take 2 ms and its writes 8 ms, as a disk does, so two tools' steps can interleave there. */
function slowDisk(held: Awaited<ReturnType<typeof vaultWithHeld>>) {
	const vault = (held.v.app as unknown as { vault: { readBinary(file: unknown): Promise<ArrayBuffer>; modifyBinary(file: unknown, data: ArrayBuffer): Promise<void> } }).vault
	const read = vault.readBinary
	const write = vault.modifyBinary
	vault.readBinary = async (file) => (await sleep(2), read(file))
	vault.modifyBinary = async (file, data) => (await sleep(8), write(file, data))
}

/**
 * Runs `second` while `first` waits on its first download, or 40 ms after `first` starts when there is none to
 * wait on (the control: the overlap the wait opens, against the one a person could make without it).
 * @returns what `second` threw, or null
 */
async function overlapping(held: Awaited<ReturnType<typeof vaultWithHeld>>, count: number, first: () => Promise<void>, second: () => Promise<void>): Promise<unknown> {
	let outcome: Promise<unknown> | undefined
	// Settled here, not through expect().rejects, which hung on a promise that needs timers (the slow disk's) to settle.
	const start = () => (outcome ??= second().then(
		() => null,
		(error: unknown) => error
	))
	if (count) held.sync.onAsk = () => void start()
	const done = first()
	if (!count) await sleep(40).then(start)
	await done
	return start()
}

describe('two page tools on one PDF', () => {
	for (const count of [0, 10]) {
		test(`two organises in place (${count} notes kept on demand): the second is refused, A.pdf is written once, and its links move once`, async () => {
			const held = await vaultWithHeld(count, { 'Lecture.md': 'See [[A.pdf#page=3]].' })
			held.sync.delay = 10
			slowDisk(held)
			const refused = await overlapping(held, count, () => dropFirst(held), () => lastFirst(held))
			// Started during the first one's downloads, it is refused at once; without them, by the bytes having changed.
			expect(String(refused)).toMatch(count ? /Another tool is changing A\.pdf\. Nothing was written/ : /Another tool is changing A\.pdf|A\.pdf changed since this tool opened it/)
			expect(pdfWrites(held)).toBe(1)
			expect(held.v.textOf('Lecture.md')).toBe('See [[A.pdf#page=2]].')
		})

		test(`an organise in place and a split trashing A.pdf (${count} notes kept on demand): A.pdf keeps the organise's change, and its links follow it alone`, async () => {
			const held = await vaultWithHeld(count, { 'Lecture.md': 'See [[A.pdf#page=3]].' })
			held.sync.delay = 10
			slowDisk(held)
			const outcome = await overlapping(held, count, () => dropFirst(held), () => splitTrashing(held))
			// During the organise's downloads it is refused before it writes; with none (40 ms on, so as a rule after
			// the organise wrote), it keeps the changed original.
			if (count) expect(String(outcome)).toMatch(/Another tool is changing A\.pdf/)
			else expect(String(outcome).includes('Another tool is changing A.pdf') || !!linksNotice()?.text.includes('A.pdf changed since it was split, so it was kept')).toBe(true)
			expect(pdfWrites(held)).toBe(1)
			expect(held.v.paths()).toContain('A.pdf')
			expect(held.v.record.trashedFiles.map((trashed) => trashed.path)).not.toContain('A.pdf')
			expect(held.v.textOf('Lecture.md')).toBe('See [[A.pdf#page=2]].')
		})
	}

	test('one after the other: a split from bytes read before an organise keeps A.pdf, leaves its links, and says why', async () => {
		const held = await vaultWithHeld(0, { 'Lecture.md': 'See [[A.pdf#page=3]].' })
		await dropFirst(held)
		await splitTrashing(held)
		expect(held.v.paths()).toContain('A.pdf')
		expect(held.v.paths()).toContain('A (part 1).pdf')
		expect(held.v.textOf('Lecture.md')).toBe('See [[A.pdf#page=2]].')
		expect(linksNotice()?.text).toContain('A.pdf changed since it was split, so it was kept, and links still point at it.')
	})

	test('a merge trashing an original changed since it was read keeps it and leaves its links', async () => {
		const held = await vaultWithHeld(0, { 'Lecture.md': 'See [[A.pdf#page=3]].' })
		await dropFirst(held)
		await mergeAction(held.v.app as never, [{ input: held.input, pages: [1, 2, 3] }] as never, 'Copy', true)
		expect(held.v.paths()).toContain('A.pdf')
		expect(held.v.paths()).toContain('Copy.pdf')
		expect(held.v.textOf('Lecture.md')).toBe('See [[A.pdf#page=2]].')
		expect(linksNotice()?.text).toContain('A.pdf changed since it was merged, so it was kept, and links still point at it.')
	})
})

describe('which page tools ask, and how', () => {
	test('exactly the cap: downloaded without a question', async () => {
		const held = await vaultWithHeld(keptOnDemandCap)
		await dropFirst(held)
		expect(dialogs).toEqual([])
		expect(held.sync.asked).toHaveLength(keptOnDemandCap)
		expect(held.v.textOf(held.name(keptOnDemandCap))).toBe(`${head}See [[A.pdf#page=2]].\n`)
	})

	test('closing the question without a button cancels: nothing is written', async () => {
		const held = await vaultWithHeld(keptOnDemandCap + 1)
		answer = 'Escape'
		const error = await dropFirst(held).then(
			() => null,
			(thrown: unknown) => thrown
		)
		expect(dialogs).toHaveLength(1)
		expect(error).toBeInstanceOf(ToolCancelled)
		expect(held.v.bytesOf('A.pdf')).toEqual(held.bytes)
		expect(held.sync.asked).toEqual([])
	})

	test('a crop that hides text moves selection= links, so it asks; a rotation, or a crop hiding none, doesn’t', async () => {
		const held = await vaultWithHeld(3)
		const [x0, y0, x1, y1] = (await (await readWithPdfjs(held.bytes)).getPage(1)).view
		await rotateAction(held.v.app as never, held.input as never, [1], 90, 'apply')
		expect(held.sync.asked).toEqual([])
		const turned = { ...held.input, bytes: held.v.bytesOf('A.pdf')! }
		await cropAction(held.v.app as never, turned as never, [1], [x0, y0, x1 - 1, y1 - 1], 'apply')
		expect(held.sync.asked).toEqual([])
		const cropped = { ...held.input, bytes: held.v.bytesOf('A.pdf')! }
		await cropAction(held.v.app as never, cropped as never, [1], [x0, y0, x1, y1 - (y1 - y0) * 0.12], 'apply')
		expect(held.sync.asked).toHaveLength(3)
	})

	test('a split past the cap asks before anything is written, and Skip them keeps the original', async () => {
		const held = await vaultWithHeld(keptOnDemandCap + 1)
		answer = 'Skip them'
		await splitTrashing(held)
		expect(dialogs).toHaveLength(1)
		expect(dialogs[0]).toContain('Their links to A.pdf can only be updated after downloading them')
		expect(held.v.paths()).toContain('A.pdf')
	})

	test('a merge of two originals past the cap asks once for both, downloads each note once, and trashes both', async () => {
		const held = await vaultWithHeld(keptOnDemandCap + 1)
		await held.v.app.vault.createBinary('B.pdf', held.bytes.slice().buffer as ArrayBuffer)
		const b = { ...held.input, file: held.v.file('B.pdf') }
		answer = 'Download and update'
		await mergeAction(held.v.app as never, [{ input: held.input, pages: [1, 2, 3] }, { input: b, pages: [1, 2, 3] }] as never, 'Both', true)
		expect(dialogs).toHaveLength(1)
		expect(dialogs[0]).toContain('Their links to A.pdf, B.pdf can only be updated')
		expect(held.sync.asked).toHaveLength(keptOnDemandCap + 1)
		expect(held.v.textOf(held.name(1))).toBe(`${head}See [[Both.pdf#page=3]].\n`)
		expect(held.v.paths()).not.toContain('A.pdf')
		expect(held.v.paths()).not.toContain('B.pdf')
		expect(linksNotice()?.text).toContain('The originals are in the trash')
	})

	test('notes sync has no record of, with no placeholder moved, aren’t asked about: a merge trashes its original', async () => {
		const held = await vaultWithHeld(keptOnDemandCap + 5)
		held.sync.records = false
		await mergeAction(held.v.app as never, [{ input: held.input, pages: [1, 2, 3] }] as never, 'Copy', true)
		expect(dialogs).toEqual([])
		expect(held.v.paths()).not.toContain('A.pdf')
		expect(linksNotice()?.text).not.toContain('kept on demand')
	})
})
