import { Notice, Platform, TFile, TFolder, type App, type FileSystemAdapter, type TAbstractFile } from 'obsidian'
import {
	claimInvite,
	FolderReplaced,
	generateKeys,
	JOINED_CODE_HASH,
	keysFrom,
	NoteMerges,
	ownCodeReplaced,
	sameStat,
	setupVault,
	STORE_DEVICE,
	STORE_FOLDER,
	SyncEngine,
	StoreOfAnotherDevice,
	type DeletedBy,
	type EngineEvents,
	type FolderChange,
	type LocalStore,
	type SocketLike,
	type SyncProgress
} from '@oxidian/sync-client'
import { joinUrl, LIMITS, olderVersion, SERVER_VERSION, SyncError, type Device, type MobileDataSettings, type NetworkFile, type RuleViews } from '@oxidian/protocol'
import type OxidianPlugin from '../../main'
import { engineOptions, loadDevice, newPairing, saveDevice, storeOf, type DeviceState } from './device-store'
import { EditorBindings } from './editor-binding'
import { ViewBindings } from './view-binding'
import { ViewFiles } from './view-files'
import { askDisk, Asks } from './asked'
import { hasJoinPage, parseInvite, parseSetupLink, inviteLink, phoneInvite, phonePairLink, shareLink, type Invite } from './invite'
import {
	afterRemoval,
	askAgainMs,
	dropJoinFile,
	folderIdHere,
	goOnHere,
	joinWith,
	markAgain,
	ownFolderId,
	renewFolderId,
	runJoinFile,
	settlePairing,
	setupWelcomeMessage,
	welcomesSetupPairing,
	type JoinFilePorts,
	type Settled,
	type SettlePorts
} from './join-file'
import { JoinKeys, type JoinPlace } from './join-keys'
import { askAboutClashes, AskedOnce, type Clashing } from './clash-notice'
import { askAboutMissing } from './missing-notice'
import { StandingQuestion } from './question-notice'
import { NotTaken, personNoticeText, startedOverText, type Missing } from './notice-text'
import { OwnDeletes } from './own-deletes'
import { OwnMakes } from './own-makes'
import { OwnSaves } from './own-saves'
import { TellHeld, type ToldMade } from './tell-held'
import { removePairedFile, writePairedFile } from './paired-file'
import { peopleList, type PeopleList } from './people-rows'
import { IndexedDbStore } from './local-store'
import { HistoryModal, NoteHistoryModal, type DeletedNote } from './history'
import { pluginCodeDir } from '@oxidian/paths'
import { OwnPriority, PRIORITY_EVERY_MS, type ProcessPriority } from './own-priority'
import { PluginSync } from './plugin-sync'
import { backupFolder, backupSkips, isYaosConflict, removeYaos, yaosState, type YaosDeps, type YaosState } from './yaos-switch'
import type { NoteText } from './rules'
import { bigDownload, describe } from './status-text'
import { SyncProgressNotice, SyncStatusBar } from './status'
import { heldNotice, mayGoOn, standOf, triedAgain, type Held, type SyncStand } from './stand'
import { ObsidianVaultFs, syncRenames } from './vault-fs'
import { registerSharing, type SharingFeature } from './sharing/register'
import { registerPrivateEmbeds } from './private-embeds/register'
import { registerAgents, type AgentsFeature } from './agents/register'
import { personColor } from '../../shared/person-color'
import { offerSelfUpdates } from './self-update'
import { desktopPorts, removeSetupBackup, type SetupBackupPorts } from './setup-backup'
import { OnDemand } from './on-demand'
import { networkNow, readMobileData, readNetworkFile, writeMobileData, type NetworkNow } from './mobile-data'
import { holdsWork, whileWorking } from '../../shared/held-work'

export type SyncState = EngineEvents['status']['state'] | 'off'

/** Hidden folders and settings aren't in Obsidian's vault events, so they're rescanned now and then. */
const RESCAN_MS = 60_000

/** What was in "Held back from others" when it was last told of, on this device. */
const HELD_TOLD_KEY = 'oxidian-sync-held-told'
/** And of what AI accesses made (`ToldMade`). */
const MADE_TOLD_KEY = 'oxidian-sync-made-told'

/** Everything sync does inside Obsidian: pairing, the engine's lifetime, vault events, editors, status. */
export class SyncController {
	engine: SyncEngine | null = null
	/**
	 * Features' own merges for notes no editor holds (`merges.register(owner, owns, merge)`): kept for the plugin's
	 * life and given to every engine, so a feature registers once, whether or not sync is on yet.
	 */
	readonly merges = new NoteMerges()
	/** The Sharing view and the vault's marks for Private folders. */
	sharing: SharingFeature | null = null
	/** AI agents: their marks on folders, menus and windows. */
	agents: AgentsFeature | null = null
	/** Files on demand: downloading placeholders when used, clearing unused ones, the explorer's marks. */
	onDemand: OnDemand | null = null
	/** Obsidian, for the settings' questions. */
	get app(): App {
		return this.plugin.app
	}
	/** What removing setup's copy of localStorage goes through, or null off the desktop (see setup-backup.ts). Tests replace it. */
	setupBackupPorts: () => SetupBackupPorts | null = () => (Platform.isDesktopApp ? desktopPorts() : null)
	state: SyncState = 'off'
	/** The question about files missing on this device, as long as there is one. */
	private readonly question = new StandingQuestion<Missing>()
	/** The question about files that clashed too often, as long as one of them waits. */
	private readonly clashes = new StandingQuestion<Clashing>()
	private readonly clashesAsked = new AskedOnce()
	/** Tells what is deleted in Obsidian from what other programs delete; null where that can't be told. */
	private ownDeletes: OwnDeletes | null = null
	/** Tells the files made in Obsidian from those of other programs; null where that can't be told. */
	private ownMakes: OwnMakes | null = null
	private ownSaves: OwnSaves | null = null
	private store: (LocalStore & { close(): Promise<void> }) | null = null
	private readonly listeners = new Set<() => void>()
	/** The editors bound to their notes' Yjs documents (comments write through them: `writeUntracked`). */
	readonly bindings: EditorBindings
	/** Spreadsheet and drawing views bound to their notes' live documents. */
	readonly views: ViewBindings
	/** What such views save their files through, live or not. */
	readonly files: ViewFiles
	private readonly status: SyncStatusBar
	private offEngine: (() => void)[] = []
	/** The same, of what is still listened to while the engine stops: it sends what waits then. */
	private offStopped: (() => void)[] = []
	/** Says what the server didn't take of what is changed here, while sync runs. */
	private notTaken: NotTaken | null = null
	private pluginSync: PluginSync | null = null
	private localPluginTimer: number | null = null
	/** The keys this device asks to join with. */
	readonly joinKeys: JoinKeys

	/**
	 * @param databases - the engine's databases by name: IndexedDB in Obsidian; stand-ins in tests (which also see
	 *   which names were opened and deleted)
	 */
	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly databases: { open(name: string): LocalStore & { close(): Promise<void> }; remove(name: string): Promise<void> } = {
			open: (name) => new IndexedDbStore(name),
			remove: deleteDatabase
		}
	) {
		this.joinKeys = new JoinKeys((name) => this.databases.open(name))
		const files = new ObsidianVaultFs(plugin.app, Platform.isDesktopApp)
		this.files = new ViewFiles(
			() => this.engine,
			(path, expected, text) => files.replaceText(path, expected, text)
		)
		this.bindings = new EditorBindings(plugin.app, () => this.engine, undefined, this.files.replaces)
		this.views = new ViewBindings(plugin.app, () => this.engine)
		this.status = new SyncStatusBar(plugin)
	}

	/** Looks again at which spreadsheet and drawing views show which note (one loaded or let go of a note). */
	refreshViews(): void {
		void this.views.refresh()
	}

	get device(): DeviceState | null {
		return loadDevice(this.plugin.app)
	}

	onChange(fn: () => void): () => void {
		this.listeners.add(fn)
		return () => this.listeners.delete(fn)
	}

	register(): void {
		const { plugin } = this
		// (Such a link is often good for once, and the form that it fills may not be open yet.)
		// (Of no use to a device that has joined: the link is for another one then.)
		plugin.register(holdsWork('a link to a vault, not used yet', () => !this.device && !!(this.pendingInvite || this.pendingSetup)))
		plugin.register(holdsWork('something to be told about files held back', () => this.tellHeld.isDue))
		const { app } = plugin
		plugin.registerEditorExtension(this.bindings.extension())
		const changed = (file: TAbstractFile) => file instanceof TFile && this.engine?.fileChanged(file.path)
		// Its size as made: a note Obsidian makes empty ("New note") is held from others while it's typed.
		plugin.registerEvent(app.vault.on('create', (file) => file instanceof TFile && this.engine?.fileCreated(file.path, file.stat.size)))
		plugin.registerEvent(app.vault.on('modify', changed))
		this.ownDeletes = OwnDeletes.watch(app)
		plugin.register(() => this.ownDeletes?.stop())
		this.ownMakes = OwnMakes.watch(app)
		plugin.register(() => this.ownMakes?.stop())
		this.ownSaves = OwnSaves.watch(app)
		plugin.register(() => this.ownSaves?.stop())
		plugin.registerEvent(
			app.vault.on('delete', (file) => {
				this.notTaken?.changed(file.path)
				if (file instanceof TFile) this.engine?.fileDeleted(file.path, file.stat)
			})
		)
		plugin.registerEvent(
			app.vault.on('rename', (file, old) => {
				// Not sync's own renames reported back (each would be taken for the person's, and some undo and redo
				// a move: see SyncEngine.bringDownInPlace).
				if (!syncRenames.has(file.path)) for (const path of [old, file.path]) this.notTaken?.changed(path)
				if (file instanceof TFile) {
					if (!syncRenames.has(file.path)) this.engine?.fileRenamed(old, file.path)
				}
				// A folder's own event: its Private marks move along with its files (see SyncEngine.folderRenamed).
				else if (file instanceof TFolder && !syncRenames.has(file.path)) this.engine?.folderRenamed(old, file.path)
			})
		)
		// Version history of every synced file, kept on the server: notes' earlier texts, other files' versions.
		const hasHistory = (file: TAbstractFile | null): file is TFile => file instanceof TFile && !!this.engine?.fileIdOf(file.path)
		plugin.addCommand({
			id: 'show-file-history',
			name: "Show this file's history",
			checkCallback: (checking) => {
				const file = app.workspace.getActiveFile()
				if (!hasHistory(file)) return false
				if (!checking) this.showHistory(file)
				return true
			}
		})
		plugin.registerEvent(
			app.workspace.on('file-menu', (menu, file) => {
				if (!hasHistory(file)) return
				menu.addItem((item) =>
					item
						.setTitle('Version history')
						.setIcon('history')
						.onClick(() => this.showHistory(file))
				)
			})
		)
		const refresh = () => {
			void this.bindings.refresh()
			this.refreshViews()
		}
		plugin.registerEvent(app.workspace.on('file-open', refresh))
		plugin.registerEvent(app.workspace.on('layout-change', refresh))
		// An editor waiting for its typing to be saved binds once the save is on disk (see EditorBindings).
		// (And both bindings note what Obsidian saved, for when the tab closes.)
		plugin.registerEvent(
			app.vault.on('modify', (file) => {
				this.bindings.fileSaved(file.path)
				this.views.fileSaved(file.path)
			})
		)
		plugin.registerEvent(
			app.vault.on('rename', (file, oldPath) => {
				this.bindings.fileRenamed(oldPath, file.path)
				this.views.fileRenamed(oldPath, file.path)
			})
		)
		plugin.registerInterval(window.setInterval(() => void this.engine?.syncNow(), RESCAN_MS))
		// Back on the network, or back in front (a phone unlocked, a laptop woken): reconnect and catch up now, rather
		// than at the end of the socket's backoff (up to 30 s) or at the next rescan.
		plugin.registerDomEvent(window, 'online', () => this.nudge())
		// Obsidian closing: its own event where it says so, and the window's for a window that just goes.
		// (Not a phone's app put away: that comes back, and its connection says the rest.)
		plugin.registerEvent(app.workspace.on('quit', () => this.engine?.goingAway()))
		plugin.registerDomEvent(window, 'pagehide', () => this.engine?.goingAway())
		// (The main window's document: the app is in front when it is.)
		const doc = window.document
		plugin.registerDomEvent(doc, 'visibilitychange', () => {
			if (doc.visibilityState !== 'visible') return
			this.nudge()
			// Back in front: the phone may have moved between Wi-Fi and mobile data, or crossed a border, meanwhile.
			void this.networkMoved()
		})
		// Wi-Fi to mobile data and back, as the phone's WebView reports it (Android; iOS has no such report).
		const connection = cellularReport()
		if (connection) {
			const moved = () => void this.networkMoved()
			connection.addEventListener('change', moved)
			plugin.register(() => connection.removeEventListener('change', moved))
		}
		if (Platform.isDesktopApp) this.answerOtherPrograms()
		if (Platform.isDesktopApp && Platform.isWin) this.keepPace()
		// The status bar says how far a long sync got (the first upload of a vault can take a while).
		plugin.registerInterval(window.setInterval(() => this.showProgress(), 1000))
		// The sync colour is the person's on the server too (comment authors see it). Sent once the colour picker
		// settles, not for each step of a drag; the engine skips a colour it already has.
		let colorTimer: number | null = null
		plugin.register(
			plugin.settings.onChange(() => {
				if (colorTimer !== null) window.clearTimeout(colorTimer)
				colorTimer = window.setTimeout(() => {
					colorTimer = null
					this.engine?.setColor(this.color() ?? '')
				}, 1000)
			})
		)
		plugin.register(() => colorTimer !== null && window.clearTimeout(colorTimer))
		plugin.registerObsidianProtocolHandler('oxidian-invite', (params) => {
			openSettings(this.plugin)
			new Notice(`Oxidian invite for vault "${params.vault}": finish joining in Oxidian's settings → Sync.`)
			this.pendingInvite = inviteLink(params.server, params.vault, params.code)
			// A join file's names belong to its own link, not to this one.
			this.pendingNames = {}
			this.emit()
		})
		plugin.registerObsidianProtocolHandler('oxidian-setup', (params) => {
			const setup = parseSetupLink(params)
			if (!setup) {
				new Notice('That Oxidian setup link is incomplete.')
				return
			}
			this.pendingSetup = setup
			openSettings(this.plugin)
			this.emit()
		})
		app.workspace.onLayoutReady(() => {
			// Sync with the pairing this device has, or a ready vault's join; after layout so the settings and notices can open.
			this.begin().catch(this.notStarted)
			// Setup's copy of Obsidian's localStorage goes once setup's own item reads back (see setup-backup.ts).
			// Inside a promise and last, so nothing it throws can stop sync's start or the join above.
			Promise.resolve()
				.then(() => {
					const backupPorts = this.setupBackupPorts()
					return backupPorts ? removeSetupBackup(backupPorts) : undefined
				})
				// REPORT: a tidy-up only; the copy stays for the next start, or setup's 30-day removal.
				.catch((e) => console.error("Oxidian: couldn't remove setup's copy of Obsidian's localStorage", e))
		})
	}

	/** What waits for this person to share it, told of in one line. */
	private readonly tellHeld = new TellHeld({
		held: async () => (await this.engine?.api.held()) ?? { files: [], folders: [], unread: [] },
		pathOf: (fileId) => this.engine?.pathOfFile(fileId) ?? null,
		told: () => (this.plugin.app.loadLocalStorage(HELD_TOLD_KEY) as string[] | null) ?? [],
		setTold: (keys) => this.plugin.app.saveLocalStorage(HELD_TOLD_KEY, keys.length ? keys : null),
		toldMade: () => (this.plugin.app.loadLocalStorage(MADE_TOLD_KEY) as ToldMade | null) ?? {},
		setToldMade: (all) => this.plugin.app.saveLocalStorage(MADE_TOLD_KEY, Object.keys(all).length ? all : null),
		now: () => Date.now(),
		notice: (text) => new Notice(text, 0),
		after: (ms, run) => {
			const timer = window.setTimeout(run, ms)
			return () => window.clearTimeout(timer)
		}
	})

	/** Programs on this computer may ask whether files have reached the server (asked.ts). Only where Oxidian runs on a computer. */
	private answerOtherPrograms(): void {
		const { plugin } = this
		const base = (plugin.app.vault.adapter as Partial<FileSystemAdapter>).getBasePath?.()
		const node = (window as unknown as { require?<T>(name: string): T }).require
		if (base === undefined || typeof node !== 'function') return
		const { createHash } = node<typeof import('node:crypto')>('crypto')
		const asks = new Asks({
			disk: askDisk(node<typeof import('node:fs')>('fs').promises, base),
			engine: () => this.engine,
			starting: () => !!this.device && this.startProblem === null && !this.held,
			sha256: () => {
				const hash = createHash('sha256')
				return { update: (bytes) => hash.update(bytes), digest: () => hash.digest('hex') }
			},
			now: () => Date.now()
		})
		plugin.registerInterval(window.setInterval(() => void asks.tick(), 1000))
	}

	/** Sync isn't slowed down while no window of Obsidian is seen (own-priority.ts). Without sync, the priority is left to Chromium. */
	private keepPace(): void {
		const node = (window as unknown as { require?<T>(name: string): T }).require
		if (typeof node !== 'function') return
		const own = new OwnPriority(node<ProcessPriority>('os'))
		this.plugin.registerInterval(window.setInterval(() => this.engine && own.tick(), PRIORITY_EVERY_MS))
	}

	/** Shows a synced file's earlier versions: a note's texts, or another file's versions. */
	showHistory(file: TFile): void {
		const { app } = this.plugin
		const modal = this.engine?.kindOf(file.path) === 'note' ? new NoteHistoryModal(app, this, file) : new HistoryModal(app, this, file)
		modal.open()
	}

	/** Shows the earlier texts of a note that was deleted. */
	showDeletedHistory(note: DeletedNote): void {
		new NoteHistoryModal(this.plugin.app, this, note).open()
	}

	/** An invite link opened from outside Obsidian, waiting for the user to confirm in settings. */
	pendingInvite = ''
	/** Names a join file brought with `pendingInvite` (typed in the setup program), to fill the join form with. */
	pendingNames: { personName?: string; deviceName?: string } = {}
	/** A fresh server's "Open in Obsidian" link, waiting for the user to finish setting up in settings. */
	pendingSetup: { server: string; code: string } | null = null

	/** Startup, or a try to do it again, while one runs: a second beside it could start sync, or join, twice. */
	private beginning: Promise<void> | null = null
	/**
	 * The pairing's sync may not start: this folder isn't known to be that pairing's (`settlePairing`). `why`, how often it was looked at,
	 * the timer that looks again where that may help, and the notice that says it.
	 */
	private held: { why: Held; tries: number; again: number | null; notice: Notice | null } | null = null
	/** What of that the person was told since Obsidian started: each thing once. */
	private readonly heldTold = new Set<string>()
	/** This device hasn't joined, as the link in the vault's join file leads nowhere: only another file helps. It is looked for now and then (`nudge`). */
	private linkIsDead = false
	/** How often sync was stopped here (not: failed to start). What began before the last time goes no further. */
	private stops = 0
	/** Settles, never rejecting, once the start that is under way is over (`start`). */
	private startEnd: Promise<unknown> = Promise.resolve()
	/** How often the folder that sync ran in was given an id again, since Obsidian started (`folderChanged`). */
	private marked = 0

	/**
	 * What this folder needs when Obsidian has opened it: the sync of the pairing this device has, once it's sure that the
	 * folder is that pairing's (`settlePairing`, which may let go of it), or else a ready vault's own join. Called again: a try
	 * to do it again.
	 * → KEY: the only way in which a pairing that was there before starts to sync by itself. (`start` alone is for one made just
	 *   now, and for a folder that the person says is this device's: `goOn`.)
	 * @throws what `start` throws, and what looking at the folder does: `startProblem` says why from then on
	 */
	begin(): Promise<void> {
		this.beginning ??= this.settleAndStart().finally(() => (this.beginning = null))
		return this.beginning
	}

	private async settleAndStart(): Promise<void> {
		if (this.engine) return
		const { stops } = this
		let settled: Settled
		try {
			settled = await settlePairing(this.settlePorts())
		} catch (e) {
			this.startProblem = e instanceof Error ? e.message : String(e)
			this.emit()
			throw e
		}
		// Oxidian was switched off meanwhile, or this device unpaired. Or the person said whose the folder is.
		if (this.stops !== stops || this.engine || this.starting) return
		if (settled.go === 'wait') return this.hold({ kind: 'waits', problem: settled.why })
		if (settled.go === 'hold') return this.hold(settled.at)

		this.release()
		if (this.device) return this.start(undefined, settled.folder)
		await this.joinFromFile()
		// (The Oxidian that was here before a reload was in the middle of the same join, and left its pairing to this one.)
		if (this.stops === stops && this.device && !this.engine && this.startProblem === null) await this.settleAndStart()
	}

	/** What `settlePairing` may do here. */
	private settlePorts(): SettlePorts {
		const { adapter } = this.plugin.app.vault
		return {
			...this.joinFilePorts(),
			adapter,
			known: async (pairing) => {
				const store = this.databases.open(storeOf(pairing))
				try {
					// (One that all of a person's vaults on a computer shared, once, may be another's: `StoreOfAnotherDevice`.)
					const owner = await store.get<string>(STORE_DEVICE)
					if (owner && owner !== pairing.device.deviceId) return { id: null, joinedCode: null }
					return { id: (await store.get<string>(STORE_FOLDER)) ?? null, joinedCode: (await store.get<string>(JOINED_CODE_HASH)) ?? null }
				} finally {
					await store.close()
				}
			},
			// (What the folder says of whom it was synced as stays: a link for anybody else asks about that, see `runJoinFile`.)
			letGo: () => saveDevice(this.plugin.app, null)
		}
	}

	/** Sync doesn't start, and the person is told why: in a notice that stays, as nobody opens the settings for it. */
	private hold(why: Held): void {
		const before = this.held
		if (before?.again) window.clearTimeout(before.again)
		const tries = (before?.tries ?? 0) + 1
		const again = mayPass(why) ? window.setTimeout(() => this.lookAgain(), askAgainMs(tries)) : null
		let notice = before?.notice ?? null
		if (!before || heldAbout(before.why) !== heldAbout(why)) {
			notice?.hide()
			notice = this.heldTold.has(heldAbout(why)) ? null : new Notice(heldNotice(why), 0)
			this.heldTold.add(heldAbout(why))
		}
		this.held = { why, tries, again, notice }
		this.emit()
	}

	/** Nothing keeps sync from starting any more, or there is no pairing to start. */
	private release(): void {
		if (this.held?.again) window.clearTimeout(this.held.again)
		this.held?.notice?.hide()
		this.held = null
	}

	/** Looks now whether sync may start, where something keeps it from that. */
	private lookAgain(): void {
		if (this.held) this.begin().catch(this.notStarted)
	}

	/**
	 * The device is back online, or Obsidian back in front: the server is tried now, whatever waits for it. A device whose join link led
	 * nowhere looks for another one: the person may have been getting it just now.
	 */
	private nudge(): void {
		this.engine?.nudge()
		if (this.held) this.held.tries = 0
		this.lookAgain()
		if (this.linkIsDead && !this.device) this.begin().catch(this.notStarted)
	}

	/**
	 * The person says that this folder is the one this device syncs, where that couldn't be told (`mayGoOn`): a join link that came with it goes,
	 * and sync starts.
	 * @throws what `start` throws, and what giving the folder an id does
	 */
	async goOn(): Promise<void> {
		// RECOVER: what a look at it throws is told where it was begun.
		await this.beginning?.catch(() => {})
		if (!this.held || !mayGoOn(this.held.why)) return
		const { stops } = this
		const folder = await goOnHere(this.settlePorts())
		if (this.stops === stops && !this.engine) await this.start(undefined, folder)
	}

	private readonly notStarted = (e: unknown, isTriedAgain = false): void => {
		// REPORT: a feature boundary (startup runs this unawaited). Unless it is tried again, sync stays off until Obsidian next starts.
		console.error('Oxidian: sync could not start', e)
		new Notice(`Oxidian: sync could not start (${e instanceof Error ? e.message : String(e)}). It tries again ${triedAgain(isTriedAgain)}.`, 0)
	}

	/**
	 * Starts syncing, when this device has joined a vault.
	 * @param takeFrom - a database this device shared with another one (moving to its own): its choices and the
	 *   records this folder proves are taken from it (`Ports.adoptFrom`); it is only read
	 * @param folder - the id of the folder that this was settled for (`Ports.folder`). In another one it doesn't start, and all is settled anew
	 * @throws what starting the engine throws; the engine is stopped and dropped first, so nothing syncs half-started
	 */
	start(takeFrom?: string, folder?: string | null): Promise<void> {
		const started = this.startNow(takeFrom, folder)
		// RECOVER: whoever asked for it is told; `beginAgain` only waits for its end.
		this.startEnd = started.catch(() => {})
		return started
	}

	/** `start` itself, also for the start that follows within one. */
	private async startNow(takeFrom?: string, folder?: string | null): Promise<void> {
		const { stops } = this
		this.startProblem = null
		this.startsAgain = false
		this.release()
		this.starting = true
		try {
			// (The updater may be writing Oxidian's files, which the start looks at: see `changeOwnCode`.)
			while (this.replacing) await this.replacing
			if (this.stops === stops) await this.startEngine(takeFrom, folder)
		} catch (e) {
			this.startProblem = e instanceof Error ? e.message : String(e)
			throw e
		} finally {
			this.starting = false
			this.emit()
		}
	}

	/** Why sync couldn't start on this device, when nothing has started it since: only an update of Oxidian may help. */
	startProblem: string | null = null
	/** And it is tried again by itself (`beginAgain`). */
	private startsAgain = false
	/** Sync is starting: nothing it says of itself yet means anything. */
	starting = false
	/** Why the vault this device came with couldn't join by itself, as the person was told (its join file, see join-file.ts). */
	private joinNote: string | null = null

	/** Whether sync runs on this device, and what it waits for. */
	get stand(): SyncStand {
		return standOf({ joined: !!this.device, note: this.joinNote, held: this.held?.why ?? null, starting: this.starting, problem: this.startProblem, isTriedAgain: this.startsAgain, progress: this.progress })
	}

	private async startEngine(takeFrom?: string, folder?: string | null): Promise<void> {
		const state = this.device
		if (!state || this.engine) return
		const { app } = this.plugin
		const { stops } = this
		const settings = this.plugin.settings.data.sync
		this.store = this.databases.open(storeOf(state))
		const shared = takeFrom ? this.databases.open(takeFrom) : null
		const engine = new SyncEngine({
			...engineOptions(state, settings, app.vault.configDir),
			fs: new ObsidianVaultFs(app, Platform.isDesktopApp),
			store: this.store,
			keys: keysFrom(state.keys),
			fetch: (input, init) => fetch(input, init),
			socket: (url) => new WebSocket(url) as unknown as SocketLike,
			build: this.plugin.manifest.version,
			merges: this.merges,
			transfers: Platform.isMobile ? LIMITS.transfersMobile : LIMITS.transfersDesktop,
			ownCodeByUpdaterOnly: !Platform.isDesktopApp,
			folderChanged: (change) => {
				// (Being stopped already: the next start finds out.)
				if (this.stops !== stops) return false
				if (change === 'bare' && !mayMark()) return false
				void this.folderChanged(change, engine)
				return true
			},
			deletedBy: (path) => this.deletedBy(path),
			madeBy: (path) => this.ownMakes?.by(path) ?? null,
			savedHere: async (path, text) => (await this.ownSaves?.saved(path, text)) ?? null,
			// Timings of each file operation (vault event, commit sent and answered, push heard, entry applied), for
			// finding where a slow one waited: in the developer console at its Verbose level.
			trace: (event, fields) => console.debug(`Oxidian sync: ${event} ${new Date(fields.at).toISOString().slice(11, 23)}`, fields),
			// Only a phone is ever on mobile data; a computer reads neither file.
			...(Platform.isMobile
				? {
						network: () => this.networkNow(),
						mobileData: async () => {
							await this.readNetwork()
							return readMobileData(app.vault.adapter)
						}
					}
				: {}),
			...(shared ? { adoptFrom: shared } : {}),
			...(folder === undefined ? {} : { folder })
		})
		this.engine = engine
		const pluginSync = new PluginSync(app, this.plugin.manifest.id, () => engine.progress.state === 'syncing', {
			notify: (message, sticky) => new Notice(message, sticky ? 0 : undefined),
			isMobile: Platform.isMobile,
			// Only its code: a cache file that can't be written here mustn't hold a plugin back.
			waiting: (dir) => engine.waitingUnder(dir, (p) => pluginCodeDir(p, app.vault.configDir) !== null)
		})
		this.pluginSync = pluginSync
		let admin: boolean | null = null
		let wasConnected = false
		pluginSync.watchLocal(() => {
			// A plugin installed, updated, enabled or removed here goes out within seconds, not at the next rescan
			// (after Obsidian's own delayed save, about a second).
			if (this.localPluginTimer !== null) window.clearTimeout(this.localPluginTimer)
			this.localPluginTimer = window.setTimeout(() => {
				this.localPluginTimer = null
				void this.engine?.syncNow()
			}, 2500)
			void (async () => {
				admin ??= (await this.whoAmI().catch(() => null))?.admin ?? null
				if (admin === false) new Notice("This vault's plugins are managed by its admins: your change goes back to the shared setup when sync runs.")
			})()
		})
		const notTaken = (this.notTaken = new NotTaken({
			configDir: app.vault.configDir,
			mayOnlyRead: (path) => engine.mayOnlyRead(path),
			// → KEY: until it's clicked away, also when it's said as sync stops, as for an update that starts by itself: nobody may be there,
			//   and nothing else says where their version is. (Obsidian leaves it on the screen when Oxidian stops: read in 1.16.2.)
			notice: (text, stays) => new Notice(text, stays ? 0 : undefined),
			now: () => Date.now(),
			after: (ms, run) => {
				const timer = window.setTimeout(run, ms)
				return () => window.clearTimeout(timer)
			}
		}))
		this.offStopped = [
			engine.on('file-removed', ({ path, reason }) => {
				if (reason === 'deleted') new Notice(`${path} was deleted.`)
				else if (!notTaken.closed(path)) new Notice(`${path} is no longer shared with you.`)
			}),
			engine.on('refused', (refused) => notTaken.refused(refused)),
			engine.on('unsaved', (kept) => notTaken.unsaved(kept)),
			() => notTaken.end()
		]
		this.offEngine = [
			// (`updates` is made after sync, and before any engine.)
			offerSelfUpdates(engine, this.plugin, this.plugin.updates?.byItself ?? null),
			engine.on('remote-file', ({ path }) => pluginSync.remoteFile(path)),
			engine.on('status', ({ state, connected }) => {
				this.setState(state)
				if (state !== 'paused') this.question.over()
				const { conflictCap } = engine.progress
				if (conflictCap) this.clashes.now(conflictCap)
				else this.clashes.over()
				// Editors whose note couldn't be opened (offline, not synced yet) bind once sync connects.
				if (connected && !wasConnected && this.bindings.waiting) void this.bindings.refresh()
				if (connected && !wasConnected) void this.letIn(engine)
				wasConnected = connected
			}),
			engine.on('conflict', ({ path, copy }) => new Notice(`Sync kept both versions of ${path}; the other is ${copy}.`)),
			engine.on('stays', ({ path }) => new Notice(`Sync: ${path} was deleted elsewhere. Changes made to it on this device hadn’t been sent yet, so it stays, with them in it.`)),
			engine.on('paused', ({ deletes, known }) => {
				this.setState('paused')
				const answers = {
					bringBack: () => void this.bringBack().catch((e: unknown) => new Notice(`Sync couldn't bring them back: ${e instanceof Error ? e.message : String(e)}`)),
					deleteForAll: () => this.confirmDeletes()
				}
				this.question.ask(engine.progress.missing ?? { files: deletes, folder: null }, !known, (missing) => askAboutMissing(missing, answers))
			}),
			engine.on('waits-to-be-shared', () => this.tellHeld.soon()),
			engine.on('replaced', ({ path }) => this.tellHeld.gone(path)),
			engine.on('config-adopted', ({ files, backup }) =>
				new Notice(
					`Sync: this device took the vault's settings. Its own ${files.length} differing settings file${files.length === 1 ? '' : 's'} (plugins, themes and the like) are kept in ${backup}, which doesn't sync.`,
					0
				)
			),
			engine.on('plugin-waiting', ({ plugin, files, reason }) =>
				new Notice(
					reason === 'write'
						? `Sync: the update of plugin "${plugin}" can't be put in place: ${files.join(', ')} can't be written on this device (read-only, or open in another program?). It keeps running its old version here until then.`
						: `Sync: the update of plugin "${plugin}" is waiting${files.length ? ` for ${files.join(', ')}` : ''}, which hasn't synced to this device yet. If an old version of it is here, that keeps running until then. See Settings → Oxidian → Sync → Status.`
				)
			),
			engine.on('notice', (notice) => new Notice(personNoticeText(notice), 0)),
			engine.on('removed', ({ at, by, byRecovery }) => {
				// This folder no longer syncs: the phone app must stop reading its notes as the vault's (paired-file.ts).
				void this.unmarkPaired()
				void this.removedHere(engine)
				new Notice(
					`Sync: this device was removed from the vault${by ? ` by "${by}"` : ''}${at ? ` (${new Date(at).toLocaleString()})` : ''}. ${
						byRecovery
							? 'That device had joined as you with your recovery link. If it wasn\'t you, your link was used by someone else: ask an admin of the vault to remove that device, and make a new recovery link from a device you trust.'
							: 'Files stay on this device; it no longer syncs.'
					}`,
					0
				)
			}),
			engine.on('conflict-cap', ({ path }) => {
				const { conflictCap } = engine.progress
				if (conflictCap && this.clashesAsked.mayAsk(path, Date.now())) this.clashes.ask(conflictCap, true, (now) => askAboutClashes(now, () => this.allowConflicts()))
			}),
			// A reader's editor that isn't bound is kept read-only from what the engine knows (see EditorBindings).
			engine.on('read-only', () => void this.bindings.refresh()),
			engine.on('error', ({ message, path }) => console.warn('Oxidian sync:', path ?? '', message)),
			engine.on('note-created', () => {
				void this.bindings.refresh()
				this.refreshViews()
			}),
			engine.on('folder-reset', (reset) => {
				console.warn('Oxidian: sync started over for this folder', reset)
				// (It stays: Obsidian may still be starting, and a notice of a few seconds is gone before anybody reads it.)
				new Notice(startedOverText(reset), 0)
			}),
			engine.on('kept-aside', ({ path, copy }) => new Notice(`Sync: ${path} was to leave this device. What was in it isn't in the vault, so it's kept in ${copy}.`, 0))
		]
		try {
			await engine.start()
		} catch (e) {
			await shared?.close()
			// PROPAGATE, after dropping the engine: its timers and editors must not sync a half-started engine. Only
			// this one: an unpair or a restart meanwhile may have replaced it.
			if (this.engine === engine) await this.dropEngine()
			// A database from before pairings had their own, which another device of this person (another vault
			// folder) took first: this pairing gets one of its own, and starts from the server (nothing is deleted).
			if (e instanceof StoreOfAnotherDevice && !state.store) {
				console.warn(`Oxidian: this vault's sync database is another device's (${e.owner}); this device gets its own.`)
				saveDevice(this.plugin.app, newPairing(state))
				return this.startNow(storeOf(state), folder)
			}
			// (It is waited for by nobody: it waits for this start's end itself. Stopped meanwhile, whoever stopped it decides what follows.)
			if (e instanceof FolderReplaced) return this.stops === stops ? void this.folderChanged('other', engine) : undefined
			throw e
		}
		await shared?.close()
		void this.markPaired(state)
		this.bindings.resume()
		await this.bindings.refresh()
		await this.views.refresh()
		this.emit()
		if (welcomesSetupPairing(engine.newStore, state.joined, this.pairedHere, !!takeFrom)) void this.welcomeSetupPairing(engine, state)
	}

	/** Waits until the pairing can't get lost any more (`letIn`), or asks again about a join file after a removal (`removedHere`). */
	private joinTimer: number | null = null

	/**
	 * The server let this device in. What it could join with again, the join file and the keys, goes, once the pairing can't get lost any more either
	 * (`JoinKeys`). Never throws.
	 */
	private async letIn(engine: SyncEngine): Promise<void> {
		const { device } = this
		if (!device) return
		const { adapter } = this.plugin.app.vault
		try {
			const ms = await this.joinKeys.unsettledFor(device.keys)
			if (this.engine !== engine) return
			if (ms > 0) {
				if (this.joinTimer !== null) window.clearTimeout(this.joinTimer)
				this.joinTimer = window.setTimeout(() => void this.letIn(engine), ms)
				return
			}
			// (Not one that came with another folder, put here since.)
			const here = await folderIdHere(adapter)
			if (here && here === (await this.store?.get<string>(STORE_FOLDER))) await dropJoinFile(adapter)
			await this.joinKeys.forget(device.keys)
		} catch (e) {
			// REPORT: a tidy-up. The next time the server lets this device in, it's done.
			console.error("Oxidian: couldn't tidy up after joining", e)
		}
	}

	/**
	 * The server took this device out of the vault. A join file in the folder may let it in again, as the person it was (`afterRemoval`). Never throws.
	 */
	private async removedHere(engine: SyncEngine, tries = 1): Promise<void> {
		// (Nothing to tidy up after: it isn't in the vault any more.)
		if (this.joinTimer !== null) window.clearTimeout(this.joinTimer)
		this.joinTimer = null
		try {
			const then = await afterRemoval(this.settlePorts())
			if (this.engine !== engine) return
			if (then === 'wait') this.joinTimer = window.setTimeout(() => void this.removedHere(engine, tries + 1), askAgainMs(tries))
			if (then !== 'join') return
			await this.beginAgain(async () => this.settlePorts().letGo())
		} catch (e) {
			// REPORT: the Sync page goes on saying that this device was removed. The next start tries again.
			console.error('Oxidian: joining again after this device was removed failed', e)
		}
	}

	/**
	 * The folder isn't the one any more that sync started in, or has lost its id (`Ports.folderChanged`): sync ends, also in the notes that are
	 * open, and whose the folder is gets settled from the start, as when Obsidian opens it. Never throws.
	 * → KEY: an id that was only lost is given back first, with what says whose the folder is: otherwise a vault that is all right would be held.
	 *   Sync starts over there. What went missing along with the id comes back, and is deleted for nobody.
	 */
	private async folderChanged(change: FolderChange, engine: SyncEngine): Promise<void> {
		console.warn('Oxidian: the vault folder changed while sync ran:', change)
		// (Where something takes it away again and again, the person is asked. Nothing goes round in circles.)
		const isMarked = change === 'bare' && this.marked++ < MARKED_MOST
		try {
			await this.beginAgain(async () => {
				if (isMarked) await markAgain(this.settlePorts(), { look: () => engine.idless(), mayMark })
			})
		} catch (e) {
			this.notStarted(e)
		}
	}

	/**
	 * Ends the sync that runs, and begins from the start. What fails of that is told once, and tried again by itself: it ran until just now, and on a
	 * phone Obsidian stays open for days.
	 * @param first - what is done in between, with nothing at work in the folder. Done again with each try
	 * @throws what ending it throws
	 */
	private async beginAgain(first: () => Promise<void>): Promise<void> {
		const stopped = this.stopEngine()
		// → KEY: before that is waited for, which takes as long as the server does. Oxidian switched off meanwhile begins nothing any more: its next
		//   instance is at work in this folder by then.
		const { stops } = this
		await stopped
		// (The start that the engine came of may be in its last steps: `begin` would do nothing beside it.)
		await this.beginning?.catch(() => {})
		await this.joining
		await this.startEnd
		for (let tries = 1; this.stops === stops && !this.engine; tries++) {
			try {
				await first()
				if (this.stops === stops) await this.begin()
				return
			} catch (e) {
				if (this.stops !== stops) return console.error('Oxidian: sync could not start, and was switched off since', e)
				if (tries === 1) this.notStarted(e, true)
				this.startProblem ??= e instanceof Error ? e.message : String(e)
				this.startsAgain = true
				this.emit()
				await new Promise((resolve) => window.setTimeout(resolve, askAgainMs(tries)))
			}
		}
	}

	/** This plugin made a pairing since Obsidian started (and said what it had to say about it). */
	private pairedHere = false

	/**
	 * Tells a phone app on this device which vault this folder syncs, as whom (paired-file.ts). Never throws.
	 * → KEY: only in the folder that sync started in. Another one may have been put here meanwhile, and would pass for this pairing's from then on.
	 */
	private async markPaired(state: DeviceState): Promise<void> {
		const { adapter } = this.plugin.app.vault
		const { store } = this
		try {
			const here = await folderIdHere(adapter)
			if (here && here === (await store?.get<string>(STORE_FOLDER))) await writePairedFile(adapter, state.device)
		} catch (e) {
			// REPORT: sync goes on; a phone app here just keeps reading this vault's notes from the server.
			console.error("Oxidian: couldn't write this folder's pairing for the phone app", e)
		}
	}

	/** Removes that marker (this device no longer syncs the folder). Never throws. */
	private async unmarkPaired(): Promise<void> {
		try {
			await removePairedFile(this.plugin.app.vault.adapter)
		} catch (e) {
			// REPORT: a phone app here may go on reading this folder's notes until it sees they're behind the server's.
			console.error("Oxidian: couldn't remove this folder's pairing marker for the phone app", e)
		}
	}

	/**
	 * The first start of a pairing the setup program made: the welcome and the recovery-link reminder the plugin's
	 * own join gives (see `join`). Never throws.
	 */
	private async welcomeSetupPairing(engine: SyncEngine, state: DeviceState): Promise<void> {
		// RECOVER: without an answer the welcome just doesn't name the person.
		const me = await this.whoAmI().catch(() => null)
		new Notice(setupWelcomeMessage(state.deviceName, me?.name))
		await this.remindRecoveryLink(engine)
	}

	/** Tells the person when they have no recovery link (a recovery link works once). Never throws. */
	private async remindRecoveryLink(engine: SyncEngine | null): Promise<void> {
		// RECOVER: an unanswered check says nothing; the Recovery section in settings shows the same.
		const recovery = await engine?.api.recovery().catch(() => null)
		if (recovery && recovery.created === null)
			new Notice('Sync: you have no recovery link. Make one in Settings → Oxidian → Sync → Recovery link, and keep it somewhere safe.', 0)
	}

	/**
	 * Stops syncing, as Oxidian is switched off or about to be reloaded. A join that is just using its code is waited for: the pairing it brings is
	 * kept then, for the next start to go on with (`paired`).
	 */
	async stop(): Promise<void> {
		await this.stopEngine()
		await this.joining
	}

	private stopEngine(): Promise<void> {
		// Another start may follow, in another instance of Oxidian too: this one's updater must not write beside its sync.
		this.startProblem = null
		this.startsAgain = false
		this.stops++
		return this.dropEngine()
	}

	/** Ends the engine and all that goes with it. What was begun here goes on: a join, say, whose person is told that sync couldn't start. */
	private async dropEngine(): Promise<void> {
		this.release()
		if (this.joinTimer !== null) window.clearTimeout(this.joinTimer)
		this.joinTimer = null
		// First, before anything is awaited: the plugin may be unloading (closed, or updating itself).
		this.progressNotice.close()
		this.question.over()
		this.clashes.over()
		this.pluginSync?.unload()
		this.pluginSync = null
		if (this.localPluginTimer !== null) window.clearTimeout(this.localPluginTimer)
		this.localPluginTimer = null
		this.tellHeld.end()
		const { notTaken, offStopped } = this
		this.notTaken = null
		this.offStopped = []
		notTaken?.end()
		this.bindings.unbindAll()
		this.views.unbindAll()
		for (const off of this.offEngine) off()
		this.offEngine = []
		await this.engine?.stop()
		this.engine = null
		await this.store?.close()
		this.store = null
		this.setState('off')
		for (const off of offStopped) off()
	}

	/** The deployer's first device: creates the vault on the server and makes this person its first admin. */
	/** `auth`: the claim code from a fresh server's setup page, or a setup key configured on the server. */
	async setup(
		server: string,
		vault: string,
		auth: { claimCode?: string; setupKey?: string },
		personName: string,
		deviceName: string
	): Promise<void> {
		const { stops } = this
		const keys = await generateKeys()
		// Before the server is asked: nothing that can fail stands between the new vault and keeping its pairing.
		await ownFolderId(this.plugin.app.vault.adapter)
		const device = await setupVault(fetch, server, vault, { ...auth, personName, deviceName }, keysFrom(keys))
		this.pendingSetup = null
		await this.paired({ device, keys, deviceName }, undefined, stops)
	}

	/**
	 * Joins with an invite link (`obsidian://oxidian-invite?…`, or a join page address): a new person, or another
	 * device of an existing one. A ready vault's join file stays for a while (`letIn`).
	 */
	async join(link: string, deviceName: string, personName?: string): Promise<void> {
		const invite = parseInvite(link)
		if (!invite) throw new Error('That is not an Oxidian invite link.')
		const { stops } = this
		const joined = joinWith(
			{
				adapter: this.plugin.app.vault.adapter,
				claim: (inv, name, person) => this.claim(inv, name, person),
				paired: (state, joinedCodeHash) => {
					this.pendingInvite = ''
					this.pendingNames = {}
					return this.paired(state, joinedCodeHash, stops)
				}
			},
			invite,
			deviceName,
			personName
		)
		// RECOVER: whoever asked for the join is told; `stop` only waits for its end.
		this.joining = joined.catch(() => {})
		await joined.finally(() => (this.joining = null))
		// A recovery link works once: after using one (or with none), the next is made here.
		await this.remindRecoveryLink(this.engine)
	}

	/**
	 * Uses a join code, with the keys it was asked for with before, if it was.
	 * @throws what claiming throws, and giving the folder its id or keeping the keys: the code isn't used then
	 */
	private async claim({ server, vault, code }: Invite, deviceName: string, personName?: string): Promise<{ device: DeviceState['device']; keys: DeviceState['keys'] }> {
		const folder = await ownFolderId(this.plugin.app.vault.adapter)
		const keys = await this.joinKeys.for(code, this.placeOf(folder))
		try {
			return { device: await claimInvite(fetchWithin(this.claimMs), server, vault, { code, personName, deviceName }, keysFrom(keys)), keys }
		} catch (e) {
			// (It was another device's, then: to these keys the server would have given its answer again.)
			if (e instanceof SyncError && e.code === 'invite-used') await this.joinKeys.forget(keys)
			throw e
		}
	}

	/** This vault as Obsidian has it open, for `JoinKeys`: null where Obsidian doesn't say which one it is. */
	private placeOf(folder: string): JoinPlace | null {
		const { appId } = this.plugin.app as unknown as { appId?: unknown }
		return typeof appId === 'string' && appId ? { vault: appId, folder } : null
	}

	/** A join under way, from before its code is used until sync has started with the pairing. */
	private joining: Promise<void> | null = null
	/** How long a join waits for the server's answer, in ms. Tests replace it. */
	claimMs = 30_000

	// ── A ready vault's join file (see join-file.ts) ──

	/**
	 * On startup: when this vault holds a join file and this device hasn't joined a vault yet, joins with it as an
	 * `oxidian-invite` link would — by itself for a device code, or a new person whose name the setup program
	 * asked; through the join form otherwise. Does nothing on a paired device. Never throws.
	 */
	private async joinFromFile(): Promise<void> {
		try {
			const end = await runJoinFile(this.joinFilePorts())
			// (None now: it may just be on its way.)
			if (end !== 'none') this.linkIsDead = end === 'dead'
		} catch (e) {
			// REPORT: a feature boundary (startup runs this unawaited). The file stays, so the next start tries again.
			console.error('Oxidian: joining with the join file failed', e)
			new Notice(`Oxidian couldn't use this vault's join file: ${e instanceof Error ? e.message : String(e)}`, 0)
		}
	}

	/**
	 * What the join file's steps may do here. Whether this device has joined is read from the device store by the
	 * steps themselves (`ports.app`), so this call site has no pairing of its own to get wrong.
	 */
	private joinFilePorts(): JoinFilePorts {
		const { app } = this.plugin
		const { stops } = this
		return {
			app,
			adapter: app.vault.adapter,
			isOver: () => this.stops !== stops,
			fetch: (url) => fetch(url, { cache: 'no-store' }),
			yaosEnabled: () => this.yaosEnabled(),
			deviceName: () => this.defaultDeviceName(),
			join: (link, deviceName, personName) => this.join(link, deviceName, personName),
			ask: (link, message, names) => this.askToJoin(link, message, names),
			onPhone: Platform.isMobile,
			triedWith: async (code) => {
				const here = await folderIdHere(app.vault.adapter)
				return here ? this.joinKeys.triedWith(code, this.placeOf(here)) : null
			},
			notify: (message, sticky) => {
				// (Found again as it was: it has been told.)
				if (sticky && message === this.joinNote) return
				// (What stays on the screen is what went wrong: settings go on saying it once it's closed.)
				if (sticky) this.joinNote = message
				new Notice(message, sticky ? 0 : undefined)
				this.emit()
			}
		}
	}

	/** Opens the join form with `link` (and any names the join file has) filled in, and tells the person what's left. */
	private askToJoin(link: string, message: string, names: { personName?: string; deviceName?: string }): void {
		// (Settings go on saying why, once the notice is closed.)
		this.joinNote = message
		this.pendingInvite = link
		this.pendingNames = names
		openSettings(this.plugin)
		new Notice(message, 0)
		this.emit()
	}

	/** YAOS is switched on in this vault (Obsidian has no public call for this). */
	private yaosEnabled(): boolean {
		return (this.plugin.app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins?.enabledPlugins?.has('yaos') ?? false
	}

	// ── Switching from YAOS ──

	private yaosDeps(): YaosDeps {
		const app = this.plugin.app
		const adapter = app.vault.adapter
		return {
			configDir: app.vault.configDir,
			exists: (p) => adapter.exists(p),
			removeFolder: (p) => adapter.rmdir(p, true),
			plugins: ((app as unknown as { plugins?: YaosDeps['plugins'] }).plugins ?? null) as YaosDeps['plugins'],
			databases: typeof indexedDB !== 'undefined' && 'databases' in indexedDB ? () => indexedDB.databases() : undefined,
			deleteDatabase
		}
	}

	yaosState(): Promise<YaosState> {
		return yaosState(this.yaosDeps())
	}

	/** The conflict files YAOS left in the vault, to merge or delete before switching. */
	yaosConflicts(): string[] {
		return this.plugin.app.vault.getFiles().map((f) => f.path).filter(isYaosConflict).sort()
	}

	removeYaos() {
		return removeYaos(this.yaosDeps())
	}

	/** On a computer: copies the vault next to its folder (never inside it, where it would sync). Returns where. */
	async backUpVault(): Promise<string> {
		const base = (this.plugin.app.vault.adapter as unknown as { getBasePath?(): string }).getBasePath?.()
		const req = (window as unknown as { require?: (m: string) => unknown }).require
		if (!base || !req || Platform.isMobile) throw new Error('A backup can only be made here on a computer. Back the vault up on your computer, or with your phone\'s own backup.')
		const fs = req('fs') as { promises: { cp(src: string, dest: string, o: { recursive: true; errorOnExist: true; force: false; filter(src: string): boolean }): Promise<void> } }
		const dest = backupFolder(base, new Date())
		await fs.promises.cp(base, dest, { recursive: true, errorOnExist: true, force: false, filter: (src) => !backupSkips(src.split(/[\\/]/).pop() ?? '') })
		return dest
	}

	/** A new recovery link for the person signed in here; the one before stops working. */
	async recoveryLink(): Promise<{ link: string; created: number }> {
		const state = this.device
		if (!state || !this.engine) throw new Error('Sync is not set up on this device.')
		const { code, created } = await this.engine.api.createRecovery()
		return { link: inviteLink(state.device.server, state.device.vault, code), created }
	}

	/**
	 * Makes a one-time join link: for a new person, or for a new device of `personId` (this device's person when
	 * left out; someone else's needs an admin). On a server with join pages it's the page's address, which works
	 * before Oxidian is installed; on older ones, an `obsidian://oxidian-invite` link.
	 * @throws when a link for someone else's device is asked of a server too old to make one (it would quietly
	 *   make a link for this person instead)
	 */
	async invite(kind: 'person' | 'device', personId?: string): Promise<string> {
		const state = this.device
		if (!state || !this.engine) throw new Error('Sync is not set up on this device.')
		const version = (await this.serverVersion())?.version ?? null
		const joinPages = hasJoinPage(version)
		const forSomeoneElse = kind === 'device' && personId !== undefined && personId !== state.device.personId
		if (forSomeoneElse && !joinPages)
			throw new Error(
				version === null
					? "Couldn't reach your server to make the link. Try again in a moment."
					: "Your server is too old to make a link for someone else's device. Update it first (Settings → Oxidian → Updates)."
			)
		const to = joinPages ? { personId: kind === 'device' ? personId : undefined, vaultName: this.plugin.app.vault.getName() } : {}
		const code = await this.engine.api.invite(kind, false, undefined, to)
		return shareLink({ server: state.device.server, vault: state.device.vault, code }, version)
	}

	/** An open link's join page address again, to show or copy (open links are only listed by servers with join pages). */
	openLink(code: string): string {
		const state = this.device
		if (!state) throw new Error('Sync is not set up on this device.')
		return joinUrl({ server: state.device.server, vault: state.device.vault, code })
	}

	/** Cancels an unused link, named by its id (`OpenInvite.id`) or its code: its maker or an admin may. */
	async cancelInvite(idOrCode: string): Promise<void> {
		if (!this.engine) throw new Error('Sync is not set up on this device.')
		await this.engine.api.cancelInvite(idOrCode)
	}

	/** Settings' People list: everyone, their devices and their unused links, as this device's person may see them. */
	async people(): Promise<PeopleList> {
		const state = this.device
		if (!state || !this.engine) throw new Error('Sync is not set up on this device.')
		const api = this.engine.api
		const [{ people, devices }, version] = await Promise.all([api.people(), this.serverVersion()])
		// Servers before join pages can't list open links (and their links can't be shown again anyway).
		const invites = hasJoinPage(version?.version ?? null) ? await api.openInvites() : []
		return peopleList({ people, devices, invites }, state.device, Date.now())
	}

	/**
	 * A pairing link for the companion phone app, shown as a QR code. Its key reads whatever this person may
	 * (sharing rules apply), through its own subscriptions only, and makes small widget edits; the phone
	 * downloads just what its calendar, widgets and chosen notes need.
	 */
	async pairPhone(): Promise<string> {
		const state = this.device
		if (!state || !this.engine) throw new Error('Sync is not set up on this device.')
		const api = this.engine.api
		const code = await phoneInvite((folders) => api.invite('widget', false, folders))
		return phonePairLink(state.device.server, state.device.vault, code, this.plugin.app.vault.getName())
	}

	/** This person's paired phone apps (widget keys). */
	async phones(): Promise<Device[]> {
		const state = this.device
		if (!state || !this.engine) return []
		const { devices } = await this.engine.api.people()
		return devices.filter((d) => d.kind === 'widget' && !d.revoked && d.personId === state.device.personId)
	}

	/**
	 * The paired phones' latest reminder reports, for "Only when my phone isn't reminding me".
	 * Null when sync isn't set up or the server can't be reached, so the caller rings rather than stays quiet.
	 */
	async phoneReminderStatus(): Promise<{ phones: { deviceId: string; name: string; on: boolean; plannedUntil: number | null; at: number; ruleViews?: RuleViews }[] } | null> {
		if (!this.engine) return null
		try {
			return { phones: await this.engine.api.reminderStatus() }
		} catch (e) {
			// RECOVER: unknown phone state means "not reminding", so the computer still rings. Logged, not thrown.
			console.warn("Oxidian: could not read the phone app's reminder status", e)
			return null
		}
	}

	/** The vault's notes, for previewing sharing rules. */
	async noteTexts(): Promise<NoteText[]> {
		const vault = this.plugin.app.vault
		return Promise.all(vault.getMarkdownFiles().map(async (f) => ({ path: f.path, text: await vault.cachedRead(f) })))
	}

	/**
	 * Leaves the vault on this device: stops syncing, forgets the pairing, and deletes the engine's database when it
	 * is this pairing's own (an older shared one may still serve another vault folder of the same person).
	 * → KEY: a join file in the folder goes too, whoever it is for: with no pairing, this device would join with it by itself at the next start,
	 *   and what is in the folder would be that person's.
	 * → KEY: the folder gets another id. Obsidian writes to the disk with a delay that the pairing is gone, so it may be found here again after
	 *   somebody else has joined in this folder: it isn't its own any more then.
	 */
	async unpair(): Promise<void> {
		const state = this.device
		const { adapter } = this.plugin.app.vault
		await this.stopEngine()
		this.joinNote = null
		this.linkIsDead = false
		await dropJoinFile(adapter)
		saveDevice(this.plugin.app, null)
		await renewFolderId(adapter).catch((e: unknown) => {
			// RECOVER: this device is unpaired all the same. Only the guard against what Obsidian hasn't written yet is missing.
			console.error("Oxidian: could not give the folder another id after unpairing", e)
		})
		await this.unmarkPaired()
		if (state)
			await this.joinKeys.forget(state.keys).catch((e: unknown) => {
				// RECOVER: without the join file nothing asks for them.
				console.error("Oxidian: could not forget a join's keys after unpairing", e)
			})
		if (state?.store)
			await this.databases.remove(state.store).catch((e: unknown) => {
				// RECOVER: the name is this pairing's alone, so a leftover is never found again; it only takes space.
				console.error('Oxidian: could not delete the sync database after unpairing', e)
			})
		this.emit()
	}

	/** The connected server's release, and whether its repository may update it on its schedule. */
	async serverHealth(): Promise<{ version: string; autoUpdate: boolean; protocol: number | null; repo?: string } | null> {
		const state = this.device
		if (!state) return null
		try {
			const body = (await (await fetch(`${state.device.server}/api/health`, { cache: 'no-store' })).json()) as {
				version?: string
				autoUpdate?: boolean
				protocol?: number
				repo?: string
			}
			return { version: body.version ?? '0.0.0', autoUpdate: body.autoUpdate !== false, protocol: body.protocol ?? null, ...(typeof body.repo === 'string' ? { repo: body.repo } : {}) }
		} catch {
			return null
		}
	}

	/** The connected server's release, and whether a newer one exists (the user then syncs their fork). */
	async serverVersion(): Promise<{ version: string; outdated: boolean } | null> {
		const state = this.device
		if (!state) return null
		try {
			const res = await fetch(`${state.device.server}/api/health`)
			const body = (await res.json()) as { version?: string }
			const version = body.version ?? '0.0.0'
			return { version, outdated: olderVersion(version, SERVER_VERSION) }
		} catch {
			return null
		}
	}

	/**
	 * This device's person, as comments write it (`by`, `name`): the sync person id and the name others see on the
	 * cursor. Null when this device hasn't joined a vault (comments are then written as `local`).
	 */
	identity(): { personId: string; name: string } | null {
		const state = this.device
		if (!state) return null
		return { personId: state.device.personId, name: this.plugin.settings.data.sync.displayName || state.deviceName }
	}

	/** This person's cursor colour, as chosen or worked out for them; null when this device hasn't joined a vault. */
	color(): string | null {
		const personId = this.device?.device.personId
		return personId === undefined ? null : personColor(this.plugin.settings.data.sync.color, personId)
	}

	/** What sync is doing now, or null when it's off. */
	get progress(): SyncProgress | null {
		return this.engine?.progress ?? null
	}

	/**
	 * Runs `run`, which writes Oxidian's own files in this synced vault (its updater), while sync leaves them alone: see
	 * `SyncEngine.changeOwnCode`.
	 * → KEY: where sync couldn't start, or may not yet, `run` runs all the same. Nothing else writes there then, and a
	 *   version whose sync can't start would otherwise be one no device ever gets out of. A start waits for it.
	 * @param asked - the person asked for it just now: it doesn't wait for a long sync to end
	 * @throws what `run` throws, or that sync hasn't started yet (it starts with Oxidian: nothing may change the files it
	 *   is about to look at)
	 */
	async changeOwnCode<T>(run: (coming: boolean, isExpected: () => boolean) => Promise<T>, asked = false): Promise<T> {
		if (this.engine) return this.engine.changeOwnCode(run, asked)
		if (this.startProblem === null && !this.held) throw new Error("Sync isn't running on this device yet.")
		const done = this.changeWithoutSync(run, asked)
		// RECOVER: whoever asked for it is told what went wrong; a start only waits for its end.
		const replacing = done.then(() => {}, () => {}).finally(() => {
			if (this.replacing === replacing) this.replacing = null
		})
		this.replacing = replacing
		return done
	}

	/** The person asks for what waits for its turn in `changeOwnCode` by itself: it needn't wait for a long sync to end any more. */
	hurryOwnCode(): void {
		this.engine?.hurryOwnCode()
	}

	/** Oxidian's own files are being replaced while no sync runs here. */
	private replacing: Promise<void> | null = null

	private async changeWithoutSync<T>(run: (coming: boolean, isExpected: () => boolean) => Promise<T>, asked: boolean): Promise<T> {
		const { adapter, configDir } = this.plugin.app.vault
		// (The updater writes it last, whatever else changed.)
		const manifest = `${configDir}/plugins/${this.plugin.manifest.id}/manifest.json`
		const before = await adapter.stat(manifest)
		const result = await run(false, () => false)
		if (!sameStat(await adapter.stat(manifest), before)) await this.ownCodeReplaced(asked)
		return result
	}

	/**
	 * Tells the next start's sync that Oxidian's files here are another build than it knows of (`ownCodeReplaced`): on a
	 * phone it would otherwise put the vault's older build back over them. Never throws.
	 * @param asked - the person asked for it: also a device that is only joining keeps it then
	 */
	private async ownCodeReplaced(asked: boolean): Promise<void> {
		const state = this.device
		if (!state) return
		try {
			const store = this.databases.open(storeOf(state))
			try {
				await ownCodeReplaced(store, this.plugin.app.vault.configDir, asked)
			} finally {
				await store.close()
			}
		} catch (e) {
			// REPORT: the update goes in all the same. The database may be the very thing that kept sync from starting.
			console.error("Oxidian: couldn't note its own update for sync", e)
		}
	}

	/** This device's person on the server: their name and whether they're an admin. */
	async whoAmI(): Promise<{ name: string; admin: boolean } | null> {
		const state = this.device
		if (!state || !this.engine) return null
		const { people } = await this.engine.api.people()
		const me = people.find((p) => p.personId === state.device.personId)
		return me ? { name: me.name, admin: !!me.admin } : null
	}

	/** The big download views without a status bar announce now (see `bigDownload`): its size as it started. */
	private announced: number | null = null

	/**
	 * A big download running now, by its size as it started, or null: views listen through `onChange`. Never on a
	 * phone: there the progress notice says it already, and one notice is enough.
	 */
	get bigDownload(): number | null {
		return this.isMobile ? null : this.announced
	}

	/** Whether this is a phone or tablet, which has no status bar. Tests replace it. */
	isMobile = Platform.isMobile
	/** On a phone, where a big download's count shows instead of in the status bar. */
	private readonly progressNotice = new SyncProgressNotice()

	private showProgress(): void {
		const progress = this.progress
		const state = this.device
		if (!progress || !state) {
			this.progressNotice.close()
			this.announce(null)
			return
		}
		const text = describe(progress, state.device.server, Date.now())
		this.status.show(this.state, text.short, text.beside)
		const big = bigDownload(progress)
		if (this.isMobile) this.showOnPhone(progress, big, text.short)
		this.announce(big)
	}

	/**
	 * A phone's progress notice: open while a big download runs, and still there (saying why) while it waits to go
	 * on: offline, or its read cut off by the server, to be tried again. Closed once it's over.
	 */
	private showOnPhone(progress: SyncProgress, big: number | null, words: string): void {
		const waiting = progress.state === 'offline' || progress.incomplete.pullFailed !== null
		if (big !== null) this.progressNotice.show(words)
		else if (waiting) this.progressNotice.keep(words)
		else this.progressNotice.close()
	}

	/**
	 * Tells listeners when a big download starts or ends, never when its count moves: its total can grow by a
	 * file or two (made meanwhile), and a view would show its notice again for each.
	 */
	private announce(big: number | null): void {
		if ((big === null) === (this.announced === null)) return
		this.announced = big
		this.emit()
	}

	/** After a conflict cap: a few more copies may be made, and the waiting files are looked at again. */
	allowConflicts(): void {
		this.clashes.over()
		this.clashesAsked.answered(this.engine?.progress.conflictCap?.paths ?? [])
		this.engine?.allowConflicts()
		this.emit()
	}

	confirmDeletes(): void {
		this.engine?.confirmDeletes()
	}

	/** Who deleted a file that is gone here, or is deleting it (`Ports.deletedBy`). */
	deletedBy(path: string): DeletedBy | null {
		return this.ownDeletes?.by(path) ?? null
	}

	/** The other answer about missing files: they come down again. */
	async bringBack(): Promise<void> {
		const notKept = (await whileWorking('files being brought back', async () => this.engine?.bringBack()))?.notKept ?? 0
		if (notKept) new Notice(`${notKept === 1 ? '1 file stays' : `${notKept.toLocaleString('en-US')} files stay`} on the server only, from folders that you chose not to keep on this device.`, 0)
	}

	defaultDeviceName(): string {
		if (Platform.isMobile) return Platform.isIosApp ? 'iPhone' : 'Phone'
		// On desktop, the computer's own name (Electron has Node's os module).
		try {
			const os = (window as unknown as { require?: (m: string) => { hostname(): string } }).require?.('os')
			const name = os?.hostname().replace(/\.local$/, '')
			if (name) return name
		} catch {
			// not available: fall through
		}
		return Platform.isMacOS ? 'Mac' : 'Computer'
	}

	/**
	 * Saves a new pairing and starts syncing with it.
	 * @param joinedCodeHash - `seedCodeHash` of the join code the pairing was just claimed with (none for a vault set
	 *   up here): kept in the pairing's own new database before the engine's first start, so the engine imports a
	 *   file list the phone app wrote for that code (sync-client `JOINED_CODE_HASH`). Nothing else of the code is kept.
	 * @param stops - `stops` as it was before the server was asked for the pairing. Oxidian may have been switched off
	 *   meanwhile, and its next instance be at work in this folder: the pairing is kept then, and left to that one's start
	 * @throws what saving the pairing, writing that database or starting throws
	 */
	private async paired(state: DeviceState, joinedCodeHash?: string, stops = this.stops): Promise<void> {
		this.pairedHere = true
		this.joinNote = null
		const pairing = newPairing(state)
		// Before the pairing is saved, so that it's never found without them. Cut short in between, the next try with the code makes the same
		// device (`JoinKeys`), whose database has the same name.
		const folder = await this.prepareDatabase(storeOf(pairing), joinedCodeHash)
		saveDevice(this.plugin.app, pairing)
		if (this.stops === stops) await this.start(undefined, folder)
	}

	/**
	 * Writes into a new pairing's database `name` which folder it is for, and the join code's hash. It is closed again before `start` opens it.
	 * → KEY: this is what says from now on that the folder is the pairing's own (`settlePairing`).
	 * @returns the folder's id
	 */
	private async prepareDatabase(name: string, joinedCodeHash?: string): Promise<string> {
		const folder = await ownFolderId(this.plugin.app.vault.adapter)
		const store = this.databases.open(name)
		try {
			// (One that has recorded a folder may list its files already: the engine judges by that.)
			if (!(await store.get<string>(STORE_FOLDER))) await store.set(STORE_FOLDER, folder)
			if (joinedCodeHash) await store.set(JOINED_CODE_HASH, joinedCodeHash)
			return folder
		} finally {
			await store.close()
		}
	}

	// ── Mobile data (see mobile-data.ts) ──

	/** The phone app's last word on the network (`NETWORK_FILE`), as last read. */
	private networkFile: NetworkFile | null = null

	/** The network the phone is on now, as the engine is told it. */
	networkNow(): NetworkNow {
		return networkNow(cellularReport()?.type === 'cellular', this.networkFile, Date.now())
	}

	/** Reads the phone app's network file again. Never throws. */
	private async readNetwork(): Promise<void> {
		try {
			this.networkFile = await readNetworkFile(this.plugin.app.vault.adapter)
		} catch (e) {
			// REPORT: the last file read stays in force (or none: then abroad is never assumed, as with no app).
			console.error("Oxidian: couldn't read the phone app's network file", e)
		}
	}

	/** The phone's network may have changed: read the app's file again, and let files waiting for Wi-Fi go if they may. */
	private async networkMoved(): Promise<void> {
		if (!Platform.isMobile) return
		await this.readNetwork()
		this.engine?.networkChanged()
		this.emit()
	}

	/**
	 * The person's mobile-data limits on this device (`MOBILE_DATA_FILE`).
	 * @throws what reading the file throws
	 */
	mobileData(): Promise<MobileDataSettings> {
		return readMobileData(this.plugin.app.vault.adapter)
	}

	/**
	 * Saves the person's new mobile-data limits on this device; files they now let through go.
	 * @throws what writing the file throws
	 */
	async setMobileData(settings: Pick<MobileDataSettings, 'home' | 'roaming'>): Promise<MobileDataSettings> {
		const written = await writeMobileData(this.plugin.app.vault.adapter, settings, Date.now())
		this.engine?.networkChanged()
		this.emit()
		return written
	}

	/** The files waiting on mobile data, and why (none on Wi-Fi, once a pass has run). */
	waitingForWifi(): ReadonlyMap<string, 'size' | 'hour' | 'files'> {
		return this.engine?.waitingForWifi() ?? new Map()
	}

	private setState(state: SyncState): void {
		this.state = state
		// With the engine's count, as each second's refresh shows it: the plain label would blank a long sync's
		// words beside the icon until the next refresh.
		if (state !== 'off' && this.progress && this.device) this.showProgress()
		else this.status.show(state)
		this.emit()
	}

	private emit(): void {
		for (const fn of this.listeners) fn()
	}
}

/** Whether what keeps sync from starting may pass while nobody does anything, so that it's looked at every now and then: not where a join link asks for the person's word. */
const mayPass = (why: Held): boolean => why.kind !== 'whose' || why.link.is === 'none'

/**
 * Whether a folder that lost its id may be given another now.
 * → KEY: on a phone, only once Obsidian is in front again. Whoever emptied the folder is in another app, and may be just about to install a vault
 *   there: with an id by then, the folder would pass for this pairing's.
 */
const mayMark = (): boolean => !Platform.isMobile || window.document.visibilityState === 'visible'

/** How often a folder is given its id again before the person is asked (`folderChanged`). */
const MARKED_MOST = 3

/** What a notice of it is about: another one is due only when that changes, not with each reason why a server gives no answer. */
const heldAbout = (why: Held): string => (why.kind === 'waits' ? why.kind : JSON.stringify(why))

/** The WebView's report of its network (`navigator.connection`), or null where there is none (iOS, older WebViews). */
function cellularReport(): { type?: string; addEventListener(type: 'change', fn: () => void): void; removeEventListener(type: 'change', fn: () => void): void } | null {
	return (navigator as unknown as { connection?: ReturnType<typeof cellularReport> }).connection ?? null
}

export function registerSync(plugin: OxidianPlugin): SyncController {
	const controller = new SyncController(plugin)
	controller.register()
	controller.onDemand = new OnDemand(plugin, controller)
	controller.onDemand.register()
	controller.sharing = registerSharing(plugin, controller)
	registerPrivateEmbeds(plugin, controller)
	controller.agents = registerAgents(plugin, controller)
	plugin.register(() => void controller.stop())
	return controller
}

/**
 * @description `fetch` that gives up on a request after `ms`. It's ended then, so an answer that comes later is nobody's: what waited for it may
 *   have gone another way since.
 */
const fetchWithin = (ms: number): typeof fetch =>
	(async (input: string | URL | Request, init?: RequestInit) => {
		const cut = new AbortController()
		// (Not cleared with the answer: its body is still to come. Once that is there, this ends nothing.)
		setTimeout(() => cut.abort(new Error('the server gave no answer')), ms)
		return fetch(input, { ...init, signal: cut.signal })
	}) as typeof fetch

/** Deletes an IndexedDB database (when another window still has it open, it goes once that closes). */
function deleteDatabase(name: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.deleteDatabase(name)
		req.onsuccess = () => resolve()
		req.onerror = () => reject(req.error)
		req.onblocked = () => resolve()
	})
}

/** Obsidian has no public call for this; the settings modal is pp.setting. */
function openSettings(plugin: OxidianPlugin): void {
	const setting = (plugin.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting
	setting?.open()
	setting?.openTabById(plugin.manifest.id)
}
