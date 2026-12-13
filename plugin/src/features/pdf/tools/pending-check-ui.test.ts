import { afterEach, describe, expect, mock, test } from 'bun:test'
import '../../../testing/obsidian-dom'
import { FakeFile, fakeApp } from './fake-app'

/** Every notice shown: what it says, how long it stays, the element it was given, and whether it was hidden. */
const notices: { text: string; duration?: number; message: string | DocumentFragment; hidden: boolean }[] = []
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
	Modal: class {},
	normalizePath: (path: string) => path,
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) })
}))

const { followPageChanges, keptOnDemandCap } = await import('./links')
const { startPendingCheck } = await import('./pending-check-ui')
const { loadPending, pendingPaths } = await import('./pending-checks')
const { setOnDemandFiles } = await import('../store/on-demand')

/** A placeholder note's frontmatter. */
const head = '---\ntags: reading\n---\n'

/**
 * A vault with `count` placeholder notes `Held/N01.md`… whose server text links page 3 of the PDF, and a
 * stand-in sync that downloads them (`sync.online` false: none; `onAsk` runs before each answer).
 */
function heldVault(count: number) {
	const name = (i: number) => `Held/N${String(i).padStart(2, '0')}.md`
	const local: Record<string, string> = {}
	for (let i = 1; i <= count; i++) local[name(i)] = head
	const v = fakeApp({ 'Papers/Paper.pdf': new Uint8Array([1]), ...local })
	const placeholders = new Set(Object.keys(local))
	const sync = { online: true, asked: [] as string[], onAsk: (_path: string) => {} }
	setOnDemandFiles(() => ({
		placeholderOf: (path: string) => (placeholders.has(path) ? { size: 1 } : null),
		async downloadNow(path: string) {
			sync.asked.push(path)
			sync.onAsk(path)
			if (!placeholders.has(path)) return true
			if (!sync.online) return false
			await v.app.vault.modify(v.file(path), `${head}See [[Paper.pdf#page=3]].\n`)
			placeholders.delete(path)
			return true
		},
		markUsed: async () => {},
		connected: true,
		events: { on: () => () => {} }
	}))
	return { v, sync, name }
}

/** Waits until `check` holds (a button's click starts work it doesn't wait for). */
async function until(check: () => boolean) {
	for (let i = 0; i < 400 && !check(); i++) await Bun.sleep(5)
	expect(check()).toBe(true)
}

/** The notice whose text contains `text`. */
const noticeWith = (text: string) => notices.find((notice) => notice.text.includes(text))

/** A button in a notice, by its text. */
function button(notice: (typeof notices)[number] | undefined, text: string): HTMLButtonElement {
	const found = [...(notice?.message as DocumentFragment).querySelectorAll('button')].find((b) => b.textContent === text)
	if (!found) throw new Error(`No button “${text}” in: ${notice?.text}`)
	return found as HTMLButtonElement
}

afterEach(() => {
	setOnDemandFiles(() => null)
	notices.length = 0
})

describe('the page change’s notice when notes kept on demand were left', () => {
	test('it stays until clicked, and Download and check them runs the check', async () => {
		const { v, sync, name } = heldVault(1)
		sync.online = false
		await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap: [2, null, 1] })
		const notice = noticeWith('1 note kept on demand on this device wasn’t checked')
		expect(notice?.duration).toBe(0)
		expect(notice?.text).toContain(name(1))
		sync.online = true
		button(notice, 'Download and check it').click()
		expect(notice?.hidden).toBe(true)
		await until(() => v.textOf(name(1)) === `${head}See [[Paper.pdf#page=1]].\n`)
		expect(pendingPaths(loadPending(v.app as never))).toEqual([])
	})

	test('with nothing left, it goes after 15 seconds and offers no check', async () => {
		const v = fakeApp({ 'Papers/Paper.pdf': new Uint8Array([1]), 'Notes/R.md': '[[Paper.pdf#page=3]]' })
		await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap: [2, null, 1] })
		expect(notices.map((notice) => notice.duration)).toEqual([15_000])
		expect(notices[0].text).not.toContain('Download and check')
	})
})

describe('Download and check them', () => {
	test('offline, it refuses with a notice that stays, and the notes stay owed', async () => {
		const { v, sync, name } = heldVault(2)
		sync.online = false
		await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap: [2, null, 1] }, false)
		const result = await startPendingCheck(v.app as never)
		expect(result?.unchecked).toEqual([name(1), name(2)])
		const refusal = noticeWith('Couldn’t download 2 notes kept on demand')
		expect(refusal?.duration).toBe(0)
		expect(pendingPaths(loadPending(v.app as never))).toEqual([name(1), name(2)])
		expect(v.textOf(name(1))).toBe(head)
	})

	test('more than the cap: it asks first, and nothing is downloaded when the answer is no', async () => {
		const { v, sync } = heldVault(keptOnDemandCap + 5)
		sync.online = false
		await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap: [2, null, 1] }, false)
		sync.online = true
		sync.asked.length = 0
		const asked: number[] = []
		expect(await startPendingCheck(v.app as never, { confirm: async (_app, count) => (asked.push(count), false) })).toBeNull()
		expect(asked).toEqual([keptOnDemandCap + 5])
		expect(sync.asked).toEqual([])
		expect(pendingPaths(loadPending(v.app as never))).toHaveLength(keptOnDemandCap + 5)
	})

	test('it shows its progress, and Stop leaves the notes not yet downloaded owed and untouched', async () => {
		const { v, sync, name } = heldVault(keptOnDemandCap + 5)
		sync.online = false
		await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap: [2, null, 1] }, false)
		sync.online = true
		sync.asked.length = 0
		const seen: string[] = []
		sync.onAsk = () => {
			const progress = noticeWith('Downloading notes kept on demand') ?? noticeWith('Stopping after this note')
			seen.push(((progress?.message as DocumentFragment).querySelector('div div')?.textContent ?? '').trim())
			// The person stops it while the third note downloads.
			if (sync.asked.length === 3) button(progress, 'Stop').click()
		}
		const result = await startPendingCheck(v.app as never, { confirm: async () => true })
		expect(seen.slice(0, 3)).toEqual([`Downloading notes kept on demand: 0 of ${keptOnDemandCap + 5}…`, `Downloading notes kept on demand: 1 of ${keptOnDemandCap + 5}…`, `Downloading notes kept on demand: 2 of ${keptOnDemandCap + 5}…`])
		expect(sync.asked).toHaveLength(3)
		for (let i = 1; i <= 3; i++) expect(v.textOf(name(i))).toBe(`${head}See [[Paper.pdf#page=1]].\n`)
		expect(v.textOf(name(4))).toBe(head)
		expect(result?.unchecked).toHaveLength(keptOnDemandCap + 2)
		expect(pendingPaths(loadPending(v.app as never))).toHaveLength(keptOnDemandCap + 2)
		expect(noticeWith('Downloading notes kept on demand')?.hidden ?? noticeWith('Stopping after this note')?.hidden).toBe(true)
	})

	test('with nothing owed, it says so', async () => {
		const v = fakeApp({})
		expect(await startPendingCheck(v.app as never)).toBeNull()
		expect(notices.map((notice) => notice.text)).toEqual(['No notes kept on demand are waiting to follow a page change.'])
	})
})
