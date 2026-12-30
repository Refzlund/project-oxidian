import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { SyncError } from '@oxidian/protocol'
import { Window } from 'happy-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { madePrivateText, OpenCopies, openCopiesBody, type CopiesAsked, type OpenCopy } from './open-copies'

const page = new Window()
const had = { document: globalThis.document, window: globalThis.window }
beforeAll(() => void Object.assign(globalThis, { document: page.document, window: page }))
afterAll(() => void Object.assign(globalThis, had))

/** Obsidian's notice, as far as it's asked of here: a box that a click on it closes. */
class NoticeStandIn {
	static shown: NoticeStandIn[] = []
	containerEl = document.createElement('div')
	isOpen = true
	constructor(message: string | DocumentFragment) {
		this.containerEl.append(message)
		this.containerEl.addEventListener('click', () => this.hide())
		NoticeStandIn.shown.push(this)
	}
	hide() {
		this.isOpen = false
	}
}
mock.module('obsidian', () => ({ ...obsidianStandIns, Notice: NoticeStandIn }))
await import('../../../testing/no-sharing-view')
const { SharingFeature } = await import('./register')

const COPIES: OpenCopy[] = ['In/plan.md.bak', 'Mirror/plan.md', 'Mirror/plan 2.md'].map((path, i) => ({ fileId: `${i}`, path }))

/** A device that looks, and what it showed; `restart`: Obsidian starts anew. */
function device(found: OpenCopy[] | Error, asked: CopiesAsked = []) {
	const d = { shown: [] as (readonly OpenCopy[])[], isMore: false, answered: () => running.answered(d.isMore), asked, looks: 0, isReady: true, isWhole: true, look: () => running.look(), restart: () => void (running = start()) }
	const start = () =>
		new OpenCopies({
			asked: () => d.asked,
			setAsked: (now) => (d.asked = now),
			isReady: () => d.isReady,
			isWhole: () => d.isWhole,
			find: async (left) => {
				d.looks++
				if (found instanceof Error) throw found
				const copies = found.filter(({ fileId }) => !left.includes(fileId))
				return d.isMore ? { copies: copies.slice(0, 2), isMore: (d.isMore = copies.length > 2) } : { copies, isMore: false }
			},
			show: (copies) => void d.shown.push(copies)
		})
	let running = start()
	return d
}

describe('when it asks', () => {
	test('once in a start, as soon as all is synced, and again at the next one until they are answered', async () => {
		const d = device(COPIES)
		d.isReady = false
		await d.look()
		expect(d.looks).toBe(0)
		d.isReady = true
		await Promise.all([d.look(), d.look()])
		expect([d.shown, d.looks]).toEqual([[COPIES], 1])
		// One was left before Obsidian ended.
		d.asked = ['1']
		d.restart()
		await d.look()
		expect(d.shown[1]).toEqual([COPIES[0], COPIES[2]])
		d.asked = true
		d.restart()
		await d.look()
		expect([d.shown.length, d.looks]).toEqual([2, 2])
	})

	test('more than are named: the others once these have their answer, in the same start', async () => {
		const d = device(COPIES)
		d.isMore = true
		await d.look()
		expect([d.shown, d.isMore]).toEqual([[COPIES.slice(0, 2)], true])
		d.asked = ['0', '1']
		await d.answered()
		expect([d.shown[1], d.asked] as unknown[]).toEqual([[COPIES[2]], ['0', '1']])
		await d.answered()
		expect([d.asked, d.looks] as unknown[]).toEqual([true, 2])
	})

	test('files are still to come: it asks all the same, and once more at the next start, until it has seen all of them', async () => {
		const found = COPIES.slice(0, 1)
		const d = device(found)
		d.isWhole = false
		await d.look()
		expect(d.shown).toEqual([COPIES.slice(0, 1)])
		// (All are here by the time it's answered. But they weren't when it looked.)
		d.isWhole = true
		d.asked = ['0']
		await d.answered()
		expect(d.asked).toEqual(['0'])
		d.isWhole = false
		d.restart()
		await d.look()
		expect([d.shown.length, d.looks, d.asked] as unknown[]).toEqual([1, 2, ['0']])
		found.push(COPIES[1])
		d.isWhole = true
		d.restart()
		await d.look()
		expect(d.shown[1]).toEqual([COPIES[1]])
		await d.answered()
		expect([d.asked] as unknown[]).toEqual([true])
	})

	test('nothing to ask: no notice, and it isn’t looked for again; it failed: at the next start', async () => {
		const d = device([])
		await d.look()
		expect([d.shown, d.asked]).toEqual([[], true])
		const failing = device(new SyncError('network'))
		await expect(failing.look()).rejects.toThrow()
		await failing.look()
		expect([failing.asked, failing.looks]).toEqual([[], 1])
	})
})

describe('the notice', () => {
	/** What is in it, and what its buttons do; `fails`: the files that can't be marked. */
	function notice(copies: readonly OpenCopy[], fails: string[] = [], isMore = false) {
		const did: string[] = []
		let around = 0
		const box = document.createElement('div')
		box.addEventListener('click', () => around++)
		box.append(
			openCopiesBody(copies, isMore, {
				makePrivate: async ({ path }) => {
					if (fails.includes(path)) throw new SyncError('server-error')
					did.push(`private ${path}`)
				},
				leave: ({ path }) => void did.push(`left ${path}`),
				failed: (message) => void did.push(message),
				done: (made) => void did.push(`done: ${madePrivateText(made)}`)
			})
		)
		const press = async (words: string, nth = 0) => {
			;[...box.querySelectorAll('button')].filter((b) => b.textContent === words)[nth].click()
			await Bun.sleep(0)
		}
		return { box, did, press, around: () => around, buttons: () => [...box.querySelectorAll('button')].map((b) => b.textContent) }
	}

	test('names the files, with both answers for each and for all', async () => {
		const { box, did, press, around, buttons } = notice(COPIES)
		expect(box.firstChild!.firstChild!.textContent).toBe('These files look like backups of notes that you marked Private, and others can see them:')
		expect([...box.querySelectorAll('.oxidian-open-copies-path')].map((el) => el.textContent)).toEqual(COPIES.map(({ path }) => path))
		expect(buttons()).toEqual([...COPIES.flatMap(() => ['Make Private', 'Leave it']), 'Make them Private', 'Leave them'])
		await press('Leave it', 1)
		await press('Make Private')
		expect(did).toEqual(['left Mirror/plan.md', 'private In/plan.md.bak'])
		// For all that are left.
		await press('Make them Private')
		expect(did.slice(2)).toEqual(['private Mirror/plan 2.md', 'done: 2 files are Private now.'])
		expect([...box.querySelectorAll('.oxidian-open-copies .oxidian-open-copies-answers')].map((el) => el.textContent)).toEqual(['Private now.', 'Left as it is.', 'Private now.'])
		expect(around()).toBe(0)
	})

	test('a click on a name or beside the buttons does nothing; and it says where there are more', async () => {
		const { box, did, around } = notice(COPIES, [], true)
		for (const at of ['.oxidian-open-copies-path', '.oxidian-open-copies', '.oxidian-open-copies-answers']) box.querySelector<HTMLElement>(at)!.click()
		expect([around(), did]).toEqual([0, []])
		expect(box.textContent).toContain('There are more than these 3. You’re asked about the others once you’ve answered for these.')
		expect(notice(COPIES).box.textContent).not.toContain('There are more')
	})

	test('all of them are left as they are', async () => {
		const { did, press } = notice(COPIES)
		await press('Leave them')
		expect(did).toEqual([...COPIES.map(({ path }) => `left ${path}`), 'done: null'])
	})

	test('one that couldn’t be marked says so, and can be tried again', async () => {
		const fails = ['Mirror/plan.md']
		const { did, press, buttons } = notice(COPIES, fails)
		await press('Make them Private')
		expect(did.slice(2)).toEqual(['One file is NOT Private: that didn’t work (the server had a problem). Others see it as before. Please try again.'])
		expect(buttons()).toEqual(['Make Private', 'Leave it', 'Make them Private', 'Leave them'])
		fails.length = 0
		await press('Make them Private')
		expect(did.at(-1)).toBe('done: 3 files are Private now.')
	})

	test('one file alone has one answer of each kind', async () => {
		const { box, did, press, buttons } = notice(COPIES.slice(0, 1))
		expect(box.firstChild!.firstChild!.textContent).toBe('This file looks like a backup of a note that you marked Private, and others can see it:')
		expect(buttons()).toEqual(['Make it Private', 'Leave it'])
		await press('Make it Private')
		expect(did).toEqual(['private In/plan.md.bak', 'done: “In/plan.md.bak” is Private now.'])
	})
})

describe('wired in: the look at the person’s marks asks it', () => {
	/** The feature on a device, with a server that has a marked file or none, and what is sent. */
	function feature(kind: 'file' | 'folder' | 'both', state = 'idle') {
		const stored = new Map<string, unknown>()
		const sent: string[] = []
		const on = { state, incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null } as Record<string, unknown> }
		const ends: (() => void)[] = []
		const api = {
			pathSettings: async () => (kind === 'both' ? ['file', 'folder'] : [kind]).map((kind) => ({ kind, target: 'plan', level: 'hidden' })),
			sharingTree: async () => ({ now: 0, entries: [], settings: [] }),
			people: async () => ({ people: [] }),
			lookBack: async () => (kind === 'file' ? [] : [{ folder: 'Diary', now: null, files: [] }]),
			setPathSetting: async (...mark: unknown[]) => void sent.push(mark.join(' '))
		}
		const app = {
			vault: { configDir: '.obsidian', adapter: { exists: async () => false } },
			workspace: { getLeavesOfType: () => [] },
			loadLocalStorage: (key: string) => stored.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => void stored.set(key, value)
		}
		const engine = { api, connected: true, progress: on, copiesOthersSee: async (left: string[]) => (sent.push('looked'), { copies: COPIES.filter(({ fileId }) => !left.includes(fileId)), isMore: false }) }
		const start = () => {
			const it = new SharingFeature({ app, register: (end: () => void) => void ends.push(end) } as never, { engine, device: { device: { personId: 'anna' } } } as never)
			Object.assign(it, { refreshSoon: () => {} })
			return it
		}
		NoticeStandIn.shown = []
		return { start, sent, on, unload: () => ends.splice(0).forEach((end) => end()) }
	}
	const look = async (it: InstanceType<typeof SharingFeature>) => {
		await it.refresh()
		await Bun.sleep(5)
	}
	const press = async (notice: NoticeStandIn, words: string) => {
		;[...notice.containerEl.querySelectorAll('button')].find((b) => b.textContent === words)!.click()
		await Bun.sleep(5)
	}

	test('as soon as all is synced; a press marks that file, and what was answered isn’t asked again', async () => {
		const { start, sent, on } = feature('file', 'syncing')
		const it = start()
		await look(it)
		expect(sent).toEqual([])
		on.state = 'idle'
		await look(it)
		await look(it)
		expect(sent).toEqual(['looked'])
		await press(NoticeStandIn.shown[0], 'Leave it')
		await look(start())
		const [, next] = NoticeStandIn.shown
		expect([...next.containerEl.querySelectorAll('.oxidian-open-copies-path')].map((el) => el.textContent)).toEqual(['Mirror/plan.md', 'Mirror/plan 2.md'])
		await press(next, 'Make them Private')
		expect(sent.slice(2)).toEqual(['file 1 hidden', 'file 2 hidden'])
		expect([next.isOpen, NoticeStandIn.shown[2].containerEl.textContent]).toEqual([false, '2 files are Private now.'])
		await look(start())
		expect(NoticeStandIn.shown).toHaveLength(3)
	})

	test('files are still to come: it asks, and looks again at the next start. Not while something doesn’t get through', async () => {
		const { start, sent, on } = feature('file', 'incomplete')
		const it = start()
		Object.assign(on.incomplete, { toCome: 1, failed: 1 })
		await look(it)
		expect(sent).toEqual([])
		on.incomplete.failed = 0
		await look(it)
		await press(NoticeStandIn.shown[0], 'Leave them')
		await look(start())
		expect([sent, NoticeStandIn.shown.length]).toEqual([['looked', 'looked'], 1])
		on.state = 'idle'
		await look(start())
		await look(start())
		expect(sent).toEqual(['looked', 'looked', 'looked'])
	})

	test('one question after the other: this one once that about folders is closed', async () => {
		const { start, sent } = feature('both')
		const it = start()
		await look(it)
		await look(it)
		expect([NoticeStandIn.shown.length, sent]).toEqual([1, []])
		NoticeStandIn.shown[0].containerEl.click()
		await look(it)
		expect([NoticeStandIn.shown.length, sent]).toEqual([2, ['looked']])
	})

	test('Oxidian is reloaded with the question standing: it goes, as its buttons do nothing any more, and it’s asked again', async () => {
		const { start, sent, unload } = feature('file')
		await look(start())
		unload()
		expect(NoticeStandIn.shown[0].isOpen).toBe(false)
		await look(start())
		expect([sent, NoticeStandIn.shown[1].isOpen]).toEqual([['looked', 'looked'], true])
	})

	test('closed without an answer, it’s asked again at the next start, and answered it isn’t; without a marked file nothing is looked for', async () => {
		const { start, sent } = feature('file')
		await look(start())
		NoticeStandIn.shown[0].containerEl.click()
		await look(start())
		expect(NoticeStandIn.shown.length).toBe(2)
		await press(NoticeStandIn.shown[1], 'Leave them')
		await look(start())
		expect([sent, NoticeStandIn.shown.length]).toEqual([['looked', 'looked'], 2])
		const other = feature('folder')
		await look(other.start())
		expect(other.sent).toEqual([])
	})
})
