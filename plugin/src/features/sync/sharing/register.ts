/*
	──────────────────────────────
	   The Sharing view, wired in
	──────────────────────────────
	Opens the Sharing view (command, file and folder menus in Obsidian and Notebook Navigator) and keeps the
	vault's own marks for Private folders up to date (see `guards.ts`): the owner labels, the banner on someone
	else's file in a Private folder, the notice when such files arrive, and the move warnings. Also "Keep on this
	device" / "Don't keep on this device" (selective sync, wave 1): one controller, `chooseDeviceMode`, for the
	menus, the Sharing view and the list in the settings (`DeviceFolders.svelte`), so all confirm the same way.
*/

import { MarkdownView, Notice, TFile, TFolder, type MenuItem, type TAbstractFile } from 'obsidian'
import { olderVersion, SyncError, type PathSetting, type PersonId, type SharingTree } from '@oxidian/protocol'
import type OxidianPlugin from '../../../main'
import type { SyncController } from '../index'
import { reloadBlocker } from '../self-update'
import { syncRenames } from '../vault-fs'
import { moveWarning, newArrivals, ownerCss, theirsInPrivate, type TheirsInPrivate } from './guards'
import { SharingModal, SHARING_SERVER } from './modal'
import { addedNotice, sharedInPrivateBanner } from './wording'
import { holdsWork } from '../../../shared/held-work'
import { closedByPerson } from './closed-by-person'
import { LookBack, lookBackBody, makePrivate, type LookBackPorts, type Offer } from './look-back'
import { madePrivateText, OpenCopies, openCopiesBody, type CopiesAsked, type OpenCopiesPorts } from './open-copies'
import { buildTree } from './tree'
import { deviceChoice, inheritedChoice, menuChoices, resultNotice, skipConfirm } from './device-choice'
import { confirmChoice } from '../../../shared/confirm-choice'
import { within, type DeviceMode, type SyncEngine } from '@oxidian/sync-client'

/** File ids already announced (v2: ids; v1 held paths, which re-announced a file after every move). */
const SEEN_KEY = 'oxidian-sharing-seen-v2'
/** Set once this device's person was asked about Private folders with nothing in them (look-back.ts). */
const LOOKED_BACK_KEY = 'oxidian-sharing-looked-back'
/** What this device's person answered about copies of Private notes that others see (`CopiesAsked`, open-copies.ts). */
const COPIES_KEY = 'oxidian-sharing-open-copies'
/** How long after the last vault change the marks are looked at again. */
const REFRESH_DELAY_MS = 4000
/** How long a choice may wait before the person who made it is told for what. */
const SAY_WAITS_MS = 1000
/** How long the events of one folder rename take to arrive (the folder's and each file's). */
const MOVE_SETTLE_MS = 400

interface NavigatorMenus {
	registerFileMenu?(fn: (ctx: { addItem(cb: (item: MenuItem) => void): void; file: TFile }) => void): () => void
	registerFolderMenu?(fn: (ctx: { addItem(cb: (item: MenuItem) => void): void; folder: TFolder }) => void): () => void
}

export class SharingFeature {
	private settings: PathSetting[] = []
	private theirs: TheirsInPrivate[] = []
	/** Owner of each file the person sees, while they have a Private folder (for the move warnings). */
	private owners = new Map<string, PersonId>()
	private names = new Map<PersonId, string>()
	private styleEl: HTMLStyleElement | null = null
	private timer: number | null = null
	private moves: { from: string; to: string }[] = []
	private folderMoves = new Map<string, string>()
	private moveTimer: number | null = null
	private readonly lookBack: LookBack
	private readonly openCopies: OpenCopies
	/** Every choice of what this device keeps, from the press until it's carried out. `done` never fails. */
	private readonly choices = new Set<{ path: string; engine: SyncEngine | null; done: Promise<unknown> }>()
	/** Those that wait for their turn (`engineInTurn`), one for each path: ends it, unasked. */
	private readonly waits = new Map<string, () => void>()
	/** Tells of all that wait, once they have for a while. */
	private waitNotice: Notice | null = null
	private waitTimer = 0
	/** The question about Private folders with nothing in them stands on the screen. */
	private isAskingOfFolders = false

	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly sync: SyncController
	) {
		this.lookBack = new LookBack(this.lookBackPorts())
		this.openCopies = new OpenCopies(this.openCopiesPorts())
	}

	register(): void {
		const { plugin } = this
		const { app } = plugin
		plugin.addCommand({
			id: 'open-sharing',
			name: 'Sharing and Sync settings…',
			checkCallback: (checking) => {
				if (!this.sync.engine) return false
				if (!checking) this.open(app.workspace.getActiveFile()?.path ?? null)
				return true
			}
		})
		plugin.registerEvent(
			app.workspace.on('file-menu', (menu, file) => {
				if (!this.sync.engine) return
				menu.addItem((item) => this.menuItem(item, file.path))
				this.deviceItems((fn) => menu.addItem(fn), file.path)
			})
		)
		this.registerNavigatorMenus()
		plugin.register(() => this.waits.forEach((giveUp) => giveUp()))

		this.styleEl = document.head.createEl('style', { attr: { id: 'oxidian-sharing-owners' } })
		plugin.register(() => this.styleEl?.remove())
		plugin.register(() => document.querySelectorAll('.oxidian-shared-banner').forEach((el) => el.remove()))

		const later = () => this.refreshSoon()
		plugin.registerEvent(app.vault.on('create', later))
		plugin.registerEvent(app.vault.on('delete', later))
		plugin.registerEvent(
			app.vault.on('rename', (file, old) => {
				later()
				this.moved(file, old)
			})
		)
		plugin.registerEvent(app.workspace.on('file-open', () => this.showBanner()))
		plugin.registerEvent(app.workspace.on('layout-change', () => this.showBanner()))
		plugin.registerInterval(window.setInterval(() => void this.refresh(), 5 * 60_000))
		this.sync.onChange(() => this.refreshSoon())
		app.workspace.onLayoutReady(() => this.refreshSoon())
	}

	/** Opens the Sharing view, at a file or folder if given. */
	open(reveal: string | null): void {
		new SharingModal(this.plugin.app, this.sync, reveal, () => this.refreshSoon(500), (path, mode) => this.chooseDeviceMode(path, mode)).open()
	}

	private menuItem(item: MenuItem, path: string): void {
		item
			.setTitle('Sharing and Sync settings…')
			.setIcon('users')
			.setSection('info')
			.onClick(() => this.open(path))
	}

	/**
	 * The modes a path can switch to ("Keep on this device", "On demand on this device", "Don't keep on this
	 * device", less the one it has), and "Download now" when placeholders are under it.
	 */
	private deviceItems(add: (fn: (item: MenuItem) => void) => void, path: string): void {
		const engine = this.sync.engine
		if (!engine) return
		if (engine.placeholdersIn(path).length)
			add((item) =>
				item
					.setTitle('Download now')
					.setIcon('cloud-download')
					.setSection('info')
					.onClick(() => void this.sync.onDemand?.downloadAll(path))
			)
		// (The whole vault has no choice of its own.)
		if (path === '' || path === '/') return
		for (const choice of menuChoices(deviceChoice(path, engine.deviceModes())))
			add((item) =>
				item
					.setTitle(choice.title)
					.setIcon(choice.icon)
					.setSection('info')
					.onClick(() => void this.chooseDeviceMode(path, choice.mode))
			)
	}

	/** The vault's settings folder, which every device keeps. */
	get configDir(): string {
		return this.plugin.app.vault.configDir
	}

	/**
	 * Chooses what this device keeps of a file or folder. Removing files here asks first, saying how much goes;
	 * afterwards a notice says what happened, including anything left because it's open or not sent yet.
	 * Returns whether it went ahead. `mode` null: no choice of its own any more, so as the folder around it.
	 * → KEY: until sync has loaded it knows of no file here, and there would seem to be nothing to ask about: that is waited for first. Until it
	 *   has gone through them all it may know of too few, and asks without waiting, as that may take long (`skipConfirm`).
	 * → KEY: what is carried out is what was asked about. The engine carries a choice out once it has its turn, which may take long, and what a
	 *   choice does depends on those for the folders around and inside it. So it's looked at only once the earlier ones of those are through.
	 */
	async chooseDeviceMode(path: string, mode: DeviceMode | null): Promise<boolean> {
		const { choices } = this
		const { engine } = this.sync
		const earlier = [...choices].filter((other) => other.engine === engine && (within(path, other.path) || within(other.path, path))).map(({ done }) => done)
		const chosen = this.chooseInTurn(path, mode, earlier)
		// RECOVER: whoever chose is told; those that come after only wait for its end.
		const choice = { path, engine, done: chosen.catch(() => {}) }
		choices.add(choice)
		// (It may wait for its turn for long, and nothing keeps it until then.)
		const isThrough = holdsWork('a choice of what this device keeps')
		try {
			return await chosen
		} finally {
			choices.delete(choice)
			isThrough()
		}
	}

	/** `chooseDeviceMode`, after the choices it has to wait for. */
	private async chooseInTurn(path: string, mode: DeviceMode | null, earlier: readonly Promise<unknown>[]): Promise<boolean> {
		const isLate = this.sync.starting || earlier.length > 0
		const engine = await this.engineInTurn(path, earlier)
		if (!engine) return false
		// (Null follows the folder around it, and that one may not be kept here.)
		const next = mode ?? inheritedChoice(path, engine.deviceModes()).mode
		if (next === 'skip') {
			const text = skipConfirm(path, engine.onDevice(path))
			if (text && !(await confirmChoice(this.plugin.app, { title: "Don't keep on this device?", message: text, confirm: 'Remove from this device', isLate }))) return false
			if (this.sync.engine !== engine) {
				new Notice('Sync was stopped or started again before you answered, so nothing was changed.')
				return false
			}
		}
		try {
			// (Never null: it would mean whatever holds around it by then.)
			const result = await engine.setDeviceMode(path, next)
			new Notice(resultNotice(path, result), result.kept.length ? 0 : undefined)
			return true
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
			return false
		}
	}

	/**
	 * The engine once it has loaded what this device has and the `earlier` choices are through, for a choice for a path. Null, and then the
	 * choice isn't made: sync isn't running, or it was stopped, couldn't start or began anew before that (which is told), or something else was
	 * chosen for the path since.
	 */
	private engineInTurn(path: string, earlier: readonly Promise<unknown>[]): Promise<SyncEngine | null> {
		const { sync, waits } = this
		const { engine } = sync
		if (!engine || (!sync.starting && !earlier.length)) return Promise.resolve(engine)
		return new Promise((resolve) => {
			let isNext = !earlier.length
			let isLoading = sync.starting
			let isOver = false
			const end = (ready: SyncEngine | null) => {
				isOver = true
				off()
				if (waits.get(path) === giveUp) waits.delete(path)
				if (!waits.size) this.endWaitNotice()
				resolve(ready)
			}
			const giveUp = () => end(null)
			const look = () => {
				if (isOver) return
				if (sync.engine !== engine) {
					giveUp()
					new Notice(`${path}: sync was stopped or started again before ${isLoading ? 'it had loaded' : 'this had its turn'}, so nothing was changed.`)
				} else if (sync.starting) return
				else if (isNext) end(engine)
				else if (isLoading) {
					isLoading = false
					this.sayWaits()
				}
			}
			const off = sync.onChange(look)
			void Promise.all(earlier).then(() => {
				isNext = true
				look()
			})
			if (!waits.size) this.sayWaits()
			const before = waits.get(path)
			waits.set(path, giveUp)
			before?.()
		})
	}

	/** Tells what the choices wait for, if they still do in a while. */
	private sayWaits(): void {
		this.endWaitNotice()
		this.waitTimer = window.setTimeout(() => {
			const text = this.sync.starting ? 'Sync is still loading on this device. What you chose goes on once it has.' : 'What you chose before is still being done on this device. This goes on after it.'
			this.waitNotice = new Notice(text, 0)
		}, SAY_WAITS_MS)
	}

	private endWaitNotice(): void {
		window.clearTimeout(this.waitTimer)
		this.waitNotice?.hide()
		this.waitNotice = null
	}

	private registerNavigatorMenus(): void {
		const { app } = this.plugin
		const install = () => {
			const api = (app as unknown as { plugins?: { getPlugin?(id: string): { api?: { menus?: NavigatorMenus } } | null } }).plugins?.getPlugin?.('notebook-navigator')?.api
			const menus = api?.menus
			if (!menus) return
			const off = [
				menus.registerFileMenu?.(({ addItem, file }) => {
					if (!this.sync.engine) return
					addItem((item) => this.menuItem(item, file.path))
					this.deviceItems(addItem, file.path)
				}),
				menus.registerFolderMenu?.(({ addItem, folder }) => {
					if (!this.sync.engine) return
					addItem((item) => this.menuItem(item, folder.path))
					this.deviceItems(addItem, folder.path)
				})
			]
			this.plugin.register(() => off.forEach((fn) => fn?.()))
		}
		app.workspace.onLayoutReady(install)
	}

	// ── The vault's own marks ──

	private refreshSoon(delay = REFRESH_DELAY_MS): void {
		if (this.timer !== null) window.clearTimeout(this.timer)
		this.timer = window.setTimeout(() => {
			this.timer = null
			void this.refresh()
		}, delay)
	}

	/** Looks at the person's Private folders again, and at other people's files in them. */
	async refresh(): Promise<void> {
		const engine = this.sync.engine
		const me = this.sync.device?.device.personId
		if (!engine || !me || !engine.connected) return
		if (engine.serverVersion && olderVersion(engine.serverVersion, SHARING_SERVER)) return
		try {
			this.settings = await engine.api.pathSettings()
			// RECOVER: asked again at the next start, also of a server from before the question.
			const lookBack = this.lookBack.look().catch((e: unknown) => console.debug('[Oxidian] Sharing: could not ask about Private folders with nothing in them', e))
			// (One question after the other: this one waits until that one is closed.)
			// RECOVER: they're looked for again at the next start.
			lookBack.then(() => (this.isAskingOfFolders ? undefined : this.openCopies.look())).catch((e: unknown) => console.debug('[Oxidian] Sharing: could not look for copies of Private notes', e))
			if (!this.settings.some((s) => s.kind === 'folder')) {
				this.apply(null, me)
				return
			}
			const [tree, { people }] = await Promise.all([engine.api.sharingTree(), engine.api.people()])
			this.names = new Map(people.map((p) => [p.personId, p.name]))
			this.apply(tree, me)
		} catch (e) {
			console.warn('[Oxidian] Sharing: could not look at Private folders', e)
		}
	}

	/** What the question about copies of Private notes needs of Obsidian and the server. */
	private openCopiesPorts(): OpenCopiesPorts {
		const { app } = this.plugin
		const engine = () => {
			if (!this.sync.engine) throw new SyncError('network')
			return this.sync.engine
		}
		const asked = () => (app.loadLocalStorage(COPIES_KEY) as CopiesAsked | null) ?? []
		const setAsked = (now: CopiesAsked) => app.saveLocalStorage(COPIES_KEY, now)
		return {
			asked,
			setAsked,
			// (Without a marked file there is nothing to look for yet.)
			isReady: () => this.settings.some((mark) => mark.kind === 'file') && !!this.sync.engine && reloadBlocker(this.sync.engine.progress) === null,
			isWhole: () => this.sync.engine?.progress.state === 'idle',
			find: (left) => engine().copiesOthersSee(left),
			show: (copies, isMore) => {
				const body = openCopiesBody(copies, isMore, {
					makePrivate: async ({ fileId }) => void (await engine().api.setPathSetting('file', fileId, 'hidden').finally(() => this.refreshSoon(500))),
					leave: ({ fileId }) => {
						const left = asked()
						if (left !== true) setAsked([...left, fileId])
					},
					failed: (message) => new Notice(message, 0),
					done: (made) => {
						notice.hide()
						const text = madePrivateText(made)
						if (text) new Notice(text)
						// RECOVER: the others are looked for again at the next start.
						this.openCopies.answered(isMore).catch((e: unknown) => console.debug('[Oxidian] Sharing: could not look for more copies of Private notes', e))
					}
				})
				const content = document.createDocumentFragment()
				content.appendChild(body)
				const notice = new Notice(content, 0)
				// (Its buttons need the code that runs now. What starts next asks again.)
				this.plugin.register(() => notice.hide())
			}
		}
	}

	/** What the question about Private folders with nothing in them needs of Obsidian and the server. */
	private lookBackPorts(): LookBackPorts {
		const { app } = this.plugin
		const engine = () => {
			if (!this.sync.engine) throw new SyncError('network')
			return this.sync.engine
		}
		const setAsked = () => app.saveLocalStorage(LOOKED_BACK_KEY, true)
		const press = (offer: Offer) =>
			makePrivate(offer, {
				tree: async () => buildTree(await engine().api.sharingTree(), this.sync.device?.device.personId ?? '', 0, app.vault.configDir),
				// (When its answer never comes, the server may have done it all the same.)
				mark: async (folder) => void (await engine().api.setPathSetting('folder', folder, 'hidden').finally(() => this.refreshSoon(500)))
			})
		return {
			asked: () => app.loadLocalStorage(LOOKED_BACK_KEY) !== null,
			setAsked,
			marks: async () => (this.settings.some((mark) => mark.kind === 'folder') ? engine().api.lookBack() : []),
			isHere: (folder) => app.vault.adapter.exists(folder),
			show: (text) => {
				const body = lookBackBody(text, { makePrivate: press, failed: (message) => new Notice(message, 0), openSharing: () => this.open(null) })
				this.isAskingOfFolders = true
				const takeDown = closedByPerson(new Notice(body, 0), () => {
					this.isAskingOfFolders = false
					setAsked()
					this.refreshSoon(500)
				})
				// (As above: unanswered, it is asked again.)
				this.plugin.register(takeDown)
			}
		}
	}

	private apply(tree: SharingTree | null, me: PersonId): void {
		this.owners = new Map(tree?.entries.map((e) => [e.path, e.owner]) ?? [])
		this.theirs = tree ? theirsInPrivate(tree, me) : []
		if (this.styleEl) this.styleEl.textContent = ownerCss(this.theirs, (t) => `${this.nameOf(t.owner)}'s · Shared`)
		this.announce()
		this.showBanner()
	}

	/** Tells the person, once, about other people's files that appeared in their Private folders. */
	private announce(): void {
		const { app } = this.plugin
		const stored = app.loadLocalStorage(SEEN_KEY) as string[] | null
		const seen = stored ? new Set(stored) : null
		for (const g of newArrivals(this.theirs, seen)) new Notice(addedNotice(this.nameOf(g.owner), g.count, g.folder), 0)
		app.saveLocalStorage(SEEN_KEY, this.theirs.map((t) => t.fileId))
	}

	/** The banner on someone else's file inside one of the person's Private folders, while it's open. */
	private showBanner(): void {
		for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view
			if (!(view instanceof MarkdownView)) continue
			const hit = view.file ? this.theirs.find((t) => t.path === view.file!.path) : undefined
			const existing = view.containerEl.querySelector<HTMLElement>(':scope > .oxidian-shared-banner')
			if (!hit) {
				existing?.remove()
				continue
			}
			const text = sharedInPrivateBanner(this.nameOf(hit.owner), hit.folder)
			const banner = existing ?? createDiv({ cls: 'oxidian-shared-banner', attr: { role: 'note' } })
			if (banner.textContent !== text) banner.setText(text)
			if (!existing) view.containerEl.insertBefore(banner, view.containerEl.querySelector(':scope > .view-content'))
		}
	}

	/** Collects the person's own moves; looked at together once a folder rename's events have all arrived. */
	private moved(file: TAbstractFile, old: string): void {
		if (syncRenames.has(file.path)) return
		if (file instanceof TFolder) this.folderMoves.set(old, file.path)
		else this.moves.push({ from: old, to: file.path })
		if (this.moveTimer !== null) window.clearTimeout(this.moveTimer)
		this.moveTimer = window.setTimeout(() => this.warnMoves(), MOVE_SETTLE_MS)
	}

	private warnMoves(): void {
		this.moveTimer = null
		const me = this.sync.device?.device.personId
		const moves = this.moves
		const folders = this.folderMoves
		this.moves = []
		this.folderMoves = new Map()
		if (!me || !this.settings.some((s) => s.kind === 'folder')) return
		const warnings = new Set<string>()
		for (const { from, to } of moves) {
			const owner = this.owners.get(from) ?? this.owners.get(to) ?? null
			const w = moveWarning(from, to, owner, me, this.settings, (id) => this.nameOf(id), folders)
			if (w) warnings.add(w)
		}
		// A whole folder moved out of a Private one: one notice, not one per file.
		const list = [...warnings]
		if (list.length > 3) new Notice(`${list.length} moves change who sees your files. ${list[0]}`, 0)
		else for (const w of list) new Notice(w, 0)
	}

	private nameOf(id: PersonId): string {
		return this.names.get(id) ?? 'someone'
	}
}

/** Registers the Sharing view and the vault's marks for Private folders. */
export function registerSharing(plugin: OxidianPlugin, sync: SyncController): SharingFeature {
	const feature = new SharingFeature(plugin, sync)
	feature.register()
	return feature
}
