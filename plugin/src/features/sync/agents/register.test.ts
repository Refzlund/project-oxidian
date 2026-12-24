/*
	What the feature asks the server and when, the marks it draws, and the folder menu, over a stand-in engine and Obsidian.
*/

import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { SyncError, type Agent, type Claim, type Lane } from '@oxidian/protocol'
import { installDomGlobals } from '../../../testing/obsidian-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { useTestDom, window } from '../../maths-editor/test-dom'

useTestDom()
installDomGlobals()

const notices: string[] = []
class Folder {
	constructor(readonly path: string) {}
}
class File {
	constructor(readonly path: string) {}
}
mock.module('obsidian', () => ({
	...obsidianStandIns,
	TFolder: Folder,
	TFile: File,
	Notice: class {
		constructor(text: string) {
			notices.push(text)
		}
	}
}))
/** What each confirm said; answered with `yes`. */
const asked: string[] = []
let yes = true
mock.module('../../../shared/confirm-choice', () => ({ confirmChoice: async (_: unknown, choice: { message: string }) => (asked.push(choice.message), yes) }))
/** The AI access windows that were opened: at which screen, and how each is closed. */
const windows: { at: unknown; close: () => void }[] = []
mock.module('./modal', () => ({
	AgentsModal: class {
		constructor(_app: unknown, _ports: unknown, private at: unknown, _lanes: unknown, private closed: () => void) {}
		open() {
			windows.push({ at: this.at, close: this.closed })
		}
	}
}))
const { AgentsFeature } = await import('./register')
const { LaneRecord } = await import('./lane-record')

const agent = { agentId: 'agent0001', personId: 'me', name: 'Claude', color: '#e8590c', ended: null, working: [{ folder: 'Site', at: 1 }] } as unknown as Agent
const claim = { folder: 'Logs', agentId: 'agent0001', name: 'Claude', color: '#e8590c', machine: 'cloud-1' } as Claim
const lane = { laneId: 'lane0001', base: 'Site', folder: 'Site/Lanes/redesign x7Qa', state: 'open', files: 2 } as Lane

interface MenuItem {
	title: string
	checked?: boolean
	disabled?: boolean
	click?: () => void
}

/** An engine whose server answers from `answers`, and an Obsidian around it. */
function setUp() {
	const calls: string[] = []
	const answers: Record<string, () => unknown> = {
		agents: () => ({ agents: [agent] }),
		folders: () => ({ exact: ['Exact'], claims: [claim] }),
		lanes: () => ({ lanes: [lane], folders: [lane.folder, 'Calendar/Lanes/old y8Rb'] })
	}
	const handlers = new Map<string, (value: unknown) => void>()
	const engine = {
		connected: false,
		api: {
			call: async (path: string, init?: RequestInit) => {
				calls.push(init?.body ? `${path} ${init.body as string}` : path)
				return answers[path] ? answers[path]() : { ok: true }
			}
		},
		on: (event: string, fn: (value: unknown) => void) => (handlers.set(event, fn), () => handlers.delete(event)),
		// As the engine has them: it asks by itself, and says when they're different.
		folderState: () => answers.folders(),
		kindOf: (path: string) => (path.endsWith('big.md') ? 'blob' : 'note')
	}
	let onChange = () => {}
	const sync = {
		engine: engine as typeof engine | null,
		device: { device: { personId: 'me', server: 'https://s', vault: 'v' } } as object | null,
		onChange: (fn: () => void) => ((onChange = fn), () => {})
	}
	let fileMenu: (menu: unknown, file: unknown) => void = () => {}
	const app = {
		workspace: { on: (_: string, fn: typeof fileMenu) => (fileMenu = fn), onLayoutReady: () => {} },
		vault: { getAbstractFileByPath: () => null, getMarkdownFiles: () => ['Site/a.md', 'Site/big.md', 'Diary/b.md'].map((path) => ({ path })) }
	}
	const offs: (() => void)[] = []
	const lanes = new LaneRecord({ loadLocalStorage: () => null, saveLocalStorage: () => {} })
	const plugin = { app, lanes, addCommand() {}, registerEvent() {}, register: (fn: () => void) => void offs.push(fn) }
	const feature = new AgentsFeature(plugin as never, sync as never)
	feature.register()
	const menu = (path: string, kind: typeof Folder | typeof File = Folder): MenuItem[] => {
		const items: MenuItem[] = []
		const addItem = (fn: (item: unknown) => void) => {
			const item: MenuItem = { title: '' }
			const api = {
				setTitle: (t: string) => ((item.title = t), api),
				setIcon: () => api,
				setSection: () => api,
				setChecked: (c: boolean) => ((item.checked = c), api),
				setDisabled: (d: boolean) => ((item.disabled = d), api),
				onClick: (f: () => void) => ((item.click = f), api)
			}
			fn(api)
			items.push(item)
		}
		fileMenu({ addItem }, new kind(path))
		return items
	}
	const connect = async (on = true) => {
		engine.connected = on
		onChange()
		await Bun.sleep(5)
	}
	return { calls, answers, engine, sync, lanes, feature, menu, connect, changed: () => onChange(), say: (event: 'agents-changed' | 'folders-changed') => handlers.get(event)?.(event === 'folders-changed' ? answers.folders() : {}), handlers, unload: () => offs.forEach((fn) => fn()) }
}

const css = () => window.document.getElementById('oxidian-agent-marks')?.textContent ?? ''
let w: ReturnType<typeof setUp>
beforeEach(() => {
	notices.length = asked.length = windows.length = 0
	yes = true
	w = setUp()
})
afterEach(() => w.unload())
afterAll(() => mock.restore())

describe('what it asks, and when', () => {
	test('nothing before sync connects, once as it does, and nothing on the many changes after', async () => {
		expect(w.calls).toEqual([])
		await w.connect()
		expect(w.calls).toEqual(['agents', 'lanes'])
		w.changed()
		w.changed()
		await Bun.sleep(5)
		expect(w.calls).toHaveLength(2)
		await w.connect(false)
		await w.connect()
		expect(w.calls).toHaveLength(4)
	})

	test('whether files marked Private can be given is what the server said last with its list', async () => {
		await w.connect()
		const ports = w.feature.ports()!
		// (An older server doesn't say.)
		expect(ports.privateToo()).toBe(false)
		w.answers.agents = () => ({ agents: [agent], privateToo: true })
		await ports.list()
		expect(ports.privateToo()).toBe(true)
		w.answers.agents = () => ({ agents: [agent] })
		await ports.list()
		expect(ports.privateToo()).toBe(false)
	})

	test('connected again, open pages hear what the server says now, without another question (it may have been updated)', async () => {
		await w.connect()
		const ports = w.feature.ports()!
		const said: boolean[] = []
		ports.onChanged(() => void ports.list().then(() => said.push(ports.privateToo())))
		await w.connect(false)
		w.answers.agents = () => ({ agents: [agent], privateToo: true })
		w.calls.length = 0
		await w.connect()
		expect(said).toEqual([true])
		expect(w.calls).toEqual(['agents', 'lanes'])
	})

	test('a server from before agents is asked one thing, offers nothing, and nobody is told', async () => {
		w.answers.agents = () => {
			throw new SyncError('not-found')
		}
		await w.connect()
		expect(w.calls).toEqual(['agents'])
		expect(w.menu('Site')).toEqual([])
		expect(notices).toEqual([])
	})

	test("the server's word that agents changed: one question, however many views are open", async () => {
		await w.connect()
		w.calls.length = 0
		const ports = w.feature.ports()!
		const seen: number[] = []
		for (const _ of [1, 2]) ports.onChanged(() => void ports.list().then((list) => seen.push(list.length)))
		w.say('agents-changed')
		await Bun.sleep(5)
		expect(w.calls).toEqual(['agents'])
		expect(seen).toEqual([1, 1])
		// Asked for by the person, it's always fresh.
		await ports.list()
		expect(w.calls).toEqual(['agents', 'agents'])
		// The folders come with the news: nothing is asked for them.
		w.answers.folders = () => ({ exact: [], claims: [] })
		w.say('folders-changed')
		expect(w.calls).toEqual(['agents', 'agents'])
		expect(css()).not.toContain('Logs')
	})

	test('sync stopped: nothing is heard, marked or offered any more', async () => {
		await w.connect()
		w.sync.engine = null
		w.changed()
		expect(w.handlers.size).toBe(0)
		expect(css()).toBe('')
		expect(w.menu('Site')).toEqual([])
		expect(w.feature.ports()).toBeNull()
	})
})

describe('the record of which folders are lanes', () => {
	const NEW = 'Calendar/Lanes/trips z9Sc/a.md'
	const OWN = 'Calendar/Lanes/Bowling club/a.md'

	test('the server is asked once for a folder that came up, and at once for one that came up while it was asked', async () => {
		await w.connect()
		expect(w.lanes.has('Calendar/Lanes/old y8Rb/a.md')).toBe(true)
		w.calls.length = 0
		for (const _ of [1, 2, 3]) expect(w.lanes.has(OWN)).toBe(true)
		w.answers.lanes = () => ({ lanes: [lane], folders: [lane.folder, 'Calendar/Lanes/trips z9Sc'] })
		expect(w.lanes.has(NEW)).toBe(true)
		await Bun.sleep(5)
		expect(w.calls).toEqual(['lanes', 'lanes'])
		expect([OWN, NEW, 'Calendar/Lanes/old y8Rb/a.md'].map((path) => w.lanes.has(path))).toEqual([false, true, true])
		await Bun.sleep(5)
		expect(w.calls).toEqual(['lanes', 'lanes', 'lanes'])
		expect(w.lanes.has('Calendar/Lanes/old y8Rb/a.md')).toBe(false)
	})

	test('one that came up before sync connected is answered as it does', async () => {
		expect(w.lanes.has(OWN)).toBe(true)
		expect(w.calls).toEqual([])
		await w.connect()
		expect(w.calls).toEqual(['agents', 'lanes'])
		expect(w.lanes.has(OWN)).toBe(false)
	})

	test('an older server lists its lanes and no more: those known before stay', async () => {
		w.lanes.answered(['Calendar/Lanes/old y8Rb'], [], [])
		w.answers.lanes = () => ({ lanes: [lane] })
		expect(w.lanes.has(OWN)).toBe(true)
		await w.connect()
		expect([OWN, `${lane.folder}/a.md`, 'Calendar/Lanes/old y8Rb/a.md'].map((path) => w.lanes.has(path))).toEqual([false, true, true])
	})

	test('a server from before lanes, or no sync here: no folder is one', async () => {
		expect(w.lanes.has(OWN)).toBe(true)
		w.sync.device = null
		w.changed()
		expect(w.lanes.has(OWN)).toBe(false)
		w.sync.device = {}
		w.changed()
		expect(w.lanes.has(OWN)).toBe(true)
		w.answers.agents = () => {
			throw new SyncError('not-found')
		}
		await w.connect()
		expect(w.lanes.has(OWN)).toBe(false)
	})

	test('a question that isn’t answered is not asked again for every note', async () => {
		await w.connect()
		w.calls.length = 0
		w.answers.lanes = () => {
			throw new SyncError('network')
		}
		const warn = console.warn
		console.warn = () => {}
		for (const _ of [1, 2, 3]) {
			expect(w.lanes.has(OWN)).toBe(true)
			await Bun.sleep(5)
		}
		console.warn = warn
		expect(w.calls).toEqual(['lanes'])
	})

	test('it is asked again by itself a minute later, once, and until it is answered; not once sync is gone', async () => {
		await w.connect()
		w.calls.length = 0
		const { answers } = w
		const lanes = answers.lanes
		answers.lanes = () => {
			throw new SyncError('network')
		}
		const [warn, setTimeoutWas, clearTimeoutWas] = [console.warn, window.setTimeout, window.clearTimeout]
		const waiting = new Map<number, { run: () => void; ms: number }>()
		let n = 0
		console.warn = () => {}
		window.setTimeout = ((run: () => void, ms: number) => (waiting.set(++n, { run, ms }), n)) as unknown as typeof window.setTimeout
		window.clearTimeout = ((id: number) => void waiting.delete(id)) as unknown as typeof window.clearTimeout
		const later = async () => {
			const [[id, { run, ms }]] = [...waiting]
			waiting.delete(id)
			run()
			await Bun.sleep(5)
			return ms
		}
		try {
			expect(w.lanes.has(OWN)).toBe(true)
			await Bun.sleep(5)
			expect(waiting.size).toBe(1)
			expect(await later()).toBe(60_000)
			expect([w.calls, waiting.size]).toEqual([['lanes', 'lanes'], 1])
			answers.lanes = lanes
			await later()
			expect([w.calls, waiting.size, w.lanes.has(OWN)]).toEqual([['lanes', 'lanes', 'lanes'], 0, false])

			answers.lanes = () => {
				throw new SyncError('network')
			}
			expect(w.lanes.has(NEW)).toBe(true)
			await Bun.sleep(5)
			expect(waiting.size).toBe(1)
			w.sync.engine = null
			w.changed()
			expect(waiting.size).toBe(0)
		} finally {
			;[console.warn, window.setTimeout, window.clearTimeout] = [warn, setTimeoutWas, clearTimeoutWas]
		}
	})
})

describe('its window', () => {
	test('two presses in a row open one, which makes one access; closed, it opens again (mutant: a window for each press)', async () => {
		w.feature.open({ at: 'whole' })
		w.feature.open({ at: 'whole' })
		await Bun.sleep(5)
		w.feature.open({ at: 'whole' })
		await Bun.sleep(5)
		expect(windows.map((win) => win.at)).toEqual([{ at: 'whole' }])
		windows[0].close()
		w.feature.open({ at: 'list' })
		await Bun.sleep(5)
		expect(windows).toHaveLength(2)
	})

	test('a file it can’t open is said to be in a hidden folder, or not on this device', () => {
		const ports = w.feature.ports()!
		expect([ports.open('Site/.scratch/a.md'), ports.open('Site/a.md')]).toEqual([false, false])
		ports.history('Site/.scratch/a.md')
		expect(notices).toEqual(["Site/.scratch/a.md is in a hidden folder. Obsidian doesn't show those, so it can't be opened here.", "Site/a.md isn't on this device.", expect.stringContaining('hidden folder')])
	})

	test('without sync it says so, each time it is asked', async () => {
		w.sync.engine = null
		for (const _ of [1, 2]) {
			w.feature.open({ at: 'list' })
			await Bun.sleep(5)
		}
		expect(notices).toHaveLength(2)
		expect(windows).toEqual([])
	})
})

describe('the marks', () => {
	test('on the folder worked in and the one taken, gone once the server says so', async () => {
		await w.connect()
		expect(css()).toContain('[data-path="Site"]')
		expect(css()).toContain('[data-path="Logs"]')
		w.answers.agents = () => ({ agents: [{ ...agent, working: [] }] })
		w.answers.folders = () => ({ exact: [], claims: [] })
		w.say('agents-changed')
		w.say('folders-changed')
		await Bun.sleep(5)
		expect(css()).toBe('')
	})

	test('gone when the server stops answering: nobody knows any more', async () => {
		await w.connect()
		w.answers.agents = () => {
			throw new SyncError('network')
		}
		const warn = console.warn
		console.warn = () => {}
		w.say('agents-changed')
		await Bun.sleep(5)
		console.warn = warn
		expect(css()).toBe('')
	})
})

describe('the folder menu', () => {
	beforeEach(() => w.connect())
	const titles = (path: string) => w.menu(path).map((i) => `${i.checked ? '✓ ' : ''}${i.title}${i.disabled ? ' (off)' : ''}`)

	test('exact files, on, off, or from a folder above', () => {
		expect(titles('Diary')).toEqual(['Exact files'])
		expect(titles('exact')).toEqual(['✓ Exact files'])
		expect(titles('Exact/deep')).toEqual(['✓ Exact files, from folder Exact (off)'])
	})

	test('lanes for it, and freeing one an agent has taken, also from inside it', () => {
		expect(titles('Site/Docs')[0]).toBe('Look at 1 lane for this folder…')
		expect(titles('Logs/2026')[0]).toBe('Free this folder (an agent with “Claude” has it)')
	})

	test("someone else's agent has it: said, not offered", async () => {
		w.answers.folders = () => ({ exact: [], claims: [{ ...claim, agentId: 'other001' }] })
		w.say('folders-changed')
		await Bun.sleep(5)
		expect(titles('Logs')[0]).toBe('An agent with “Claude” is working in this folder (off)')
	})

	test("an admin, who is shown everyone's agents, may free anyone's folder", async () => {
		w.answers.agents = () => ({ agents: [agent, { ...agent, agentId: 'other001', personId: 'basia' }] })
		w.answers.folders = () => ({ exact: [], claims: [{ ...claim, agentId: 'other001' }] })
		w.say('agents-changed')
		w.say('folders-changed')
		await Bun.sleep(5)
		expect(titles('Logs')[0]).toBe('Free this folder (an agent with “Claude” has it)')
	})

	test('a file has none of it, nor the whole vault', () => {
		expect(w.menu('Site', File)).toEqual([])
		expect(w.menu('/')).toEqual([])
	})

	test('turning exact files on asks first, with how many live notes are there; a no changes nothing', async () => {
		w.calls.length = 0
		yes = false
		w.menu('Site').at(-1)!.click!()
		await Bun.sleep(5)
		// (big.md is kept whole already, and Diary isn't in Site.)
		expect(asked[0]).toContain('The note already in it')
		expect(w.calls).toEqual([])
		yes = true
		w.menu('Site').at(-1)!.click!()
		await Bun.sleep(5)
		expect(w.calls).toEqual(['folders/exact {"path":"Site","on":true}', 'folders'])
	})

	test('freeing frees the folder that was taken, not the one clicked', async () => {
		w.calls.length = 0
		w.menu('Logs/2026')[0].click!()
		await Bun.sleep(5)
		expect(w.calls).toEqual(['claims/release {"folder":"Logs"}', 'folders'])
	})

	test('a refusal says who may', async () => {
		w.answers['folders/exact'] = () => {
			throw new SyncError('forbidden')
		}
		w.menu('Site').at(-1)!.click!()
		await Bun.sleep(5)
		w.menu('Exact').at(-1)!.click!()
		await Bun.sleep(5)
		expect(notices).toEqual(['AI access: Only an admin, or whoever owns every file in the folder, can change that.', 'AI access: Only an admin, or whoever turned this on, can turn it off.'])
	})
})
