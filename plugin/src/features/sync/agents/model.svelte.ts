/*
	──────────────────────────────
	   The AI access screens' state
	──────────────────────────────
	The list of accesses (`Agent` in code), one of them with what was made with it, the form that makes or changes one, and
	the key once it's made. Who uses one is in `use.svelte.ts`. Obsidian and the server stay behind `AgentPorts`, so this
	runs in tests without either.

	→ KEY: the workspace key is in `made` and nowhere else: not in a setting, a notice, an error or the console. Leaving the
	  key's screen or closing the window drops it, and nothing can show it again.
	→ What was made counts as looked at once its list has been shown, up to the newest change shown, never "now": a
	  change that arrives while the person reads stays new.
*/

import { SvelteSet } from 'svelte/reactivity'
import { AGENT_COLORS, agentInstruction, hasEnd, parseWorkspaceKey, parseWorkspaceLink, workspaceLink, type Agent, type AgentChange, type AgentCreateInput, type AgentEditRequest, type AgentFolder, type AgentLogEntry, type PersonId } from '@oxidian/protocol'
import { above, allFolders, choose, folderRows, foldersProblem, typedFolder, typedHidden, withoutClosed, type FolderChoice, type FolderRow } from './folders'
import type { AgentPorts } from './ports'
import { AgentUseList } from './use.svelte'
import { cut, DELETES_HELD, endConfirm, errorText, HIDDEN, isOldServer, nameProblem, newKeyConfirm, NO_END_UPDATE, PRIVATE_UPDATE, privateGiven, READ_AGAIN, refusesNoEnd, refusesPrivate, UNSEEN_LEFT, UPDATE_SERVER, wholeName } from './wording'
import { whileWorking } from '../../../shared/held-work'

/**
 * Which screen is shown. `whole`: an access to the whole vault is being made, and its key's screen follows; `privateToo`: what was said
 * beside the button of files marked Private.
 */
export type Screen = { at: 'list' } | { at: 'agent'; id: string } | { at: 'form'; id: string | null } | { at: 'key' } | { at: 'whole'; privateToo?: boolean }

/** The AI access window, and the list in settings. */
export class AgentsModel {
	agents = $state<Agent[]>([])
	/** False: the server is from before agents. Null: not known yet. */
	supported = $state<boolean | null>(null)
	/** Whether an access here can have files its person marked Private: then a new one has them, and nothing says otherwise. */
	privateToo = $state(false)
	error = $state<string | null>(null)
	busy = $state(false)
	now = $state(0)
	people = $state<ReadonlyMap<PersonId, string>>(new Map())
	screen = $state<Screen>({ at: 'list' })

	/** The key just made, and whose it is: the only place it's held. */
	made = $state.raw<{ agent: Agent; key: string } | null>(null)

	/** What was last saved was refused, as the server is too old for no end: said beside the choice until it's saved again. */
	noEndRefused = $state(false)

	readonly mine: Agent[] = $derived(this.agents.filter((a) => a.personId === this.ports.me))
	readonly working: Agent[] = $derived(this.mine.filter((a) => a.ended === null))
	readonly over: Agent[] = $derived(this.mine.filter((a) => a.ended !== null))
	/** Those that work and don't have files marked Private, though they could: from before the server gave them. */
	readonly notPrivate: Agent[] = $derived(this.privateToo ? this.working.filter((a) => !a.includePrivate && a.expires > this.now) : [])
	/** Whether the server knows hidden folders can be given (`Agent.hidden`); null while there is no access to see it by. */
	readonly knowsHidden: boolean | null = $derived(this.mine.length ? this.mine.some((a) => a.hidden !== undefined) : null)
	/** Other people's, for an admin, less the ended ones: there is nothing to do about those. */
	readonly others: Agent[] = $derived(this.agents.filter((a) => a.personId !== this.ports.me && a.ended === null && a.expires > this.now))
	/** The access the screen is about. */
	readonly agent: Agent | null = $derived.by(() => {
		const { screen } = this
		return screen.at === 'agent' || (screen.at === 'form' && screen.id) ? (this.mine.find((a) => a.agentId === screen.id) ?? null) : null
	})

	readonly form: AgentForm
	readonly work: AgentWorkList
	readonly use: AgentUseList

	constructor(
		readonly ports: AgentPorts,
		at: Screen = { at: 'list' }
	) {
		this.now = ports.now()
		this.form = new AgentForm(ports)
		this.work = new AgentWorkList(ports)
		this.use = new AgentUseList(ports)
		this.screen = at
	}

	/** Fetches the list, and what the screen shows besides it. */
	async load(): Promise<void> {
		try {
			this.agents = await this.ports.list()
			this.supported = true
			this.privateToo = this.ports.privateToo()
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

	/** Opens a screen; leaving the key's drops the key. An access that is just being made isn't made twice. */
	async show(screen: Screen): Promise<void> {
		if (screen.at === 'whole' && this.busy) return
		if (screen.at !== 'key') this.made = null
		this.screen = screen
		this.noEndRefused = false
		if (screen.at === 'form') this.form.fill(this.agent, this.agents.length)
		if (screen.at === 'agent') await Promise.all([this.work.open(screen.id), this.use.open(screen.id)])
		if (screen.at === 'whole') await this.giveWhole(screen.privateToo ?? this.privateToo)
	}

	/**
	 * Makes an access to the whole vault, to read and edit, without an end: one press, and its key is on the screen. A server
	 * that can't leave out the end leaves the person at the form, filled in the same, to choose one; so does one that by now gives other
	 * files than the person was told.
	 */
	private async giveWhole(said: boolean): Promise<void> {
		const { form } = this
		form.fill(null, this.agents.length)
		form.name = wholeName(this.working.map((a) => a.name))
		form.choose('', 'edit')
		if (said !== this.privateToo) {
			this.screen = { at: 'form', id: null }
			return this.ports.notice(`AI access: ${READ_AGAIN}`)
		}
		await this.create()
		if (this.screen.at === 'whole') this.screen = this.noEndRefused ? { at: 'form', id: null } : { at: 'list' }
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
		// Nothing was made without a server's answer, and nothing is later, when nobody is waiting for it.
		else if (this.screen.at === 'whole') this.screen = { at: 'list' }
	}

	/** Drops everything held (the window closes). */
	close(): void {
		this.made = null
		this.closed = true
	}
	private closed = false

	/**
	 * Looks again after the server said something changed: the list, and the files of the access that's open. Never touches a
	 * form, nor who uses it (`use`), which costs the server a look at every file.
	 */
	async refresh(): Promise<void> {
		await this.load()
		if (this.screen.at === 'agent') await this.work.reload()
	}

	/** Makes or changes an access as the form says; a new one's key is then on the screen. */
	async save(): Promise<void> {
		const { form } = this
		const problem = form.problem
		if (problem) return this.ports.notice(problem)
		const id = this.screen.at === 'form' ? this.screen.id : null
		if (!id) return this.create()
		const changes = form.changes()
		await this.run(
			'agent',
			async () => {
				if (Object.keys(changes).length) {
					this.sayDropped(changes, await this.ports.api.edit(id, changes))
					await this.load()
				}
				await this.show({ at: 'agent', id })
			},
			changes.days
		)
	}

	/** Makes a new access as the form has it. */
	private async create(): Promise<void> {
		const wanted = { ...this.form.wanted(), includePrivate: this.privateToo }
		await this.run(
			'new-agent',
			async () => {
				const made = await this.make(wanted)
				if (this.closed) return this.endUnseen(made.agent)
				this.made = made
				this.screen = { at: 'key' }
				this.sayDropped(wanted, this.made.agent)
				await this.load()
			},
			wanted.days
		)
	}

	/** Asks the server for a new access: without Private files, and having said so, where it refuses only those. */
	private async make(wanted: AgentCreateInput): ReturnType<AgentPorts['api']['create']> {
		try {
			return await this.ports.api.create(wanted)
		} catch (e) {
			if (!wanted.includePrivate || !refusesPrivate(e)) throw e
			this.privateToo = false
			const made = await this.ports.api.create({ ...wanted, includePrivate: false })
			this.ports.notice(`AI access: ${PRIVATE_UPDATE}`)
			return made
		}
	}

	/** Says so when hidden folders were chosen and the server doesn't know them: it takes the rest without a word about it. */
	private sayDropped({ hidden }: Pick<AgentEditRequest, 'hidden'>, answer: Agent): void {
		if (hidden?.length && !answer.hidden) this.ports.notice(`AI access: ${HIDDEN.dropped}`)
	}

	/** Ends an access made for a window that was closed meanwhile: nobody has seen its key, and nobody can again. */
	private async endUnseen({ agentId, name }: Agent): Promise<void> {
		try {
			await this.ports.api.end(agentId)
		} catch {
			// REPORT: with what to do about it. Why it failed changes nothing about that.
			this.ports.notice(`AI access: ${UNSEEN_LEFT(cut(name))}`)
		}
	}

	/** Replaces an access's key, after asking. */
	async newKey(agent: Agent): Promise<void> {
		if (!(await this.ports.confirm('New key?', newKeyConfirm(cut(agent.name)), 'New key'))) return
		await this.run('agent', async () => {
			this.made = await this.ports.api.newKey(agent.agentId)
			this.screen = { at: 'key' }
			await this.load()
		})
	}

	/** Ends an access for good, after asking. */
	async end(agent: Agent): Promise<void> {
		const name = cut(agent.name)
		if (!(await this.ports.confirm(`End ${name}?`, endConfirm(name), 'End'))) return
		await this.run('agent', async () => {
			await this.ports.api.end(agent.agentId)
			await this.load()
			if (this.screen.at !== 'list') await this.show({ at: 'list' })
		})
	}

	/** Gives an access from before the files its person marked Private, by the one press beside what that means. */
	async givePrivate(agent: Agent): Promise<void> {
		await this.run('agent', async () => {
			let has: boolean | null
			try {
				const now = await this.ports.api.edit(agent.agentId, { includePrivate: true })
				this.agents = this.agents.map((a) => (a.agentId === now.agentId ? now : a))
				has = now.includePrivate
				await this.load()
			} catch (e) {
				// Its answer may only have got lost, and the access have them: the server is asked.
				await this.load()
				const now = this.agents.find((a) => a.agentId === agent.agentId)
				has = this.error ? null : !!now?.includePrivate
				// REPORT: `run` says why.
				if (has === false) throw e
			}
			this.ports.notice(privateGiven(agent.name, has))
		})
	}

	/** Lets files be deleted with it again for an hour, after the server stopped that. */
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

	/** What to paste for a chat, with the key in it or without. Empty once the key is gone. */
	instruction(withKey: boolean): string {
		if (!this.made) return ''
		const { agent, key } = this.made
		return agentInstruction({ server: this.ports.server, vault: this.ports.vault, name: agent.name, folders: agent.folders, hidden: agent.hidden, key: withKey ? parseWorkspaceKey(key) : null })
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

	/**
	 * Runs an action, its error shown as a notice rather than lost.
	 * @param days - the end that was asked for, when one was: a server may be too old for none
	 */
	private async run(what: Parameters<typeof errorText>[1], action: () => Promise<void>, days?: number | null): Promise<void> {
		if (this.busy) return
		this.busy = true
		this.noEndRefused = false
		try {
			await whileWorking('an AI access being changed', action)
		} catch (e) {
			// REPORT: shown to the person. A refusal never carries the key (`request` throws only the server's code).
			this.noEndRefused = refusesNoEnd(e, days)
			this.ports.notice(`AI access: ${this.noEndRefused ? NO_END_UPDATE : errorText(e, what)}`)
		} finally {
			this.busy = false
		}
	}
}

/** When an access ends, as the form has it: by itself never, after some days from now, or as it was when it's changed. */
export type FormEnd = 'as-it-was' | 'never' | number

/** The form that makes an access, or changes one. */
export class AgentForm {
	name = $state('')
	color = $state<string>(AGENT_COLORS[0])
	/** Kept short by `choose`. */
	chosen = $state<AgentFolder[]>([])
	end = $state<FormEnd>('never')
	query = $state('')
	/** The path of a new folder; null while none is being typed. */
	typed = $state<string | null>(null)
	/** The hidden folders it may use, by name or by place, and whether files there are kept exact (`AgentHidden`). */
	hidden = $state<string[]>([])
	hiddenExact = $state(false)
	/** The hidden folder being typed. */
	hiddenTyped = $state('')
	readonly open = new SvelteSet<string>()
	private inVault = $state.raw<string[]>([])
	/** The access as it was, when changing one. */
	private was: Agent | null = null

	readonly rows: FolderRow[] = $derived(folderRows(allFolders(this.inVault, this.chosen, this.hidden), this.inVault, this.chosen, this.open, this.query))
	/** Why it can't be saved yet, or null. */
	readonly problem: string | null = $derived(nameProblem(this.name) ?? foldersProblem(this.chosen) ?? (this.hiddenTyped.trim() ? HIDDEN.notAdded : null))

	constructor(private readonly ports: Pick<AgentPorts, 'vaultFolders' | 'notice'>) {}

	/** @param had - how many there are, for a colour not used yet */
	fill(agent: Agent | null, had: number): void {
		this.was = agent
		this.name = agent?.name ?? ''
		this.color = agent?.color ?? AGENT_COLORS[had % AGENT_COLORS.length]
		this.chosen = agent ? agent.folders.map((f) => ({ ...f })) : []
		this.end = agent && hasEnd(agent.expires) ? 'as-it-was' : 'never'
		this.hidden = [...(agent?.hidden ?? [])]
		this.hiddenExact = agent?.hiddenExact ?? false
		this.hiddenTyped = ''
		this.query = ''
		this.typed = null
		this.inVault = this.ports.vaultFolders()
		this.open.clear()
		// What was chosen is on screen, however deep.
		for (const path of [...this.chosen.map((f) => f.path), ...this.hidden]) for (const up of above(path)) this.open.add(up)
	}

	choose(path: string, choice: FolderChoice): void {
		this.chosen = choose(this.chosen, path, choice)
	}

	toggle(path: string): void {
		if (!this.open.delete(path)) this.open.add(path)
	}

	/** Starts a new folder, inside the one the person is at. */
	newFolder(inside: string): void {
		this.typed = inside && `${inside}/`
	}

	/**
	 * Adds the folder typed by hand, to edit: that is what one that isn't there yet is for.
	 * @returns its path, or null (having said why) when it can't be one
	 */
	addTyped(): string | null {
		const folder = typedFolder(this.typed ?? '', this.hidden)
		if ('problem' in folder) return this.ports.notice(folder.problem), null
		this.choose(folder.path, 'edit')
		for (const up of above(folder.path)) this.open.add(up)
		this.query = ''
		this.typed = null
		return folder.path
	}

	/** Adds the hidden folder that was typed; false (having said why) when it can't be given. */
	addHidden(): boolean {
		const typed = typedHidden(this.hiddenTyped, this.hidden)
		if ('problem' in typed) return this.ports.notice(typed.problem), false
		this.hidden = [...this.hidden, typed.entry]
		for (const up of above(typed.entry)) this.open.add(up)
		this.hiddenTyped = ''
		return true
	}

	/** Takes a hidden folder back, and what was chosen for it or in it in the list. */
	removeHidden(entry: string): void {
		const after = this.hidden.filter((other) => other !== entry)
		this.chosen = withoutClosed(this.chosen, this.hidden, after)
		this.hidden = after
	}

	/** Whether files there are kept exact: nothing to keep without a hidden folder. */
	private get exact(): boolean {
		return this.hiddenExact && this.hidden.length > 0
	}

	/** A new access as the server takes it. No end is said (null), never left out: an older server would give it one. */
	wanted(): Omit<AgentCreateInput, 'includePrivate'> {
		const given = this.hidden.length ? { hidden: [...this.hidden], hiddenExact: this.exact } : {}
		return { name: this.name.trim(), color: this.color, folders: this.folders(), ...given, days: typeof this.end === 'number' ? this.end : null }
	}

	/** The chosen folders as the server takes them. */
	folders(): AgentFolder[] {
		return this.chosen.map((f) => ({ path: f.path, level: f.level }))
	}

	/** Only what is different from how it was: anything named is written in its log and told to its computers. */
	changes(): AgentEditRequest {
		const { was } = this
		const out: AgentEditRequest = {}
		if (this.name.trim() !== was?.name) out.name = this.name.trim()
		if (this.color.toLowerCase() !== was?.color.toLowerCase()) out.color = this.color
		if (JSON.stringify(this.folders()) !== JSON.stringify(was?.folders)) out.folders = this.folders()
		if (JSON.stringify(this.hidden) !== JSON.stringify(was?.hidden ?? [])) out.hidden = [...this.hidden]
		if (this.exact !== (was?.hiddenExact ?? false)) out.hiddenExact = this.exact
		if (typeof this.end === 'number') out.days = this.end
		else if (this.end === 'never' && was && hasEnd(was.expires)) out.days = null
		return out
	}
}

/** What was made with one access, by all its chats together, and what is written down about it. */
export class AgentWorkList {
	changes = $state.raw<AgentChange[]>([])
	/** When the person had last looked as this list was opened: it stays, so what is new stays marked while they read. */
	seen = $state(0)
	next = $state<number | undefined>(undefined)
	/** The access whose folders hold files that stay out of it (`AgentChanges.leftOut`): the one last looked at, or none. */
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

	/** Fetches an access's newest files and its log, then marks what is shown as looked at. */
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
			// Another access was opened meanwhile.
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
		await this.ports.api.seen(this.id, newest).catch((e: unknown) => console.warn('[Oxidian] AI access: could not mark the files as seen', e))
	}
}
