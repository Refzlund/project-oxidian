/*
	──────────────────────────────
	   The agent screens' state
	──────────────────────────────
	The list of agents, one agent and what it made, the form that makes or changes one, and the key once it's made.
	Obsidian and the server stay behind `AgentPorts`, so this runs in tests without either.

	→ KEY: the workspace key is in `made` and nowhere else: not in a setting, a notice, an error or the console. Leaving the
	  key's screen or closing the window drops it, and nothing can show it again.
	→ What an agent made counts as looked at once its list has been shown, up to the newest change shown, never "now": a
	  change that arrives while the person reads stays new.
*/

import { SvelteSet } from 'svelte/reactivity'
import { AGENT_COLORS, agentInstruction, LIMITS, parseWorkspaceKey, parseWorkspaceLink, workspaceLink, type Agent, type AgentChange, type AgentFolder, type AgentLogEntry, type AgentEditRequest, type Level, type PersonId } from '@oxidian/protocol'
import { above, allFolders, chooseLevel, folderRows, foldersProblem, typedFolder, type FolderRow } from './folders'
import type { AgentPorts } from './ports'
import { DELETES_HELD, endConfirm, errorText, isOldServer, nameProblem, newKeyConfirm, UPDATE_SERVER } from './wording'

/** Which screen is shown. */
export type Screen = { at: 'list' } | { at: 'agent'; id: string } | { at: 'form'; id: string | null } | { at: 'key' }

/** The agents window, and the list in settings. */
export class AgentsModel {
	agents = $state<Agent[]>([])
	/** False: the server is from before agents. Null: not known yet. */
	supported = $state<boolean | null>(null)
	error = $state<string | null>(null)
	busy = $state(false)
	now = $state(0)
	people = $state<ReadonlyMap<PersonId, string>>(new Map())
	screen = $state<Screen>({ at: 'list' })

	/** The key just made, and whose it is: the only place it's held. */
	made = $state.raw<{ agent: Agent; key: string } | null>(null)

	readonly mine: Agent[] = $derived(this.agents.filter((a) => a.personId === this.ports.me))
	readonly working: Agent[] = $derived(this.mine.filter((a) => a.ended === null))
	readonly over: Agent[] = $derived(this.mine.filter((a) => a.ended !== null))
	/** Other people's, for an admin, less the ended ones: there is nothing to do about those. */
	readonly others: Agent[] = $derived(this.agents.filter((a) => a.personId !== this.ports.me && a.ended === null && a.expires > this.now))
	/** The agent the screen is about. */
	readonly agent: Agent | null = $derived.by(() => {
		const { screen } = this
		return screen.at === 'agent' || (screen.at === 'form' && screen.id) ? (this.mine.find((a) => a.agentId === screen.id) ?? null) : null
	})

	readonly form: AgentForm
	readonly work: AgentWorkList

	constructor(
		readonly ports: AgentPorts,
		at: Screen = { at: 'list' }
	) {
		this.now = ports.now()
		this.form = new AgentForm(ports)
		this.work = new AgentWorkList(ports)
		this.screen = at
	}

	/** Fetches the list, and what the screen shows besides it. */
	async load(): Promise<void> {
		try {
			this.agents = await this.ports.list()
			this.supported = true
			this.error = null
		} catch (e) {
			if (isOldServer(e)) this.supported = false
			this.error = isOldServer(e) ? UPDATE_SERVER : errorText(e, 'agent')
			return
		} finally {
			this.now = this.ports.now()
		}
		if (this.agents.some((a) => a.personId !== this.ports.me) && !this.people.size) this.people = await this.ports.people()
	}

	/** Opens a screen; leaving the key's drops the key. */
	async show(screen: Screen): Promise<void> {
		if (screen.at !== 'key') this.made = null
		this.screen = screen
		if (screen.at === 'form') this.form.fill(this.agent, this.agents.length)
		if (screen.at === 'agent') await this.work.open(screen.id)
	}

	/** Back to the list, fetched again: what was looked at is no longer new. */
	async back(): Promise<void> {
		await this.show({ at: 'list' })
		await this.load()
	}

	/** Starts at the screen it was made with, once: what a window does as it opens. */
	async start(): Promise<void> {
		await this.load()
		if (this.supported) await this.show(this.screen)
	}

	/** Drops everything held (the window closes). */
	close(): void {
		this.made = null
	}

	/** Looks again after the server said something changed: the list, and the open agent's files. Never touches a form. */
	async refresh(): Promise<void> {
		await this.load()
		if (this.screen.at === 'agent') await this.work.reload()
	}

	/** Makes or changes an agent as the form says; a new one's key is then on the screen. */
	async save(): Promise<void> {
		const { form } = this
		const problem = form.problem
		if (problem) return this.ports.notice(problem)
		const id = this.screen.at === 'form' ? this.screen.id : null
		await this.run(id ? 'agent' : 'new-agent', async () => {
			if (id) {
				const changes = form.changes()
				if (Object.keys(changes).length) {
					await this.ports.api.edit(id, changes)
					await this.load()
				}
				await this.show({ at: 'agent', id })
			} else {
				this.made = await this.ports.api.create({ name: form.name.trim(), color: form.color, folders: form.folders(), includePrivate: form.includePrivate, days: form.days ?? LIMITS.agentDaysDefault })
				this.screen = { at: 'key' }
				await this.load()
			}
		})
	}

	/** Replaces an agent's key, after asking. */
	async newKey(agent: Agent): Promise<void> {
		if (!(await this.ports.confirm('New key?', newKeyConfirm(agent.name), 'New key'))) return
		await this.run('agent', async () => {
			this.made = await this.ports.api.newKey(agent.agentId)
			this.screen = { at: 'key' }
			await this.load()
		})
	}

	/** Ends an agent for good, after asking. */
	async end(agent: Agent): Promise<void> {
		if (!(await this.ports.confirm(`End ${agent.name}?`, endConfirm(agent.name), 'End'))) return
		await this.run('agent', async () => {
			await this.ports.api.end(agent.agentId)
			await this.load()
			if (this.screen.at !== 'list') await this.show({ at: 'list' })
		})
	}

	/** Lets it delete again for an hour, after the server stopped it. */
	async allowDeletes(agent: Agent): Promise<void> {
		if (!(await this.ports.confirm('Allow its deletes?', DELETES_HELD, 'Allow for an hour'))) return
		await this.run('agent', async () => {
			await this.ports.api.allowDeletes(agent.agentId)
			await this.refresh()
		})
	}

	ownerOf(agent: Agent): string {
		return this.people.get(agent.personId) ?? 'someone'
	}

	// ── The key's screen ──

	/** What to paste for the agent, with the key in it or without. Empty once the key is gone. */
	instruction(withKey: boolean): string {
		if (!this.made) return ''
		const { agent, key } = this.made
		return agentInstruction({ server: this.ports.server, vault: this.ports.vault, name: agent.name, folders: agent.folders, key: withKey ? parseWorkspaceKey(key) : null })
	}

	/** Whether the agent's program will take a link to this server (it refuses to send a key over plain http). */
	get safeAddress(): boolean {
		const key = this.made && parseWorkspaceKey(this.made.key)
		return !key || parseWorkspaceLink(workspaceLink({ server: this.ports.server, vault: this.ports.vault, key })) !== null
	}

	/** Where an agent that can't run programs connects instead. Holds no key. */
	get mcpAddress(): string {
		return `${this.ports.server.replace(/\/+$/, '')}/api/vaults/${encodeURIComponent(this.ports.vault)}/mcp`
	}

	/** Copies something of the key's screen, saying which, never what it holds. */
	async copy(what: 'instruction' | 'instruction-without-key' | 'key' | 'address'): Promise<void> {
		if (!this.made) return
		const text = what === 'key' ? this.made.key : what === 'address' ? this.mcpAddress : this.instruction(what === 'instruction')
		const said = { instruction: 'Instruction copied. It has the key in it.', 'instruction-without-key': 'Instruction copied, without the key.', key: 'Key copied.', address: 'Address copied.' }[what]
		this.ports.notice((await this.ports.copy(text)) ? said : "Couldn't copy it. Select the text and copy it instead.")
	}

	/** Runs an action, its error shown as a notice rather than lost. */
	private async run(what: Parameters<typeof errorText>[1], action: () => Promise<void>): Promise<void> {
		if (this.busy) return
		this.busy = true
		try {
			await action()
		} catch (e) {
			// REPORT: shown to the person. A refusal never carries the key (`request` throws only the server's code).
			this.ports.notice(`Agents: ${errorText(e, what)}`)
		} finally {
			this.busy = false
		}
	}
}

/** The form that makes an agent, or changes one. */
export class AgentForm {
	name = $state('')
	color = $state<string>(AGENT_COLORS[0])
	/** Kept short by `chooseLevel`. */
	chosen = $state<AgentFolder[]>([])
	includePrivate = $state(false)
	/** Days from now; null: an existing agent's end date stays. */
	days = $state<number | null>(LIMITS.agentDaysDefault)
	query = $state('')
	/** A folder typed by hand. */
	typed = $state('')
	readonly open = new SvelteSet<string>()
	private inVault = $state.raw<string[]>([])
	/** The agent as it was, when changing one. */
	private was: Agent | null = null

	readonly rows: FolderRow[] = $derived(folderRows(allFolders(this.inVault, this.chosen), this.inVault, this.chosen, this.open, this.query))
	/** Why it can't be saved yet, or null. */
	readonly problem: string | null = $derived(nameProblem(this.name) ?? foldersProblem(this.chosen))

	constructor(private readonly ports: Pick<AgentPorts, 'vaultFolders' | 'notice'>) {}

	/** @param had - how many agents there are, for a colour not used yet */
	fill(agent: Agent | null, had: number): void {
		this.was = agent
		this.name = agent?.name ?? ''
		this.color = agent?.color ?? AGENT_COLORS[had % AGENT_COLORS.length]
		this.chosen = agent ? agent.folders.map((f) => ({ ...f })) : []
		this.includePrivate = agent?.includePrivate ?? false
		this.days = agent ? null : LIMITS.agentDaysDefault
		this.query = this.typed = ''
		this.inVault = this.ports.vaultFolders()
		this.open.clear()
		// What was chosen is on screen, however deep.
		for (const f of this.chosen) for (const up of above(f.path)) this.open.add(up)
	}

	choose(path: string, level: Level): void {
		this.chosen = chooseLevel(this.chosen, path, level)
	}

	toggle(path: string): void {
		if (!this.open.delete(path)) this.open.add(path)
	}

	/** Adds the folder typed by hand, to edit: that is what one that isn't there yet is for. */
	addTyped(): void {
		const folder = typedFolder(this.typed)
		if ('problem' in folder) return this.ports.notice(folder.problem)
		this.choose(folder.path, 'edit')
		for (const up of above(folder.path)) this.open.add(up)
		this.typed = this.query = ''
	}

	/** The chosen folders as the server takes them. */
	folders(): AgentFolder[] {
		return this.chosen.map((f) => ({ path: f.path, level: f.level }))
	}

	/** Only what is different from the agent as it was: anything named is written in its log and told to its computers. */
	changes(): AgentEditRequest {
		const { was } = this
		const out: AgentEditRequest = {}
		if (this.name.trim() !== was?.name) out.name = this.name.trim()
		if (this.color.toLowerCase() !== was?.color.toLowerCase()) out.color = this.color
		if (JSON.stringify(this.folders()) !== JSON.stringify(was?.folders)) out.folders = this.folders()
		if (this.includePrivate !== was?.includePrivate) out.includePrivate = this.includePrivate
		if (this.days !== null) out.days = this.days
		return out
	}
}

/** What one agent made, and what is written down about it. */
export class AgentWorkList {
	changes = $state.raw<AgentChange[]>([])
	/** When the person had last looked as this list was opened: it stays, so what is new stays marked while they read. */
	seen = $state(0)
	next = $state<number | undefined>(undefined)
	/** The agent whose folders hold files that stay out of it (`AgentChanges.leftOut`): the one last looked at, or none. */
	leftOutOf = $state<string | null>(null)
	log = $state.raw<AgentLogEntry[]>([])
	loaded = $state(false)
	error = $state<string | null>(null)
	private id = ''
	/** The newest change the server was told the person has looked at. */
	private marked = 0
	/** More than the first page was asked for. */
	private paged = false

	constructor(private readonly ports: Pick<AgentPorts, 'api'>) {}

	/** Fetches an agent's newest files and its log, then marks what is shown as looked at. */
	async open(id: string): Promise<void> {
		this.id = id
		this.changes = []
		this.log = []
		this.loaded = false
		await this.fetch(true)
	}

	/** Fetches again, what was new staying marked as new. */
	async reload(): Promise<void> {
		await this.fetch(false)
	}

	private async fetch(first: boolean): Promise<void> {
		const { id } = this
		try {
			// Whether files stay out of its folders is asked as its page opens, not each time it looks again: it costs the server a lot.
			const [page, log] = await Promise.all([first ? this.ports.api.opened(id) : this.ports.api.changes(id), this.ports.api.log(id)])
			// Another agent was opened meanwhile.
			if (id !== this.id) return
			if (first) {
				this.seen = this.marked = page.seen
				this.paged = false
			}
			// Pages the person asked for stay under a fresh first one: the list doesn't shrink while they read it.
			const fresh = new Set(page.changes.map((c) => c.fileId))
			this.changes = this.paged ? [...page.changes, ...this.changes.filter((c) => !fresh.has(c.fileId))] : page.changes
			if (!this.paged) this.next = page.next
			this.log = log
			if (first) this.leftOutOf = page.leftOut ? id : null
			this.error = null
		} catch (e) {
			if (id === this.id) this.error = errorText(e, 'agent')
			return
		} finally {
			if (id === this.id) this.loaded = true
		}
		await this.markSeen()
	}

	/** The next page. */
	async more(): Promise<void> {
		if (this.next === undefined) return
		const { id } = this
		try {
			const page = await this.ports.api.changes(id, this.next)
			if (id !== this.id) return
			this.changes = [...this.changes, ...page.changes]
			this.next = page.next
			this.paged = true
		} catch (e) {
			this.error = errorText(e, 'agent')
			return
		}
		await this.markSeen()
	}

	/** Tells the server what was shown, once nothing new is left on a page not shown yet. */
	private async markSeen(): Promise<void> {
		const newest = this.changes[0]?.last
		if (newest === undefined || newest <= this.marked) return
		if (this.next !== undefined && this.next > this.seen) return
		this.marked = newest
		// RECOVER: unmarked, these files are simply still new the next time; the list itself is right.
		await this.ports.api.seen(this.id, newest).catch((e: unknown) => console.warn('[Oxidian] Agents: could not mark an agent’s files as seen', e))
	}
}
