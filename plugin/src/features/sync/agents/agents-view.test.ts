/*
	──────────────────────────────
	  The AI access windows, rendered
	──────────────────────────────
	Mounts the real components on happy-dom over a stand-in server, and does what a person does: gives access, takes its
	key, looks at which chat made what, chooses in a lane and merges. The server can be told to be one from before 0.5.
*/

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NO_END, parseWorkspaceKey, SyncError, type Agent, type AgentChange, type AgentChanges, type AgentChat, type AgentCreateInput, type AgentEditRequest, type AgentMachine, type Lane, type LaneFile, type LaneMergeRequest } from '@oxidian/protocol'
import { compileComponent, compileRunes, type CompiledComponent, type CompiledRunes } from '../../../testing/rune-modules'
import { settle, useTestDom, window } from '../../maths-editor/test-dom'
import type { Screen } from './model.svelte'
import type { AgentPorts } from './ports'
import { HIDDEN, LEFT_OUT, NO_END_UPDATE, NOT_PRIVATE, PRIVATE_UPDATE, READ_AGAIN, UPDATE_SERVER } from './wording'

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
		/** A server from before 0.5: it knows no access without an end, no chats and no count of requests. */
		before05: false,
		/** The server gives an access files marked Private, and says so with its list; older ones do neither. */
		privateToo: false,
		/** It says so, and refuses all the same (it was put back to an older version meanwhile). */
		refusesPrivate: false,
		/** The answer to a change gets lost, once it's made or before; and whether the list can't be asked for after that. */
		loses: null as null | 'after' | 'before',
		unreachable: false,
		/** A server that doesn't know hidden folders can be given: it drops them. */
		beforeHidden: false,
		chats: [] as AgentChat[],
		machines: [] as AgentMachine[],
		timesUsed: 0,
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
			requestsToday: 0,
			hidden: [],
			hiddenExact: false,
			...more
		}
		if (state.before05) delete agent.requestsToday
		if (state.before05 || state.beforeHidden) delete agent.hidden, delete agent.hiddenExact
		agents.push(agent)
		return agent
	}
	/** As a server from before 0.5: no end is no answer it knows. */
	const checkEnd = (days: number | null | undefined) => {
		if (state.before05 && days === null) throw new SyncError('bad-request', 400)
	}
	const checkPrivate = (wanted: boolean | undefined) => {
		if (wanted && (!state.privateToo || state.refusesPrivate)) throw new SyncError('no-private', 400)
	}
	const api = {
		create: async (req: AgentCreateInput) => {
			calls.push('create')
			state.created.push(req)
			checkPrivate(req.includePrivate)
			checkEnd(req.days)
			return { agent: add({ name: req.name, folders: req.folders, includePrivate: req.includePrivate ?? false, expires: req.days ? NOW + req.days * DAY : NO_END, hidden: req.hidden ?? [], hiddenExact: req.hiddenExact ?? false }), key: KEY }
		},
		edit: async (id: string, req: AgentEditRequest) => {
			calls.push(`edit ${id}`)
			state.edited.push(req)
			checkPrivate(req.includePrivate)
			checkEnd(req.days)
			const agent = agents.find((a) => a.agentId === id)!
			if (state.loses === 'before') throw new SyncError('network')
			if (req.includePrivate !== undefined) agent.includePrivate = req.includePrivate
			if (state.loses) throw new SyncError('network')
			return agent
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
		changes: async (_: string, before?: number, chat?: string) => {
			if (chat !== undefined) calls.push(`changes of "${chat}"`)
			const page = before === undefined ? state.changes : state.pages.get(before)!
			// As the server: only that chat's, or only those nobody can say it of; one from before 0.5 doesn't look at it.
			return chat === undefined || state.before05 ? page : { ...page, changes: page.changes.filter((c) => (chat ? c.by?.some((b) => b.chats.includes(chat)) : !c.by)) }
		},
		use: async () => {
			state.timesUsed++
			if (state.before05) throw new SyncError('not-found')
			return structuredClone({ chats: state.chats, machines: state.machines, unknown: state.changes.changes.filter((c) => !c.by).length })
		},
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
			if (state.unreachable) throw new SyncError('network')
			return structuredClone(agents)
		},
		privateToo: () => state.privateToo,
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
	runes = await compileRunes(import.meta.dir, ['use', 'model'])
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
	test('the whole vault by one press: read and edit, without an end, and its instruction is there to copy, with what it never includes', async () => {
		w.add({ name: 'AI' })
		await openAgents()
		await press('Whole vault')
		expect(w.state.created).toEqual([{ name: 'AI 2', color: expect.any(String) as unknown as string, folders: [{ path: '', level: 'edit' }], includePrivate: false, days: null }])
		expect(text()).toContain('AI 2 is ready')
		expect(text()).toContain('A password in any other note or file is included.')
		expect(text()).toContain('can be copied only now')
		await press('Copy instruction')
		expect(w.copied[0]).toContain(KEY)
		// Pressed once, made once, also when the window is told of it (mutant: making it with each load).
		w.tell()
		await settle(20)
		expect(w.state.created).toHaveLength(1)
	})

	test('a double click makes one, and stays at making it until its key is there', async () => {
		await openAgents()
		const whole = button('Whole vault')!
		whole.click()
		whole.click()
		await settle(30)
		expect(w.state.created).toHaveLength(1)
		expect(text()).toContain('AI is ready')
	})

	/** A window closed while its access is being made. */
	const closedMeanwhile = async () => {
		const create = w.ports.api.create
		let answer = () => {}
		w.ports.api.create = async (req) => {
			await new Promise<void>((done) => (answer = done))
			return create(req)
		}
		await openAgents({ at: 'whole' })
		expect(text()).toContain('Making it…')
		unmount()
		unmount = () => {}
		answer()
		await settle(30)
	}

	test('closed before its key was shown, it is ended: nobody has that key (mutant: leaving it)', async () => {
		await closedMeanwhile()
		expect(w.calls).toEqual(['create', 'end agent0001'])
		expect(w.notices).toEqual([])
	})

	test('and where that fails, the person is told it is there', async () => {
		w.ports.api.end = async () => {
			throw new SyncError('network')
		}
		await closedMeanwhile()
		expect(w.notices).toEqual([expect.stringContaining('“AI” was made, but its key was never shown') as unknown as string])
		expect(w.notices[0]).not.toContain('kkkk')
	})

	test('the keyboard goes along to each new screen, and stays where it is when there is news', async () => {
		w.add()
		await openAgents()
		const at = () => document.activeElement!.textContent!.trim()
		await press('Open')
		expect(at()).toBe('Claude')
		await press('Change it')
		expect(at()).toBe('Change Claude')
		target.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.focus()
		w.tell()
		await settle(20)
		expect(document.activeElement!.getAttribute('aria-label')).toBe('Name')
		await press('Cancel')
		await press('Back to the list')
		expect(document.activeElement!.getAttribute('aria-label')).toBe('AI access')
		await press('Whole vault')
		expect(at()).toBe('AI is ready')
	})

	test('the same from the settings, whose press opens the window', async () => {
		await openAgents({ at: 'whole' })
		expect(w.state.created).toHaveLength(1)
		expect(text()).toContain('AI is ready')
	})

	test('a server too old for no end says so, makes nothing, and leaves the form to choose one (mutant: 30 days without a word)', async () => {
		w.state.before05 = true
		await openAgents()
		await press('Whole vault')
		expect(w.notices).toEqual([`AI access: ${NO_END_UPDATE}`])
		expect(w.state.created).toHaveLength(1)
		expect(button('Copy instruction')).toBeUndefined()
		expect(target.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe('AI')
		// Why stays beside the choice, a second press too, for as long as it's "Never" (mutant: only the notice, which goes by itself).
		expect(text()).toContain(NO_END_UPDATE)
		await press('Give access')
		expect(text()).toContain(NO_END_UPDATE)
		await set('select[aria-label="When it ends"]', '30', 'change')
		expect(text()).not.toContain(NO_END_UPDATE)
		await press('Give access')
		expect(w.state.created[2]).toMatchObject({ folders: [{ path: '', level: 'edit' }], days: 30 })
		expect(text()).toContain('AI is ready')
	})

	test('another refusal goes back to the list, and leaves nothing half made', async () => {
		w.ports.api.create = async () => {
			throw new SyncError('network')
		}
		await openAgents()
		await press('Whole vault')
		expect(w.notices).toHaveLength(1)
		expect(w.notices[0]).not.toContain('needs an update')
		expect(button('Whole vault')).toBeDefined()
	})

	test('proposing changes to a folder: one choice, sent as the two rights it is', async () => {
		await openAgents({ at: 'form', id: null })
		await set('input[aria-label="Name"]', 'Claude')
		await set('select[aria-label="What chats may do in Site"]', 'propose', 'change')
		expect(text()).toContain('Chats can read Site and propose changes')
		// Inside it, "Read only" would change nothing.
		await press('Open folder')
		const docs = target.querySelector<HTMLSelectElement>('select[aria-label="What chats may do in Site/Docs"]')!
		expect(docs.value).toBe('propose')
		expect([...docs.options].filter((o) => o.disabled).map((o) => o.value)).toEqual(['read'])
		expect(text()).toContain("you can't choose “Read only”")
		await press('Give access')
		expect(w.state.created[0].folders).toEqual([
			{ path: 'Site', level: 'read' },
			{ path: 'Site/Lanes', level: 'edit' }
		])
	})

	test('one made before with those two rights opens with that choice, and saving it as it was sends nothing', async () => {
		w.add({ folders: [{ path: 'Site', level: 'read' }, { path: 'Site/Lanes', level: 'edit' }] })
		await openAgents({ at: 'form', id: 'agent0001' })
		expect(target.querySelector<HTMLSelectElement>('select[aria-label="What chats may do in Site"]')!.value).toBe('propose')
		await press('Save')
		expect(w.state.edited).toEqual([])
	})

	test('a new folder starts where the person is, and the keyboard goes to its row', async () => {
		await openAgents({ at: 'form', id: null })
		;[...target.querySelectorAll<HTMLElement>('[role="treeitem"]')][2].focus()
		await settle(10)
		await press('New folder…')
		const input = target.querySelector<HTMLInputElement>('input[aria-label="New folder"]')!
		expect(input.value).toBe('Site/')
		expect(document.activeElement).toBe(input as unknown as Element)
		await set('input[aria-label="New folder"]', 'Site/.git')
		await press('Add')
		expect(w.notices[0]).toContain('never given to an agent')
		await set('input[aria-label="New folder"]', 'Site/Drafts')
		await press('Add')
		expect(document.activeElement!.textContent).toContain('Drafts')
		expect(document.activeElement!.textContent).toContain('not in the vault yet')
		expect(target.querySelector('input[aria-label="New folder"]')).toBeNull()
	})

	test('the Enter on "New folder…" adds none while it is held, though the field starts with the folder above', async () => {
		await openAgents({ at: 'form', id: null })
		;[...target.querySelectorAll<HTMLElement>('[role="treeitem"]')][2].focus()
		await settle(10)
		await press('New folder…')
		const enter = async (repeat: boolean) => {
			document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }) as unknown as Event)
			await settle(10)
		}
		await enter(true)
		expect(target.querySelector<HTMLInputElement>('input[aria-label="New folder"]')?.value).toBe('Site/')
		expect(text()).not.toContain('Chats can read and edit')
		await set('input[aria-label="New folder"]', 'Site/Drafts')
		await enter(false)
		expect(text()).toContain('Chats can read and edit Site/Drafts')
	})

	test('in the fields for a folder, the Enter that takes a word of an input method adds none, nor does a held one', async () => {
		await openAgents({ at: 'form', id: null })
		await press('New folder…')
		for (const [field, typed] of [['New folder', '旅行'], ['Hidden folder', '.旅行']]) {
			await set(`input[aria-label="${field}"]`, typed)
			const input = target.querySelector<HTMLInputElement>(`input[aria-label="${field}"]`)!
			const enter = async (more: { isComposing?: boolean; repeat?: boolean }) => {
				input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...more }) as unknown as Event)
				await settle(10)
			}
			await enter({ isComposing: true })
			await enter({ repeat: true })
			expect(input.value).toBe(typed)
			await enter({})
			expect(input.isConnected && input.value).toBeFalsy()
		}
	})

	test('a name, a folder to read and a new one to edit; the server gets just that, and no end', async () => {
		await openAgents({ at: 'form', id: null })
		expect(button('Give access')!.disabled).toBe(true)
		await set('input[aria-label="Name"]', 'Claude')
		expect(text()).toContain('Choose at least one folder')
		await set('select[aria-label="What chats may do in Site"]', 'read', 'change')
		await press('New folder…')
		await set('input[aria-label="New folder"]', 'Site/Agents/Claude')
		await press('Add')
		expect(text()).toContain('Chats can read and edit Site/Agents/Claude. They can only read the rest of Site.')
		const end = target.querySelector<HTMLSelectElement>('select[aria-label="When it ends"]')!
		expect([end.value, end.options[0].textContent]).toEqual(['never', 'Never'])
		await press('Give access')
		expect(w.state.created).toHaveLength(1)
		expect(w.state.created[0]).toMatchObject({
			name: 'Claude',
			folders: [
				{ path: 'Site', level: 'read' },
				{ path: 'Site/Agents/Claude', level: 'edit' }
			],
			includePrivate: false,
			days: null
		})
	})

	test('a hidden folder by its name: off until it is added, said in one sentence, and in the instruction', async () => {
		await openAgents({ at: 'form', id: null })
		await set('input[aria-label="Name"]', 'Claude')
		await set('select[aria-label="What chats may do in Site"]', 'edit', 'change')
		expect(text()).not.toContain(HIDDEN.inside)
		// To be read before one is added.
		expect(text()).toContain("such as .claude and .vscode, by themselves. Add those only for chats you'd let run commands on your computer, and on those of people you share the folder with.")
		await set('input[aria-label="Hidden folder"]', '.git')
		await press('Add hidden folder')
		expect(w.notices[0]).toContain('never given')
		// Typed and not added, it isn't left out without a word.
		await set('input[aria-label="Hidden folder"]', '.scratch')
		expect(button('Give access')!.disabled).toBe(true)
		expect(text()).toContain(HIDDEN.notAdded)
		await press('Add hidden folder')
		expect(text()).toContain('Every .scratch in its folders')
		expect(text()).toContain('Chats get everything in them, except login files known by their name (.env, *.pem…) and the settings of Obsidian and Git.')
		target.querySelector<HTMLInputElement>('[aria-label="Keep files in hidden folders exactly as written"]')!.click()
		await settle(10)
		await press('Give access')
		expect(w.state.created[0]).toMatchObject({ folders: [{ path: 'Site', level: 'edit' }], hidden: ['.scratch'], hiddenExact: true })
		await press('Copy instruction')
		expect(w.copied[0]).toContain('except any `.scratch` in these folders')
		expect(w.notices).toHaveLength(2)
	})

	test('one by its place gets a level in the list, and taking it back takes that along', async () => {
		w.add({ folders: [{ path: 'Site', level: 'read' }], hidden: ['.x'] })
		await openAgents({ at: 'form', id: 'agent0001' })
		await set('input[aria-label="Hidden folder"]', 'Site/.scratch')
		await press('Add hidden folder')
		await set('select[aria-label="What chats may do in Site/.scratch"]', 'edit', 'change')
		await press('Save')
		expect(w.state.edited).toEqual([{ folders: [{ path: 'Site', level: 'read' }, { path: 'Site/.scratch', level: 'edit' }], hidden: ['.x', 'Site/.scratch'] }])

		unmount()
		w = world()
		w.add({ folders: [{ path: 'Site', level: 'read' }, { path: 'Site/.scratch', level: 'edit' }], hidden: ['Site/.scratch'], hiddenExact: true })
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(text()).toContain('Site/.scratch: a hidden folder, files kept exactly')
		await press('Change it')
		await press('Remove Site/.scratch')
		await press('Save')
		expect(w.state.edited).toEqual([{ folders: [{ path: 'Site', level: 'read' }], hidden: [], hiddenExact: false }])
	})

	test('a server from before hidden folders: said in the form, or once it dropped one', async () => {
		w.state.beforeHidden = true
		await openAgents({ at: 'form', id: null })
		await set('input[aria-label="Name"]', 'Claude')
		await set('select[aria-label="What chats may do in Site"]', 'edit', 'change')
		await set('input[aria-label="Hidden folder"]', '.scratch')
		await press('Add hidden folder')
		await press('Give access')
		expect(w.notices).toEqual([`AI access: ${HIDDEN.dropped}`])
		expect(text()).toContain('Claude is ready')

		unmount()
		await openAgents({ at: 'form', id: 'agent0001' })
		expect(target.querySelector('input[aria-label="Hidden folder"]')).toBeNull()
		expect(text()).toContain(UPDATE_SERVER)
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
		await set('select[aria-label="What chats may do in the whole vault"]', 'edit', 'change')
		await set('select[aria-label="What chats may do in Diary"]', 'hidden', 'change')
		expect(text()).toContain("Chats can read and edit the whole vault. They can't see Diary.")
		expect(text()).toContain("leave out what it doesn't need")
	})

	test('changing one sends only what changed; saving it as it was sends nothing', async () => {
		w.add()
		await openAgents({ at: 'form', id: 'agent0001' })
		await press('Save')
		expect(w.calls.filter((c) => c.startsWith('edit'))).toEqual([])
		await press('Change it')
		await set('select[aria-label="When it ends"]', '90', 'change')
		await press('Save')
		await press('Change it')
		await set('select[aria-label="When it ends"]', 'never', 'change')
		await press('Save')
		expect(w.state.edited).toEqual([{ days: 90 }, { days: null }])
	})

	test('one made before keeps the end it has, unless another is chosen; one without an end says "Never"', async () => {
		w.add()
		w.add({ agentId: 'agent0002', expires: NO_END })
		const choices = () => [...target.querySelectorAll<HTMLOptionElement>('select[aria-label="When it ends"] option')].map((o) => o.textContent)
		await openAgents({ at: 'form', id: 'agent0001' })
		expect(choices().slice(0, 2)).toEqual(['As it is (in 30 days)', 'Never'])
		expect(target.querySelector<HTMLSelectElement>('select[aria-label="When it ends"]')!.value).toBe('as-it-was')
		unmount()
		await openAgents({ at: 'form', id: 'agent0002' })
		expect(choices()[0]).toBe('Never')
		await press('Save')
		expect(w.state.edited).toEqual([])
	})

	test('no end for one made before, on a server too old for it: said, and it stays as it was', async () => {
		w.state.before05 = true
		w.add()
		await openAgents({ at: 'form', id: 'agent0001' })
		await set('select[aria-label="When it ends"]', 'never', 'change')
		await press('Save')
		expect(w.notices).toEqual([`AI access: ${NO_END_UPDATE}`])
		expect(button('Save')).toBeDefined()
	})
})

describe('the key', () => {
	const makeOne = async () => {
		w.add()
		await openAgents({ at: 'agent', id: 'agent0001' })
		// What the press costs is said beside it.
		expect(text()).toContain('signs out every chat and computer')
		await press('New key')
	}

	test('is asked about first, then copied in the instruction, or left out of it', async () => {
		await makeOne()
		expect(w.asked[0]).toContain('The old key of Claude stops working at once')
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

describe('files marked Private', () => {
	const INCLUDED = 'files you marked Private, with any passwords or other secrets in them.'
	const OLD = 'notes you marked Private, and login files'
	/** All that keeps a file from an access that has them. */
	const STAYS_OUT = 'What still keeps a file from it: a folder you leave out, a hidden folder such as .obsidian, and a name known for logins'
	const oldServer = () => (w.state.privateToo = false)
	beforeEach(() => void (w.state.privateToo = true))

	test('a new access has them from the start, and it is said before and after, with what still stays out', async () => {
		await openAgents()
		for (const said of [INCLUDED, 'The computer the AI works on then holds them, and the company that runs the AI gets what a chat reads.', 'they see, also when it copies from a Private one', "Other people still don't see them", 'From then on, new files it makes in a shared folder wait for you to share them', STAYS_OUT]) expect(text()).toContain(said)
		await press('Choose folders…')
		expect(text()).toContain(INCLUDED)
		expect(text()).toContain(STAYS_OUT)
		expect(target.querySelector('[aria-label*="Private"]')).toBeNull()
		await set('input[aria-label="Name"]', 'Claude')
		await set('select[aria-label="What chats may do in Site"]', 'edit', 'change')
		await press('Give access')
		await press('Done')
		expect(text()).toContain(INCLUDED)
		expect(button(NOT_PRIVATE.button)).toBeUndefined()
		await press('Back to the list')
		await press('Whole vault')
		expect(text()).toContain(INCLUDED)
		expect(w.state.created.map((req) => req.includePrivate)).toEqual([true, true])
		expect(text()).not.toContain(OLD)
	})

	test('one from before stays as it is until its person presses, once: then the sentence is the new one (mutant: giving them with any other change)', async () => {
		w.add()
		w.state.leftOut = true
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(text()).toContain(NOT_PRIVATE.name)
		expect(text()).toContain('also notes with passwords or other secrets in them')
		expect(text()).toContain(STAYS_OUT)
		expect(text()).not.toContain(INCLUDED)
		await press('Change it')
		expect(text()).toContain(OLD)
		expect(text()).not.toContain(INCLUDED)
		await set('input[aria-label="Name"]', 'Site')
		await press('Save')
		expect(w.state.edited).toEqual([{ name: 'Site' }])

		expect(text()).toContain(LEFT_OUT)
		await press(NOT_PRIVATE.button)
		// Those that were left out come with them.
		expect(text()).not.toContain(LEFT_OUT)
		expect(w.state.edited.slice(1)).toEqual([{ includePrivate: true }])
		expect(w.notices).toEqual([expect.stringContaining('now gets files you marked Private') as unknown as string])
		expect(text()).toContain(INCLUDED)
		expect(text()).not.toContain(NOT_PRIVATE.name)
		expect(button(NOT_PRIVATE.button)).toBeUndefined()
	})

	test('the answer to the press got lost: what the access has by the server is said, or that nobody can say', async () => {
		w.add()
		await openAgents({ at: 'agent', id: 'agent0001' })
		w.state.loses = 'before'
		await press(NOT_PRIVATE.button)
		expect(w.notices).toHaveLength(1)
		expect(w.notices[0]).not.toContain('Private')
		expect(button(NOT_PRIVATE.button)).toBeDefined()

		w.state.loses = 'after'
		w.state.unreachable = true
		await press(NOT_PRIVATE.button)
		expect(w.notices[1]).toStartWith('Nobody can say yet whether “Claude” gets files you marked Private')
		w.state.unreachable = false
		await press(NOT_PRIVATE.button)
		expect(w.notices[2]).toBe('“Claude” now gets files you marked Private.')
		expect(text()).toContain(INCLUDED)
	})

	test('the notice and the page go by the answer, also when the list can not be fetched after it', async () => {
		w.add()
		await openAgents({ at: 'agent', id: 'agent0001' })
		w.state.unreachable = true
		await press(NOT_PRIVATE.button)
		expect(w.notices).toEqual(['“Claude” now gets files you marked Private.'])
		expect(text()).toContain(INCLUDED)
	})

	test('an access that would have other files than stood beside "Whole vault" is not made: its person reads it again first', async () => {
		oldServer()
		await openAgents()
		expect(text()).toContain(OLD)
		// Updated meanwhile; the page hears it with the next list.
		w.state.privateToo = true
		unmount()
		await openAgents({ at: 'whole', privateToo: false })
		expect(w.state.created).toEqual([])
		expect(w.notices).toEqual([`AI access: ${READ_AGAIN}`])
		expect(text()).toContain(INCLUDED)
		expect(target.querySelector<HTMLSelectElement>('select[aria-label="What chats may do in the whole vault"]')!.value).toBe('edit')
		await press('Give access')
		expect(w.state.created.map((req) => [req.includePrivate, req.folders])).toEqual([[true, [{ path: '', level: 'edit' }]]])
	})

	test('the list says once that some are waiting for it, not of ended ones, and no more when none is', async () => {
		w.add()
		await openAgents()
		expect(text()).toContain("“Claude” doesn't get files you marked Private. Open it to change that.")
		w.add({ agentId: 'agent0002', name: 'Second' })
		w.add({ agentId: 'agent0003', name: 'Has them', includePrivate: true })
		w.add({ agentId: 'agent0004', name: 'Over', ended: NOW })
		w.add({ agentId: 'agent0005', name: 'Run out', expires: NOW - 1 })
		w.add({ agentId: 'agent0006', name: 'Hers', personId: 'b' })
		await press('Refresh')
		expect(text().match(/n't get files you marked Private/g)).toHaveLength(1)
		expect(text()).toContain("2 accesses don't get files you marked Private. Open each to change that.")
		for (const id of ['agent0001', 'agent0002']) await w.ports.api.edit(id, { includePrivate: true })
		await press('Refresh')
		expect(text()).not.toContain("n't get files you marked Private")
	})

	test('an ended one offers nothing', async () => {
		w.add({ ended: NOW })
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(button(NOT_PRIVATE.button)).toBeUndefined()
	})

	test('an older server: the old sentence everywhere, nothing asked for and nothing to press', async () => {
		oldServer()
		w.add()
		await openAgents()
		expect(text()).toContain(OLD)
		expect(text()).not.toContain('Open it to change that')
		await press('Open')
		expect(text()).toContain(NOT_PRIVATE.never)
		expect(button(NOT_PRIVATE.button)).toBeUndefined()
		await press('Back to the list')
		await press('Whole vault')
		expect(w.state.created.map((req) => req.includePrivate)).toEqual([false])
		expect(text()).toContain(OLD)
		expect(text()).not.toContain(INCLUDED)
		expect(w.notices).toEqual([])
	})

	test('one that refuses all the same: the access is made without them, and that is what is said', async () => {
		w.state.refusesPrivate = true
		await openAgents()
		await press('Whole vault')
		expect(w.state.created.map((req) => req.includePrivate)).toEqual([true, false])
		expect(w.notices).toEqual([`AI access: ${PRIVATE_UPDATE}`])
		expect(text()).toContain('AI is ready')
		expect(text()).toContain(OLD)
		expect(text()).not.toContain(INCLUDED)
		await press('Done')
		await press(NOT_PRIVATE.button)
		expect(w.notices).toHaveLength(2)
		expect(w.notices[1]).toBe(w.notices[0])
		expect(text()).not.toContain(INCLUDED)
	})
})

describe('what was made', () => {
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

	const chat = (id: string, more: Partial<AgentChat> = {}): AgentChat => ({ id, kind: 'chat', deviceId: 'm1', machine: 'cloud-1', first: NOW - DAY, last: NOW - 60_000, files: 1, unseen: 0, ...more })
	const by = (...chats: string[]) => ({ chats, action: 'changed' as const, last: NOW - 1000 })
	/** The rows under one chat, once it's opened. */
	const listOf = (title: string) => [...target.querySelectorAll(`[aria-label="Changed by ${title}"] li`)].map((li) => li.textContent!.replace(/\s+/g, ' ').trim())

	test('per chat and all together: a file two chats changed is under both, and one of two is said to be that', async () => {
		w.add()
		w.state.chats = [chat('aaaaaaaa-1', { name: 'Header', files: 2 }), chat('bbbbbbbb-2', { files: 3 })]
		w.state.changes = { seen: 0, changes: [change(1, { by: [by('aaaaaaaa-1'), by('bbbbbbbb-2')] }), change(2, { by: [by('aaaaaaaa-1', 'bbbbbbbb-2')] }), change(3, { by: [by('bbbbbbbb-2')] }), change(4)] }
		await openAgents({ at: 'agent', id: 'agent0001' })
		await press('Show what Header changed')
		await press('Show what A chat without a name changed')
		expect(w.calls.filter((c) => c.startsWith('changes of'))).toEqual(['changes of "aaaaaaaa-1"', 'changes of "bbbbbbbb-2"'])
		expect(listOf('Header')).toHaveLength(2)
		expect(listOf('Header')[0]).toContain('also changed by chat bbbbbbbb')
		expect(listOf('Header')[1]).toContain("this chat or chat bbbbbbbb: it isn't known which")
		expect(listOf('A chat without a name')).toHaveLength(3)
		const together = [...target.querySelectorAll('.oxidian-agent-files')].at(-1)!
		expect(together.querySelectorAll('li')).toHaveLength(4)
		expect(together.textContent).toContain('by Header (aaaaaaaa) and chat bbbbbbbb')
		expect(together.textContent).toContain('by one of these chats: Header (aaaaaaaa) or chat bbbbbbbb')
		// What nobody can say is a row of its own.
		expect(text()).toContain('Not known which chat')
		await press('Show the files nobody can say the chat of')
		expect(w.calls.at(-1)).toBe('changes of ""')
		expect([...target.querySelectorAll('[aria-label="Files nobody can say the chat of"] li')]).toHaveLength(1)
		await press('Hide what Header changed')
		expect(listOf('Header')).toEqual([])
	})

	test('who uses it is asked as its page opens and on Refresh, never on news (mutant: with each change)', async () => {
		w.add()
		await openAgents({ at: 'agent', id: 'agent0001' })
		for (let i = 0; i < 3; i++) {
			w.tell()
			await settle(10)
		}
		expect(w.state.timesUsed).toBe(1)
		expect(text()).toContain('No chat has used it yet.')
		w.state.chats = [chat('aaaaaaaa-1', { name: 'Header' })]
		w.state.changes = { seen: 0, changes: [change(1, { by: [by('aaaaaaaa-1')] })] }
		await press('Refresh')
		expect(w.state.timesUsed).toBe(2)
		await press('Show what Header changed')
		w.state.changes.changes.push(change(2, { by: [by('aaaaaaaa-1')] }))
		// What was opened is looked at again with it.
		await press('Refresh')
		expect(listOf('Header')).toHaveLength(2)
	})

	test('chats and computers not there for a week are folded, and many chats are a few rows first', async () => {
		const machine = (n: number, lastSeen: number): AgentMachine => ({ deviceId: `m${n}`, name: `cloud-${n}`, created: NOW - 20 * DAY, lastSeen })
		w.state.machines = [machine(1, NOW), machine(2, NOW - 8 * DAY), machine(3, NOW - 9 * DAY)]
		// The list itself has only the latest few.
		w.add({ machines: [w.state.machines[0]], requestsToday: 1204 })
		w.state.chats = [...Array.from({ length: 9 }, (_, i) => chat(`chat${i}`)), chat('old', { name: 'Old one', last: NOW - 8 * DAY })]
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(text()).toContain('Requests today: 1,204')
		const folds = [...target.querySelectorAll('details')].filter((d) => d.textContent!.includes('Not there for a week'))
		expect(folds.map((d) => d.querySelector('summary')!.textContent)).toEqual(['Not there for a week (1)', 'Not there for a week (2)'])
		expect(folds.every((d) => !d.open)).toBe(true)
		expect(folds[0].textContent).toContain('Old one')
		expect(folds[1].textContent).toContain('cloud-3')
		expect(folds[1].textContent).not.toContain('cloud-1')
		const rows = () => target.querySelectorAll('.oxidian-agent-id').length
		expect(rows()).toBe(7)
		await press('Show all 9')
		expect(rows()).toBe(10)
	})

	test('a server from before 0.5: what was made, its computers and lanes as ever, and not a word of what it does not know', async () => {
		w.state.before05 = true
		w.add({ machines: [{ deviceId: 'm1', name: 'cloud-1', created: NOW, lastSeen: NOW }], unseen: 1 })
		w.state.changes = { seen: 0, changes: [change(1)] }
		await openAgents()
		await press('See 1 file')
		expect(text()).toContain('What was made since you last looked')
		expect(text()).toContain('n1.md')
		expect(text()).toContain('cloud-1')
		for (const word of ['Chats that use it', 'Requests today', 'Not known', 'All together', 'undefined', 'NaN']) expect(text()).not.toContain(word)
		expect(target.querySelector('.oxidian-agent-error')).toBeNull()
		expect(w.notices).toEqual([])
	})

	test('used by a computer that named no chat: not "no chat has used it" (mutant: going by the chats alone)', async () => {
		w.add()
		w.state.machines = [{ deviceId: 'm1', name: 'cloud-1', created: NOW, lastSeen: NOW }]
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(text()).toContain('It was used, but no chat has said which one it is.')
		expect(text()).not.toContain('No chat has used it yet')
	})

	test('ended, its computers are forgotten: not said to be unused', async () => {
		w.add({ ended: NOW - DAY })
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(text()).toContain('Signed out when it ended.')
		for (const unused of ['No chat has used it yet', 'None has joined']) expect(text()).not.toContain(unused)
	})

	test('a server from before 0.5 that makes it wait: until when, on its page', async () => {
		w.state.before05 = true
		w.add({ limitedUntil: NOW + 60_000 } as Partial<Agent>)
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(text()).toContain('It has to wait')
		expect(text()).toContain('It goes on by itself at')
	})

	test('chats that cannot be fetched say so, and the rest of the page stays', async () => {
		w.add()
		w.state.changes = { seen: 0, changes: [change(1)] }
		w.ports.api.use = async () => {
			throw new SyncError('network')
		}
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(target.querySelector('.oxidian-agent-error')).not.toBeNull()
		expect(text()).not.toContain('No chat has used it yet')
		expect(text()).toContain('n1.md')
	})

	test("a chat's name, its id and its computer are text, on one line and cut", async () => {
		w.add()
		w.state.chats = [chat('aaaaaaaa-1', { name: `<img src=x onerror=alert(1)>\n${'y'.repeat(300)}`, machine: '<b>pc</b>\u202e' })]
		await openAgents({ at: 'agent', id: 'agent0001' })
		expect(target.querySelector('img, b')).toBeNull()
		const name = [...target.querySelectorAll('.setting-item-name')].map((n) => n.textContent!.trim()).find((n) => n.startsWith('<img'))!
		expect(name.length).toBeLessThan(80)
		expect(target.textContent).toContain('on <b>pc</b> ·')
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
		expect(text()).toContain('Your server needs an update for this')
		expect(button('Whole vault')).toBeUndefined()
		expect(button('Choose folders…')).toBeUndefined()
		expect(button('Look at lanes')).toBeUndefined()
	})

	test("another person's access offers End alone, and ending asks first", async () => {
		w.add()
		w.add({ agentId: 'agent0002', personId: 'b', name: 'Codex', folders: [] })
		await openAgents()
		expect(text()).toContain('Given by Basia')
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
		// What a yes means is in the question.
		expect(w.asked[0]).toContain('for an hour nothing stops them')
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

	test('a lane says which chat opened it, once the server keeps that', async () => {
		await openLanes()
		expect(text()).toContain('by an agent with “Claude”')
		unmount()
		w.state.lanes = [{ ...lane, chats: [{ id: '4f3c2a1b-1', name: 'Header' }] }]
		await openLanes()
		expect(text()).toContain('by Header (4f3c2a1b), with “Claude”')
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
