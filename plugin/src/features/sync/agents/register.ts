/*
	──────────────────────────────
	   AI access in Obsidian
	──────────────────────────────
	Holds what the server last said about accesses (`Agent`), exact folders, claims and lanes; draws the marks on folders; adds the
	folder menu's items; and opens the AI access and lanes windows, whose dealings with Obsidian and the server are `ports()`.

	→ KEY: nothing is asked by a timer while nothing works. It asks when sync connects, when the server says something
	  changed (at most every 10 seconds, `LIMITS.agentNudgeMs`), when a window opens, and, only while a mark is showing, once
	  the mark is due to go.
	→ KEY: a server from before agents answers the first question `not-found`; nothing more is asked, or offered in menus,
	  until sync connects again.
	→ `plugin.lanes` (lane-record.ts), which the calendar goes by, has the lanes' folders from here.
	→ The windows are imported when first opened: they are the only Svelte files here, so tests of sync itself never load them.
*/

import { Notice, TFile, TFolder, type MenuItem } from 'obsidian'
import { LIMITS, type Agent, type FoldersState, type Lane } from '@oxidian/protocol'
import { AgentApi, within, type SyncEngine } from '@oxidian/sync-client'
import type OxidianPlugin from '../../../main'
import { confirmChoice } from '../../../shared/confirm-choice'
import type { SyncController } from '../index'
import { folderItems, type FolderItem } from './folder-menu'
import { folderMarks, marksCss } from './marks'
import type { Screen } from './model.svelte'
import type { AgentPorts } from './ports'
import { errorText, exactConfirm, exactOffConfirm, freeConfirm, HIDDEN, isOldServer } from './wording'

/** While agents work, lanes are looked at again at most this often (for the folder menu; the window asks by itself). */
const LANES_EVERY_MS = 5 * 60_000
/** After a question about lanes that wasn't answered, one because of a folder that came up waits this long. */
const LANES_AGAIN_MS = 60_000
/** How long after a mark is due to go the server is asked: it usually says so first. */
const MARK_SLACK_MS = 10_000

const NO_FOLDERS: FoldersState = { exact: [], claims: [] }

interface NavigatorMenus {
	registerFolderMenu?(fn: (ctx: { addItem(cb: (item: MenuItem) => void): void; folder: TFolder }) => void): () => void
}

export class AgentsFeature {
	/** Null until the server answered; false for one from before agents. */
	private supported: boolean | null = null
	private agents: Agent[] = []
	/** The server gives an access files its person marked Private (`AgentPorts.privateToo`). */
	private privateToo = false
	private folders: FoldersState = NO_FOLDERS
	private lanes: Lane[] = []
	private lanesAt = 0
	/** A question about lanes is on its way. */
	private lanesAsked = false
	/** When one was last not answered. */
	private lanesFailedAt = 0
	private lanesTimer: number | null = null
	private engine: SyncEngine | null = null
	private connected = false
	private offEngine: (() => void)[] = []
	private readonly listeners = new Set<() => void>()
	/** One answer for every view that asks because of the same event. */
	private shared: Promise<Agent[]> | null = null
	private portsOf: { engine: SyncEngine; ports: AgentPorts } | null = null
	private styleEl: HTMLStyleElement | null = null
	private timer: number | null = null

	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly sync: SyncController
	) {}

	register(): void {
		const { plugin } = this
		const { app } = plugin
		plugin.addCommand({
			id: 'open-agents',
			name: 'AI access: its folders, and what was made with it…',
			checkCallback: (checking) => {
				if (!this.sync.engine) return false
				if (!checking) this.open({ at: 'list' })
				return true
			}
		})
		plugin.addCommand({
			id: 'open-agent-lanes',
			name: 'AI access: look at the lanes…',
			checkCallback: (checking) => {
				if (!this.sync.engine) return false
				if (!checking) this.openLanes()
				return true
			}
		})
		plugin.registerEvent(
			app.workspace.on('file-menu', (menu, file) => {
				if (file instanceof TFolder) this.addItems((fn) => menu.addItem(fn), file.path)
			})
		)
		app.workspace.onLayoutReady(() => {
			const api = (app as unknown as { plugins?: { getPlugin?(id: string): { api?: { menus?: NavigatorMenus } } | null } }).plugins?.getPlugin?.('notebook-navigator')?.api
			const off = api?.menus?.registerFolderMenu?.(({ addItem, folder }) => this.addItems(addItem, folder.path))
			if (off) plugin.register(off)
		})

		this.styleEl = document.head.createEl('style', { attr: { id: 'oxidian-agent-marks' } })
		plugin.register(() => this.styleEl?.remove())
		plugin.register(
			this.sync.onChange(() => this.follow())
		)
		plugin.register(() => this.letGo())
		this.follow()
	}

	/** The AI access window is open, or on its way. */
	private windowOpen = false

	/**
	 * Opens the AI access window at a screen; nothing while there is one.
	 * → KEY: opened at `whole` it makes an access to the whole vault. Two presses in a row must not make two: the second would
	 *   lie around with a key nobody has seen.
	 */
	open(at: Screen): void {
		if (this.windowOpen) return
		this.windowOpen = true
		const closed = () => {
			this.windowOpen = false
			this.tell()
		}
		this.openWindow((windows, ports) => new windows.AgentsModal(this.plugin.app, ports, at, () => this.openLanes(), closed)).then(
			(opened) => {
				if (!opened) this.windowOpen = false
			},
			(e: unknown) => {
				this.windowOpen = false
				throw e
			}
		)
	}

	/** Opens the lanes window, at a lane if one is named. */
	openLanes(laneId?: string): void {
		void this.openWindow((windows, ports) => new windows.LanesModal(this.plugin.app, ports, laneId, () => void this.refreshLanes()))
	}

	/** @returns false (having said so) when there is nothing to open it on */
	private async openWindow(make: (windows: typeof import('./modal'), ports: AgentPorts) => { open(): void }): Promise<boolean> {
		const ports = this.ports()
		if (!ports) {
			new Notice("Sync isn't set up on this device. Set it up in Settings → Oxidian → Sync.")
			return false
		}
		make(await import('./modal'), ports).open()
		return true
	}

	/** What the windows and the settings list work through; null without sync. The same one for as long as sync runs. */
	ports(): AgentPorts | null {
		const { engine, device } = this.sync
		if (!engine || !device) return null
		if (this.portsOf?.engine !== engine) this.portsOf = { engine, ports: this.makePorts(engine, device.device) }
		return this.portsOf.ports
	}

	private makePorts(engine: SyncEngine, device: { server: string; vault: string; personId: string }): AgentPorts {
		const { app } = this.plugin
		const file = (path: string): TFile | null => {
			const found = app.vault.getAbstractFileByPath(path)
			if (found instanceof TFile) return found
			new Notice(path.includes('/.') ? HIDDEN.notShown(path) : `${path} isn't on this device.`)
			return null
		}
		return {
			me: device.personId,
			server: device.server,
			vault: device.vault,
			api: new AgentApi(engine.api),
			list: () => this.shared ?? this.fetchAgents(engine),
			privateToo: () => this.privateToo,
			people: async () => new Map((await engine.api.people()).people.map((p) => [p.personId, p.name])),
			vaultFolders: () => app.vault.getAllFolders(false).map((f) => f.path),
			confirm: (title, message, confirm) => confirmChoice(app, { title, message, confirm }),
			notice: (text) => void new Notice(text),
			// RECOVER: a refused clipboard is an answer: the window says to copy by hand.
			copy: (text) =>
				navigator.clipboard.writeText(text).then(
					() => true,
					() => false
				),
			open: (path) => {
				const found = file(path)
				if (!found) return false
				// The settings may be open behind the window (Obsidian has no public call to close them).
				const settings = (app as unknown as { setting?: { close?(): void } }).setting
				settings?.close?.()
				void app.workspace.getLeaf(false).openFile(found)
				return true
			},
			history: (path) => {
				const found = file(path)
				if (found) this.sync.showHistory(found)
			},
			onChanged: (fn) => {
				this.listeners.add(fn)
				return () => this.listeners.delete(fn)
			},
			now: () => Date.now()
		}
	}

	// ── Following sync and the server ──

	/** Sync started, stopped, connected or went offline. */
	private follow(): void {
		const engine = this.sync.engine
		if (engine !== this.engine) {
			this.letGo()
			this.engine = engine
			if (engine) {
				this.offEngine = [engine.on('agents-changed', () => void this.agentsChanged()), engine.on('folders-changed', (state) => this.takeFolders(state))]
			}
		}
		const connected = engine?.connected ?? false
		if (connected && !this.connected) void this.refresh()
		this.connected = connected
		this.offerLanes()
	}

	/** Forgets everything that was the last engine's. */
	private letGo(): void {
		for (const off of this.offEngine) off()
		this.offEngine = []
		this.engine = null
		this.connected = false
		this.supported = null
		this.privateToo = false
		this.agents = []
		this.folders = NO_FOLDERS
		this.lanes = []
		this.lanesAt = 0
		if (this.lanesTimer !== null) window.clearTimeout(this.lanesTimer)
		this.lanesTimer = null
		this.portsOf = null
		this.drawMarks()
	}

	/** Asks for everything: agents first, whose answer says whether the server knows the rest. */
	async refresh(): Promise<void> {
		const { engine } = this
		if (!engine || !(await this.refreshAgents())) return
		// The engine asks for the folders itself each time it connects, and says when they're different.
		this.takeFolders(engine.folderState())
		// What stands on an open page may be from before: the server may have been updated meanwhile. It goes by this same answer.
		this.shared = Promise.resolve(this.agents)
		this.tell()
		this.shared = null
		await this.refreshLanes()
	}

	/** The server said an agent changed something: one answer for the marks and for every view that is open. */
	private async agentsChanged(): Promise<void> {
		const engine = this.engine
		if (!engine) return
		this.shared = this.fetchAgents(engine)
		this.shared.catch(() => {})
		this.tell()
		const asked = this.shared
		this.shared = null
		try {
			await asked
		} catch (e) {
			this.failed(e)
			return
		}
		if (Date.now() - this.lanesAt >= LANES_EVERY_MS) await this.refreshLanes()
	}

	/** Tells the open views to look again. */
	private tell(): void {
		for (const fn of [...this.listeners]) fn()
	}

	/** Fetches the agents and draws the marks from them. @throws what the call throws */
	private async fetchAgents(engine: SyncEngine): Promise<Agent[]> {
		const { agents, privateToo } = await new AgentApi(engine.api).listed()
		if (engine === this.engine) {
			this.supported = true
			this.offerLanes()
			this.agents = agents
			this.privateToo = privateToo === true
			this.drawMarks()
		}
		return agents
	}

	/** @returns whether the server knows agents */
	private async refreshAgents(): Promise<boolean> {
		const engine = this.engine
		if (!engine) return false
		try {
			await this.fetchAgents(engine)
			return true
		} catch (e) {
			this.failed(e)
			return false
		}
	}

	/** What the server says of folders now, for the marks and the menu. */
	private takeFolders(state: FoldersState): void {
		this.folders = state
		this.drawMarks()
	}

	/** Asks for the folders now: after changing one here (the server's word can take ten seconds), or for a late mark. */
	private async refreshFolders(): Promise<void> {
		const engine = this.engine
		if (!engine || this.supported === false) return
		try {
			const folders = await new AgentApi(engine.api).folders()
			if (engine === this.engine) this.takeFolders(folders)
		} catch (e) {
			this.failed(e)
		}
	}

	private async refreshLanes(): Promise<void> {
		const engine = this.engine
		if (!engine || this.supported === false) return
		const record = this.plugin.lanes
		this.lanesAsked = true
		try {
			// Again for a folder that came up meanwhile: the answer on its way may be from before it.
			do {
				this.lanesAt = Date.now()
				const about = record.unknown()
				const { lanes, folders } = await new AgentApi(engine.api).lanesAnswer()
				if (engine !== this.engine) return
				this.lanes = lanes
				record.answered(folders, lanes.map((lane) => lane.folder), about)
			} while (record.unknown().length)
		} catch (e) {
			this.lanesFailedAt = Date.now()
			this.failed(e)
			// Until it's answered such a folder counts as a lane, a person's own too: asked again, as nothing else may.
			if (record.unknown().length) this.askLanesLater()
		} finally {
			this.lanesAsked = false
		}
	}

	/** Who answers for a folder that may be a lane: the server, while sync is set up here with one that knows them. */
	private offerLanes(): void {
		const there = this.sync.device && this.supported !== false
		this.plugin.lanes.askWith(there ? () => this.askLanes() : null)
	}

	/** A folder came up that may be a lane. Not while a question is on its way, and before sync connects it asks by itself. */
	private askLanes(): void {
		if (!this.connected || !this.supported || this.lanesAsked || Date.now() - this.lanesFailedAt < LANES_AGAIN_MS) return
		void this.refreshLanes()
	}

	private askLanesLater(): void {
		if (this.lanesTimer !== null) window.clearTimeout(this.lanesTimer)
		this.lanesTimer = window.setTimeout(() => {
			this.lanesTimer = null
			this.lanesFailedAt = 0
			this.askLanes()
		}, LANES_AGAIN_MS)
	}

	/** An unanswered question: who is working where isn't known any more, so no folder says so. */
	private failed(e: unknown): void {
		if (isOldServer(e)) {
			this.supported = false
			this.offerLanes()
		}
		// REPORT: in the console only: nobody asked for this, and the next event or connection asks again.
		else console.warn('[Oxidian] AI access: could not ask the server', e)
		this.agents = this.agents.map((a) => ({ ...a, working: [] }))
		this.folders = { ...this.folders, claims: [] }
		this.drawMarks()
	}

	// ── The marks ──

	private drawMarks(): void {
		const marks = folderMarks(this.agents, this.folders.claims)
		if (this.styleEl) this.styleEl.textContent = marksCss(marks)
		if (this.timer !== null) window.clearTimeout(this.timer)
		this.timer = null
		if (!marks.length) return
		// The server says when a mark is over; this is for when that message is missed.
		const due = this.agents.some((a) => a.working.length) ? LIMITS.agentWorkingMs : LIMITS.claimMs
		this.timer = window.setTimeout(() => {
			this.timer = null
			void this.refreshAgents().then((known) => (known ? this.refreshFolders() : undefined))
		}, due + MARK_SLACK_MS)
	}

	// ── The folder menu ──

	private addItems(add: (fn: (item: MenuItem) => void) => void, path: string): void {
		if (!this.sync.engine || !this.supported || path === '' || path === '/') return
		// The server lists a person's own agents, and everyone's to an admin: the very ones whose folders they may free.
		const freeable = new Set(this.agents.map((a) => a.agentId))
		for (const entry of folderItems(path, this.folders, this.lanes, freeable))
			add((item) => {
				item.setTitle(entry.title).setIcon(entry.icon).setSection('info')
				if (entry.checked !== undefined) item.setChecked(entry.checked)
				if (entry.does) item.onClick(() => void this.choose(path, entry.does!))
				else item.setDisabled(true)
			})
	}

	/** Does what a menu item says. Never throws: what went wrong is said. */
	private async choose(path: string, does: NonNullable<FolderItem['does']>): Promise<void> {
		const engine = this.sync.engine
		if (!engine) return
		if (does.do === 'lanes') return this.openLanes(does.laneId)
		const api = new AgentApi(engine.api)
		const { app } = this.plugin
		try {
			if (does.do === 'free') {
				if (!(await confirmChoice(app, { title: 'Free this folder?', message: freeConfirm(does.claim), confirm: 'Free it' }))) return
				await api.releaseClaim(does.claim.folder)
				new Notice(`${does.claim.folder} is free.`)
			} else {
				const notes = app.vault.getMarkdownFiles().filter((f) => within(f.path, path) && engine.kindOf(f.path) === 'note').length
				const message = does.on ? exactConfirm(path, notes) : exactOffConfirm(path)
				if (!(await confirmChoice(app, { title: does.on ? 'Keep exact files here?' : 'Stop keeping exact files here?', message, confirm: does.on ? 'Keep exact files' : 'Stop' }))) return
				await api.setExact(path, does.on)
				new Notice(does.on ? `Files in ${path} are now kept exactly as written.` : `Files in ${path} are no longer kept exactly.`)
			}
			await this.refreshFolders()
		} catch (e) {
			// REPORT: shown to the person; nothing was changed.
			new Notice(`AI access: ${errorText(e, does.do === 'free' ? 'claim' : does.on ? 'exact' : 'exact-off')}`)
		}
	}
}

/** Registers AI access: its marks, menus, commands and windows. */
export function registerAgents(plugin: OxidianPlugin, sync: SyncController): AgentsFeature {
	const feature = new AgentsFeature(plugin, sync)
	feature.register()
	return feature
}
