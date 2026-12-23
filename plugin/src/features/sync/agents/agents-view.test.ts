/*
	──────────────────────────────
	  The agent windows, rendered
	──────────────────────────────
	Mounts the real components on happy-dom over a stand-in server, and does what a person does: makes an agent, takes its
	key, looks at what it made, chooses in a lane and merges.
*/

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { parseWorkspaceKey, SyncError, type Agent, type AgentChange, type AgentChanges, type AgentCreateInput, type AgentEditRequest, type Lane, type LaneFile, type LaneMergeRequest } from '@oxidian/protocol'
import { compileComponent, compileRunes, type CompiledComponent, type CompiledRunes } from '../../../testing/rune-modules'
import { settle, useTestDom, window } from '../../maths-editor/test-dom'
import type { Screen } from './model.svelte'
import type { AgentPorts } from './ports'
import { LEFT_OUT } from './wording'

useTestDom()
Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })

const NOW = Date.UTC(2026, 11, 22, 12)
const DAY = 86_400_000
const KEY = `oxw1.agent0001.${'k'.repeat(43)}`

/** A server and an Obsidian for one test, with what was asked of them. */
function world() {
	const calls: string[] = []
	const notices: string[] = []
	const copied: string[] = []
	const asked: string[] = []
	const agents: Agent[] = []
	let changed: (() => void)[] = []
	const state = {
		confirm: true,
		/** What happens while a question is on screen. */
		asking: () => {},
		old: false,
		changes: { seen: 0, changes: [] } as AgentChanges,
		pages: new Map<number, AgentChanges>(),
		lanes: [] as Lane[],
		files: [] as LaneFile[],
		merged: [] as LaneMergeRequest[],
		/** What the lane's texts say now. */
		words: 'first words',
		leftOut: false,
		timesOpened: 0,
		created: [] as AgentCreateInput[],
		edited: [] as AgentEditRequest[]
	}
	const add = (more: Partial<Agent> = {}): Agent => {
		const agent: Agent = {
			agentId: 'agent0001',
			personId: 'me',
			name: 'Claude',
			color: '#e8590c',
			folders: [{ path: 'Site', level: 'edit' }],
			includePrivate: false,
			created: NOW,
			keyMade: NOW,
			expires: NOW + 30 * DAY,
			ended: null,
			machines: [],
			working: [],
			unseen: 0,
			deletesHeldUntil: null,
			limitedUntil: null,
			...more
		}
		agents.push(agent)
		return agent
	}
	const api = {
		create: async (req: AgentCreateInput) => {
			calls.push('create')
			state.created.push(req)
			return { agent: add({ name: req.name, folders: req.folders }), key: KEY }
		},
		edit: async (id: string, req: AgentEditRequest) => {
			calls.push(`edit ${id}`)
			state.edited.push(req)
			return agents[0]
		},
		newKey: async (id: string) => (calls.push(`key ${id}`), { agent: agents[0], key: KEY }),
		end: async (id: string) => {
			calls.push(`end ${id}`)
			agents.find((a) => a.agentId === id)!.ended = NOW
			return { ok: true as const }
		},
		opened: async () => {
			state.timesOpened++
			return { ...state.changes, ...(state.leftOut ? { leftOut: true as const } : {}) }
		},
		changes: async (_: string, before?: number) => (before === undefined ? state.changes : state.pages.get(before)!),
		log: async () => [{ at: NOW, kind: 'made' as const }],
		seen: async (id: string, at: number) => (calls.push(`seen ${id} ${at}`), { ok: true as const }),
		allowDeletes: async (id: string) => (calls.push(`allow ${id}`), { ok: true as const }),
		lanes: async () => state.lanes,
		laneDiff: async () => ({ lane: state.lanes[0], files: state.files }),
		laneTexts: async (_: string, path: string) => ({ taken: 'a\n', base: 'b\n', lane: `${state.words} <img src=x onerror=alert(1)>\n`, version: state.files.find((f) => f.path === path)!.version }),
		laneMerge: async (_: string, req: LaneMergeRequest = {}) => {
			state.merged.push(req)
			// As the server: a file that isn't as it was shown is left, and said.
			const named = state.files.filter((f) => req.paths!.includes(f.path))
			const changed = named.filter((f) => req.seen?.[f.path] !== f.version)
			const merged = named.filter((f) => !changed.includes(f)).map((f) => f.path)
			state.files = state.files.filter((f) => !merged.includes(f.path))
			return { lane: state.lanes[0], merged, conflicts: [], refused: [], changed }
		},
		laneDiscard: async (id: string, seen: Record<string, string> = {}) => {
			calls.push(`discard ${id} ${JSON.stringify(seen)}`)
			// As the server: one file that isn't as it was shown, and nothing is deleted.
			const changed = state.files.filter((f) => seen[f.path] !== f.version)
			if (changed.length) throw new SyncError('changed', 409, structuredClone(changed))
			state.lanes = []
			return { ok: true as const }
		}
	}
	const ports: AgentPorts = {
		me: 'me',
		server: 'https://sync.example.com',
		vault: 'family',
		api: api as unknown as AgentPorts['api'],
		list: async () => {
			if (state.old) throw new SyncError('not-found')
			return structuredClone(agents)
		},
		people: async () => new Map([['b', 'Basia']]),
		vaultFolders: () => ['Site', 'Site/Docs', 'Diary'],
		confirm: async (title, text) => (asked.push(`${title} ${text}`), state.asking(), await settle(20), state.confirm),
		notice: (text) => void notices.push(text),
		copy: async (text) => (copied.push(text), true),
		open: (path) => (calls.push(`open ${path}`), true),
		history: (path) => void calls.push(`history ${path}`),
		onChanged: (fn) => {
			changed.push(fn)
			return () => (changed = changed.filter((f) => f !== fn))
		},
		now: () => NOW
	}
	return { ports, state, add, calls, notices, copied, asked, tell: () => changed.forEach((fn) => fn()), listening: () => changed.length }
}

let agentsWindow: CompiledComponent<{ ports: AgentPorts; at: Screen; onlanes: () => void }>
let lanesWindow: CompiledComponent<{ ports: AgentPorts; at?: { base?: string } }>
let runes: CompiledRunes
beforeAll(async () => {
	agentsWindow = await compileComponent(import.meta.dir, 'AgentsWindow')
	lanesWindow = await compileComponent(import.meta.dir, 'LanesWindow')
	runes = await compileRunes(import.meta.dir, ['model'])
}, 60_000)
afterAll(() => {
	agentsWindow.remove()
	lanesWindow.remove()
	runes.remove()
})

let w: ReturnType<typeof world>
let target: HTMLElement
let unmount: () => void = () => {}
beforeEach(() => {
	w = world()
	target = document.createElement('div')
	document.body.append(target)
})
afterEach(() => {
	unmount()
	unmount = () => {}
	target.remove()
})

const openAgents = async (at: Screen = { at: 'list' }) => {
	unmount = agentsWindow.mount(target, { ports: w.ports, at, onlanes: () => w.calls.push('lanes') })
	await settle(20)
}
const openLanes = async (at = {}) => {
	unmount = lanesWindow.mount(target, { ports: w.ports, at })
	await settle(20)
}
const text = () => target.textContent!.replace(/\s+/g, ' ')
const button = (label: string) => [...target.querySelectorAll('button')].find((b) => b.textContent!.trim() === label || b.getAttribute('aria-label') === label)
const press = async (label: string) => {
	const found = button(label)
	if (!found) throw new Error(`no button "${label}"`)
	found.click()
	await settle(20)
}
const set = async (selector: string, value: string, event = 'input') => {
	const el = target.querySelector<HTMLInputElement>(selector)!
	el.value = value
	el.dispatchEvent(new window.Event(event, { bubbles: true }) as unknown as Event)
	await settle(10)
}

describe('making one', () => {
	test('a name, a folder to read and one of its own to edit; the server gets just that', async () => {
		await openAgents({ at: 'form', id: null })
		expect(button('Make the agent')!.disabled).toBe(true)
		await set('input[aria-label="Name"]', 'Claude')
		expect(text()).toContain('Choose at least one folder')
		await set('select[aria-label="What the agent may do in Site"]', 'read', 'change')
		await set('input[aria-label="New folder"]', 'Site/Agents/Claude')
		await press('Add')
		expect(text()).toContain('It can read and edit Site/Agents/Claude. It can only read the rest of Site.')
		await press('Make the agent')
		expect(w.state.created).toHaveLength(1)
		expect(w.state.created[0]).toMatchObject({
			name: 'Claude',
			folders: [
				{ path: 'Site', level: 'read' },
				{ path: 'Site/Agents/Claude', level: 'edit' }
			],
			includePrivate: false,
			days: 30
		})
	})

	test('the folder list by keyboard: one stop for Tab, arrows through it, Enter to the choice, whose own arrows stay its own', async () => {
		await openAgents({ at: 'form', id: null })
		const rows = () => [...target.querySelectorAll<HTMLElement>('[role="treeitem"]')]
		const stops = () => target.querySelectorAll('.oxidian-agent-tree [tabindex="0"]').length
		const at = () => document.activeElement!.closest('[role="treeitem"]')!.querySelector('.oxidian-agent-folder-name')!.textContent
		const key = async (name: string) => {
			document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }) as unknown as Event)
			await settle(10)
		}
		rows()[0].focus()
		// (A row and its own choice.)
		expect(stops()).toBe(2)
		for (const name of ['ArrowDown', 'ArrowDown']) await key(name)
		expect(at()).toBe('Site')
		await key('ArrowRight')
		expect(rows()).toHaveLength(4)
		await key('ArrowRight')
		expect(at()).toBe('Docs')
		expect(stops()).toBe(2)
		await key('Enter')
		expect(document.activeElement!.tagName).toBe('SELECT')
		await key('ArrowUp')
		expect(at()).toBe('Docs')
	})

	test('the whole vault says what that means, and what is kept out of it', async () => {
		await openAgents({ at: 'form', id: null })
		await set('select[aria-label="What the agent may do in the whole vault"]', 'edit', 'change')
		await set('select[aria-label="What the agent may do in Diary"]', 'hidden', 'change')
		expect(text()).toContain("It can read and edit the whole vault. Except Diary, which it can't see.")
		expect(text()).toContain('give it only the folders it needs')
	})

	test('changing one sends only what changed; saving it as it was sends nothing', async () => {
		w.add()
		await openAgents({ at: 'form', id: 'agent0001' })
		await press('Save')
		expect(w.calls.filter((c) => c.startsWith('edit'))).toEqual([])
		await press('Change it')
		await set('select[aria-label="How long it lasts"]', '90', 'change')
		await press('Save')
		expect(w.state.edited).toEqual([{ days: 90 }])
	})
})

describe('the key', () => {
	const makeOne = async () => {
		w.add()
		await openAgents({ at: 'agent', id: 'agent0001' })
		await press('New key')
	}

	test('is asked about first, then copied in the instruction, or left out of it', async () => {
		await makeOne()
		expect(w.asked[0]).toContain('old key stops working at once')
		await press('Copy instruction')
		await press('Copy without the key')
		await press('Copy the key')
		await press('Copy the address')
		expect(w.copied[0]).toContain(`https://sync.example.com/agent/family#${KEY}`)
		expect(w.copied[1]).toContain('OXIDIAN_KEY')
		expect(w.copied[1]).not.toContain(parseWorkspaceKey(KEY)!.secret)
		expect(w.copied[2]).toBe(KEY)
		expect(w.copied[3]).toBe('https://sync.example.com/api/vaults/family/mcp')
	})

	test('is shown only when asked for, never said in a notice, and gone once left', async () => {
		await makeOne()
		expect(target.innerHTML).not.toContain('kkkk')
		await press('Show the instruction')
		expect(text()).toContain(KEY)
		await press('Copy the key')
		w.tell()
		await settle(20)
		// News from the server doesn't take it away before it was copied.
		expect(text()).toContain(KEY)
		await press('Done')
		expect(target.innerHTML).not.toContain('kkkk')
		expect(JSON.stringify([w.notices, w.asked, w.calls])).not.toContain('kkkk')
		expect(button('Copy instruction')).toBeUndefined()
	})

	test('is dropped, not just hidden, when its screen is left and when the window closes (mutants: keeping `made` in either)', async () => {
		const agent = w.add()
		const { AgentsModel } = await runes.load<typeof import('./model.svelte')>('model')
		for (const leave of [(m: InstanceType<typeof AgentsModel>) => m.show({ at: 'list' }), (m: InstanceType<typeof AgentsModel>) => m.close()]) {
			const model = new AgentsModel(w.ports)
			await model.newKey(agent)
			expect(model.made?.key).toBe(KEY)
			await leave(model)
			expect(model.made).toBeNull()
			expect(model.instruction(true)).toBe('')
		}
	})

	test('a server without https is warned about', async () => {
		w.ports.server = 'http://192.168.1.4:8787'
		await makeOne()
		expect(text()).toContain("doesn't start with https://")
	})
})

describe('what it made', () => {
	const change = (n: number, more: Partial<AgentChange> = {}): AgentChange => ({ fileId: `f${n}`, path: `Site/n${n}.md`, action: 'changed', first: NOW - n * 1000, last: NOW - n * 1000, ...more })

	test('files that stay out of its folders are said beside the list, on its page and where they are changed, and only then', async () => {
		w.add()
		w.state.leftOut = true
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(text()).toContain(LEFT_OUT)
		// It stays while the page looks again, which doesn't ask for it (mutant: asking each time).
		w.tell()
		await settle(20)
		expect(text()).toContain(LEFT_OUT)
		expect(w.state.timesOpened).toBe(1)
		await press('Change it')
		expect(text()).toContain(LEFT_OUT)
		w.state.leftOut = false
		await press('Cancel')
		expect(text()).toContain('Its folders')
		expect(text()).not.toContain(LEFT_OUT)
		await press('Change it')
		expect(text()).not.toContain(LEFT_OUT)
		// Nor is there a choice to let it have Private notes: the server refuses it.
		expect(text()).not.toContain('Also my Private notes')
	})

	test('split at the last look, opened, its history shown; then marked as looked at up to the newest shown', async () => {
		w.add({ unseen: 2 })
		w.state.changes = { seen: NOW - 2500, changes: [change(1, { action: 'new' }), change(2, { action: 'deleted' }), change(3)] }
		await openAgents()
		await press('See 2 files')
		const [fresh, earlier] = [...target.querySelectorAll('.oxidian-agent-files')].map((ul) => [...ul.querySelectorAll('li')].map((li) => li.textContent!.replace(/\s+/g, ' ').trim()))
		expect(fresh.map((l) => l.slice(0, 12))).toEqual(['New n1.md Si', 'Deleted n2.m'])
		expect(earlier).toHaveLength(1)
		expect(w.calls).toEqual([`seen agent0001 ${NOW - 1000}`])
		await press('n1.md')
		await press('Its earlier versions')
		expect(w.calls.slice(1)).toEqual(['open Site/n1.md', 'history Site/n1.md'])
	})

	test('new ones left on a page not shown yet: not marked until they are (mutant: marking after the first page)', async () => {
		w.add()
		w.state.changes = { seen: 0, changes: [change(1)], next: NOW - 1000 }
		w.state.pages.set(NOW - 1000, { seen: 0, changes: [change(2)] })
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(w.calls).toEqual([])
		await press('Show more')
		expect(w.calls).toEqual([`seen agent0001 ${NOW - 1000}`])
	})

	test('a change arriving while the list is open joins it, and what was new stays new', async () => {
		w.add()
		w.state.changes = { seen: NOW - 9000, changes: [change(2)] }
		await openAgents({ at: 'agent', id: 'agent0001' })
		w.state.changes = { seen: NOW - 2000, changes: [change(1), change(2)] }
		w.tell()
		await settle(20)
		expect(target.querySelectorAll('.oxidian-agent-files')).toHaveLength(1)
		expect(target.querySelectorAll('.oxidian-agent-files li')).toHaveLength(2)
	})
})

describe('the list', () => {
	test('an old server: what to do about it, and nothing to press that would fail', async () => {
		w.state.old = true
		await openAgents()
		expect(text()).toContain('Update your server to work with agents')
		expect(button('New agent')).toBeUndefined()
		expect(button('Look at lanes')).toBeUndefined()
	})

	test("another person's agent offers End alone, and ending asks first", async () => {
		w.add()
		w.add({ agentId: 'agent0002', personId: 'b', name: 'Codex', folders: [] })
		await openAgents()
		expect(text()).toContain("Basia's agent")
		const row = [...target.querySelectorAll('.setting-item')].find((r) => r.textContent!.includes('Codex'))!
		expect([...row.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['End'])
		w.state.confirm = false
		await press('End')
		expect(w.calls).toEqual([])
		w.state.confirm = true
		await press('End')
		expect(w.calls).toEqual(['end agent0002'])
		expect(text()).not.toContain('Codex')
	})

	test('names are text, never HTML; a colour that is no colour is not used', async () => {
		w.add({ name: '<img src=x onerror=alert(1)>', color: 'red; background: url(//x)' })
		await openAgents()
		expect(target.querySelector('img')).toBeNull()
		expect(text()).toContain('<img src=x onerror=alert(1)>')
		expect(target.innerHTML).not.toContain('url(')
	})

	test('deletes stopped by the server can be allowed again', async () => {
		w.add({ deletesHeldUntil: NOW + 1000 })
		await openAgents({ at: 'agent', id: 'agent0001' })
		await press('Allow deletes')
		expect(w.calls).toContain('allow agent0001')
	})

	test('closed, it listens to nothing more', async () => {
		await openAgents()
		expect(w.listening()).toBe(1)
		unmount()
		unmount = () => {}
		await settle(20)
		expect(w.listening()).toBe(0)
	})
})

describe('lanes', () => {
	const lane: Lane = { laneId: 'lane0001', name: 'redesign', base: 'Site', folder: 'Lab/redesign', personId: 'me', agentId: 'agent0001', by: 'Claude', created: NOW, state: 'open', files: 3 }
	const files: LaneFile[] = [
		{ path: 'new.md', change: 'new', state: 'ready', version: 'n1' },
		{ path: 'both.md', change: 'changed', state: 'conflict', version: 'b1' },
		{ path: 'other.md', change: 'changed', state: 'ready', version: 'o1' }
	]
	beforeEach(() => {
		w.state.lanes = [lane]
		w.state.files = structuredClone(files)
	})

	test('merges what is on screen by name, less what was left out and what nobody chose about (mutant: no `paths`)', async () => {
		await openLanes()
		expect(button('Merge 2 files')).toBeDefined()
		const box = target.querySelector<HTMLInputElement>('input[aria-label="Merge other.md"]')!
		box.checked = false
		box.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event)
		await settle(10)
		await press('Merge 1 file')
		expect(w.state.merged).toEqual([{ paths: ['new.md'], seen: { 'new.md': 'n1' } }])
		expect(w.notices).toEqual(['1 file merged into Site.'])
	})

	test('a file changed in both places goes with whose version was chosen', async () => {
		await openLanes()
		await set('select[aria-label="Which version of both.md to keep"]', 'lane', 'change')
		await press('Merge 3 files')
		expect(w.state.merged).toEqual([{ paths: ['new.md', 'both.md', 'other.md'], seen: { 'new.md': 'n1', 'both.md': 'b1', 'other.md': 'o1' }, keep: { 'both.md': 'lane' } }])
	})

	/** The agent writes in `path` again: another version, and other words. */
	const writes = (path: string, version: string) => {
		w.state.files = w.state.files.map((f) => (f.path === path ? { ...f, version } : f))
		w.state.words = `words of ${version}`
	}
	const row = (path: string) => [...target.querySelectorAll('.oxidian-lane-files > li')].find((li) => li.textContent!.includes(path))!
	const look = async (path: string) => {
		;[...row(path).querySelectorAll('button')].find((b) => b.textContent === 'Show')!.click()
		await settle(20)
	}
	const SAID = 'Changed since you looked'

	test('a file the agent changed since is left, said, and shown again; the next merge takes it as it is then', async () => {
		await openLanes()
		await look('new.md')
		expect(text()).toContain('first words')
		writes('new.md', 'n2')
		await press('Merge 2 files')
		expect(w.state.merged[0].seen).toEqual({ 'new.md': 'n1', 'other.md': 'o1' })
		expect(w.notices).toEqual(['1 file merged into Site. 1 file changed while you were looking, so it was left alone: look again, then merge.'])
		expect(row('new.md').textContent).toContain(SAID)
		expect(row('both.md').textContent).not.toContain(SAID)
		// Its new words are on screen, where the old ones were.
		expect(text()).toContain('words of n2')
		expect(text()).not.toContain('first words')
		await press('Merge 1 file')
		expect(w.state.merged[1]).toEqual({ paths: ['new.md'], seen: { 'new.md': 'n2' } })
	})

	test('what counts is what is on screen: the version of the open texts, not of the older row', async () => {
		await openLanes()
		// Written between the list and the look: the texts are newer than the row.
		writes('new.md', 'n2')
		await look('new.md')
		await press('Merge 2 files')
		expect(w.state.merged[0].seen).toEqual({ 'new.md': 'n2', 'other.md': 'o1' })
	})

	test('news while the window is open: the file read before says it changed, and its choice is asked again (mutant: taking the new list as if it had been read)', async () => {
		await openLanes()
		await look('both.md')
		;[...row('both.md').querySelectorAll('button')].find((b) => b.textContent === 'Hide')!.click()
		await set('select[aria-label="Which version of both.md to keep"]', 'lane', 'change')
		expect(button('Merge 3 files')).toBeDefined()
		writes('both.md', 'b2')
		w.tell()
		await settle(20)
		expect(row('both.md').textContent).toContain(SAID)
		expect(button('Merge 2 files')).toBeDefined()
		// Looking again is what takes the mark away.
		await look('both.md')
		expect(row('both.md').textContent).not.toContain(SAID)
	})

	test('a file the agent added since is not in the merge', async () => {
		await openLanes()
		w.state.files.push({ path: 'late.md', change: 'new', state: 'ready', version: 'l1' })
		await press('Merge 2 files')
		expect(w.state.merged[0].paths).toEqual(['new.md', 'other.md'])
		expect(text()).toContain('late.md')
	})

	test('shows a change as text, both sides where both changed', async () => {
		await openLanes()
		const shows = [...target.querySelectorAll('button')].filter((b) => b.textContent === 'Show')
		shows[1].click()
		await settle(20)
		expect(text()).toContain('What the lane changed')
		expect(text()).toContain('What changed in Site meanwhile')
		expect(text()).toContain('<img src=x onerror=alert(1)>')
		expect(target.querySelector('img')).toBeNull()
	})

	test('discarding asks first, and says what stays', async () => {
		await openLanes()
		w.state.confirm = false
		await press('Discard')
		expect(w.calls).toEqual([])
		expect(w.asked[0]).toContain('Site stays as it is.')
		w.state.confirm = true
		await press('Discard')
		// Every file shown is named, left out of a merge or not: all of them go.
		expect(w.calls).toEqual(['discard lane0001 {"new.md":"n1","both.md":"b1","other.md":"o1"}'])
		expect(text()).toContain('No lanes are waiting.')
	})

	test('what the agent wrote behind the question is not discarded unseen; it is shown, and asked again (mutant: naming the versions after asking)', async () => {
		await openLanes()
		w.state.asking = () => {
			writes('new.md', 'n2')
			w.state.files.push({ path: 'late.md', change: 'new', state: 'ready', version: 'l1' })
			w.tell()
		}
		await press('Discard')
		await settle(40)
		expect(w.calls[0]).toContain('"new.md":"n1"')
		expect(w.calls[0]).not.toContain('late.md')
		expect(w.notices).toEqual(['Nothing was discarded: 2 files changed while you were looking. Look again, then discard it.'])
		expect(row('new.md').textContent).toContain(SAID)
		expect(text()).toContain('late.md')
		w.state.asking = () => {}
		await press('Discard')
		await settle(40)
		expect(w.calls[1]).toContain('"late.md":"l1"')
		expect(w.asked).toHaveLength(2)
		expect(text()).toContain('No lanes are waiting.')
	})

	test("a file nobody can merge: why, and only leaving it or the folder's to choose", async () => {
		w.state.files[1].blocked = 'exact-folder'
		await openLanes()
		expect(row('both.md').textContent).toContain('That folder keeps exact files')
		const choices = row('both.md').querySelector('select')!
		expect([...choices.options].map((o) => o.value)).toEqual(['', 'base'])
		expect(button('Merge 2 files')).toBeDefined()
		await set('select[aria-label="Which version of both.md to keep"]', 'base', 'change')
		await press('Merge 3 files')
		expect(w.state.merged[0].keep).toEqual({ 'both.md': 'base' })
	})
})
