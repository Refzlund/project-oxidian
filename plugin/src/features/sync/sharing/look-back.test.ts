import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { SyncError, type LeftMark, type SharingEntry, type SharingTree } from '@oxidian/protocol'
import { Window } from 'happy-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { LookBack, lookBackBody, lookBackText, makePrivate, type LookBackText } from './look-back'
import { buildTree } from './tree'

const page = new Window()
const had = { document: globalThis.document, window: globalThis.window }
beforeAll(() => void Object.assign(globalThis, { document: page.document, window: page }))
afterAll(() => void Object.assign(globalThis, had))

/** Obsidian's notice, as far as it's asked of here: a box that a click on it closes, by `hide` as a swipe on a phone does. */
class NoticeStandIn {
	static shown: NoticeStandIn[] = []
	containerEl = document.createElement('div')
	isOpen = true
	constructor(
		readonly message: string | DocumentFragment,
		readonly duration?: number
	) {
		this.containerEl.append(message)
		this.containerEl.addEventListener('click', () => this.hide())
		NoticeStandIn.shown.push(this)
		// (An extra window that goes away takes its notices with it.)
		window.addEventListener('pagehide', () => this.hide())
	}
	hide() {
		this.isOpen = false
	}
}
mock.module('obsidian', () => ({ ...obsidianStandIns, Notice: NoticeStandIn }))
await import('../../../testing/no-sharing-view')
const { SharingFeature } = await import('./register')

const DIARY: LeftMark = { folder: 'Diary', now: 'Journal', files: ['Journal/1.md', 'Journal/2.md', 'Journal/3.md'] }
const OLD: LeftMark = { folder: 'Old', now: null, files: [] }

/** A device that asks, and what it showed; `restart`: Obsidian starts anew. */
function device(marks: LeftMark[] | Error, here: string[] = []) {
	const shown: LookBackText[] = []
	let asked = false
	let requests = 0
	const start = () =>
		new LookBack({
			asked: () => asked,
			setAsked: () => (asked = true),
			marks: async () => {
				requests++
				if (marks instanceof Error) throw marks
				return marks
			},
			isHere: async (folder) => here.includes(folder),
			show: (text) => void shown.push(text)
		})
	let running = start()
	return { look: () => running.look(), restart: () => void (running = start()), answer: () => (asked = true), shown, asked: () => asked, requests: () => requests }
}

describe('when it asks', () => {
	test('once in a start, with one notice for all, and again at the next one until the person closed it', async () => {
		const d = device([DIARY, OLD])
		await Promise.all([d.look(), d.look()])
		await d.look()
		expect(d.shown).toHaveLength(1)
		expect(d.shown[0].folders.map((f) => f.text)).toEqual(['“Diary”. Its files seem to be in “Journal” now, which isn’t marked Private.', '“Old”'])
		expect(d.requests()).toBe(1)
		d.restart()
		await d.look()
		expect(d.shown).toHaveLength(2)
		d.answer()
		d.restart()
		await d.look()
		expect([d.shown.length, d.requests()]).toEqual([2, 2])
	})

	test('nothing to ask: no notice, and it isn’t asked again', async () => {
		const d = device([])
		await d.look()
		d.restart()
		await d.look()
		expect(d.shown).toEqual([])
		expect(d.requests()).toBe(1)
	})

	test('an empty folder that is there isn’t named, unless its files are elsewhere', async () => {
		const d = device([{ ...OLD, folder: 'Later' }, DIARY], ['Later', 'Diary'])
		await d.look()
		expect(d.shown[0].folders.map((f) => f.offer?.folder)).toEqual(['Journal'])
	})

	test('it can’t be asked, or the server doesn’t know the question yet: not at every look, but at the next start', async () => {
		const d = device(new SyncError('not-found'))
		expect(await d.look().then(() => null, (e: SyncError) => e.code)).toBe('not-found')
		await d.look()
		expect([d.asked(), d.requests()]).toEqual([false, 1])
		d.restart()
		expect(await d.look().then(() => null, (e: SyncError) => e.code)).toBe('not-found')
		expect(d.requests()).toBe(2)
	})
})

test('its words: one, several, and more than are named, those with a new place first', () => {
	expect(lookBackText([{ ...OLD, folder: 'Diary' }])).toEqual({
		intro: 'A folder you marked Private has nothing in it any more:',
		folders: [{ text: '“Diary”', offer: null }],
		more: null,
		ask: 'If it has another name now, you can make that folder Private in the Sharing view. Otherwise there’s nothing to do.'
	})
	const many = lookBackText([...Array.from({ length: 6 }, (_, i) => ({ ...OLD, folder: `F${i}` })), DIARY])
	expect(many.intro).toStartWith('7 folders')
	expect(many.folders.map((f) => f.offer?.folder)).toEqual(['Journal', undefined, undefined, undefined, undefined])
	expect(many.more).toBe('and 2 more')
})

/** A file as the Sharing view gets it; `isOpen`: others get it; `was`: where it was at first, which is its id. */
const file = (path: string, { owner = 'anna', isOpen = true, was = path } = {}): SharingEntry =>
	({ fileId: was, path, owner, level: 'edit', mine: owner === 'anna' ? { property: false, settings: [], rules: [], access: [{ person: 'ben', level: isOpen ? 'edit' : 'hidden', pending: null, loosenAt: null, held: false }] } : undefined }) as unknown as SharingEntry
const treeOf = (entries: SharingEntry[], marks: string[] = []): SharingTree => ({ now: 0, entries, settings: marks.map((target) => ({ kind: 'folder', target, level: 'hidden' })) }) as SharingTree

describe('the press', () => {
	/** What the server has before the press and after it, null: it can't be reached; and what it answers to the mark. */
	async function press(before: SharingTree | null, after = before, fails?: Error) {
		const marked: string[] = []
		let isAfter = false
		const tree = async () => {
			const now = isAfter ? after : before
			isAfter = true
			if (!now) throw new SyncError('network')
			return buildTree(now, 'anna')
		}
		const said = await makePrivate({ folder: 'Journal', files: DIARY.files }, {
			tree,
			mark: async (folder) => {
				if (fails) throw fails
				marked.push(folder)
			}
		})
		return { ...said, marked }
	}
	const JOURNAL = DIARY.files.map((path) => file(path))
	const open = treeOf(JOURNAL)

	test('marks the folder it names', async () => {
		expect(await press(open)).toEqual({ text: '“Journal” is Private now.', isPrivate: true, marked: ['Journal'] })
		const { text, marked } = await press(treeOf([...JOURNAL.slice(1), file('Journal/his.md', { owner: 'ben' })]))
		expect(text).toBe('“Journal” is Private now. Other people’s files in it stay as their owners set them.')
		expect(marked).toEqual(['Journal'])
	})

	for (const [what, tree] of [
		['has another name by then', treeOf(DIARY.files.map((was) => file(was.replace('Journal', 'Log'), { was })))],
		['has another name by then, and there is a new one with a file of theirs', treeOf([...DIARY.files.map((was) => file(was.replace('Journal', 'Log'), { was })), file('Journal/new.md')])],
		['has only one of the three still', treeOf([JOURNAL[0], file('Journal/new.md')])],
		['has only somebody else’s files by then', treeOf([file('Journal/his.md', { owner: 'ben' })])],
		['is empty, and marked', treeOf([], ['Journal'])]
	] as const)
		test(`nothing is marked when that folder ${what}`, async () => {
			const { text, isPrivate, marked } = await press(tree)
			expect([isPrivate, marked]).toEqual([false, []])
			expect(text).toBe('Your files aren’t in “Journal” any more, so it wasn’t made Private. Please look in the Sharing view where they are now.')
		})

	test('it failed: said by how the folder stands then, in the Sharing view’s words', async () => {
		const failed = async (after: SharingTree | null) => {
			const { text, isPrivate } = await press(open, after, new SyncError('server-error'))
			return [text, isPrivate]
		}
		expect(await failed(open)).toEqual(['“Journal” is NOT Private: making it Private didn’t work (the server had a problem). Others see it as before. Please try again.', false])
		expect((await failed(null))[0]).toStartWith('Nobody can say yet whether “Journal” is Private')
		// (Only its answer was lost.)
		expect(await failed(treeOf(DIARY.files.map((path) => file(path, { isOpen: false })), ['Journal']))).toEqual(['“Journal” is Private now.', true])
	})

	test('the server can’t be reached: nothing is marked, and nothing is claimed', async () => {
		const { text, isPrivate, marked } = await press(null)
		expect([isPrivate, marked]).toEqual([false, []])
		expect(text).toStartWith('Nobody can say yet whether “Journal” is Private')
	})
})

test('the notice: a press says what came of it in the button’s place, and doesn’t reach what is around it', async () => {
	const pressed: string[] = []
	const failed: string[] = []
	let opened = 0
	let around = 0
	const body = lookBackBody(lookBackText([DIARY, OLD]), {
		makePrivate: async ({ folder }) => ({ text: `press ${pressed.push(folder)}`, isPrivate: pressed.length > 1 }),
		failed: (message) => void failed.push(message),
		openSharing: () => void opened++
	})
	const box = document.createElement('div')
	box.addEventListener('click', () => around++)
	box.append(body)
	const buttons = () => [...box.querySelectorAll('button')]
	expect(buttons().map((b) => b.textContent)).toEqual(['Make “Journal” Private', 'Open the Sharing view'])
	expect(pressed).toEqual([])

	buttons()[0].click()
	expect(buttons()[0].disabled).toBe(true)
	await Bun.sleep(0)
	expect([failed, buttons()[0].disabled]).toEqual([['press 1'], false])
	buttons()[0].click()
	await Bun.sleep(0)
	expect(pressed).toEqual(['Journal', 'Journal'])
	expect(buttons().map((b) => b.textContent)).toEqual(['Open the Sharing view'])
	expect(box.textContent).toContain('press 2')
	buttons()[0].click()
	expect([opened, around]).toEqual([1, 0])
})

describe('wired in: the look at the person’s marks asks it', () => {
	/** The feature with a server that has these marks, and what is sent and shown. */
	function feature(marks: string[]) {
		const stored = new Map<string, unknown>()
		const sent: string[] = []
		const ends: (() => void)[] = []
		const tree = treeOf(DIARY.files.map((path) => file(path)), marks)
		const api = {
			pathSettings: async () => tree.settings,
			sharingTree: async () => tree,
			people: async () => ({ people: [] }),
			lookBack: async () => (sent.push('lookBack'), [DIARY]),
			setPathSetting: async (...mark: unknown[]) => void sent.push(mark.join(' '))
		}
		const app = {
			vault: { configDir: '.obsidian', adapter: { exists: async () => false } },
			workspace: { getLeavesOfType: () => [] },
			loadLocalStorage: (key: string) => stored.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => void stored.set(key, value)
		}
		const start = () => {
			const it = new SharingFeature({ app, register: (end: () => void) => void ends.push(end) } as never, { engine: { api, connected: true }, device: { device: { personId: 'anna' } } } as never)
			Object.assign(it, { refreshSoon: () => {} })
			return it
		}
		NoticeStandIn.shown = []
		return { start, sent, unload: () => ends.splice(0).forEach((end) => end()) }
	}
	const look = async (it: InstanceType<typeof SharingFeature>) => {
		await it.refresh()
		await Bun.sleep(5)
	}

	test('one notice that stays, whose button marks; asked again at the next start while it wasn’t closed, also after a press', async () => {
		const { start, sent } = feature(['Diary'])
		const it = start()
		await look(it)
		await look(it)
		expect(sent).toEqual(['lookBack'])
		await look(start())
		expect(sent).toEqual(['lookBack', 'lookBack'])
		const [first, second] = NoticeStandIn.shown
		expect([NoticeStandIn.shown.length, first.duration]).toEqual([2, 0])
		second.containerEl.querySelector('button')!.click()
		await Bun.sleep(5)
		expect(sent.slice(2)).toEqual(['folder Journal hidden'])
		expect(second.isOpen).toBe(true)
		expect(second.containerEl.textContent).toContain('“Journal” is Private now.')
		// (It may have asked about more than that one.)
		await look(start())
		expect(NoticeStandIn.shown).toHaveLength(3)
	})

	for (const [what, close] of [
		['a click', (notice: NoticeStandIn) => notice.containerEl.click()],
		['a swipe on a phone, without a click', (notice: NoticeStandIn) => notice.hide()]
	] as const)
		test(`closed by ${what}: it isn’t asked again`, async () => {
			const { start, sent } = feature(['Diary'])
			await look(start())
			close(NoticeStandIn.shown[0])
			expect(NoticeStandIn.shown[0].isOpen).toBe(false)
			await look(start())
			expect(sent).toEqual(['lookBack'])
		})

	test('gone with its window, and not closed by the person: it’s asked again', async () => {
		const { start, sent } = feature(['Diary'])
		await look(start())
		window.dispatchEvent(new (page as unknown as { Event: typeof Event }).Event('pagehide'))
		expect(NoticeStandIn.shown[0].isOpen).toBe(false)
		await look(start())
		expect(sent).toEqual(['lookBack', 'lookBack'])
	})

	test('Oxidian is reloaded with the question standing: it goes, as its buttons do nothing any more, and it’s asked again', async () => {
		const { start, sent, unload } = feature(['Diary'])
		await look(start())
		unload()
		expect(NoticeStandIn.shown[0].isOpen).toBe(false)
		await look(start())
		expect([sent, NoticeStandIn.shown[1].isOpen]).toEqual([['lookBack', 'lookBack'], true])
	})

	test('a person with no Private folders: the server isn’t asked', async () => {
		const { start, sent } = feature([])
		await look(start())
		expect([sent, NoticeStandIn.shown.length]).toEqual([[], 0])
	})
})
