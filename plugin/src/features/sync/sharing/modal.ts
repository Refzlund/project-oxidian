import { Modal, Notice, TFile, type App } from 'obsidian'
import { mount, unmount } from 'svelte'
import { olderVersion } from '@oxidian/protocol'
import { confirmChoice } from '../../../shared/confirm-choice'
import type { SyncController } from '../index'
import { SharingModel, type SharingPorts } from './model.svelte'
import SharingView from './SharingView.svelte'
import { Sayings } from './sayings'
import { deviceChoice } from './device-choice'
import type { DeviceMode } from '@oxidian/sync-client'
import { holdsWhileOpen } from '../../../shared/held-work'

/** The first server release with the Sharing view's calls. */
export const SHARING_SERVER = '0.1.23'

/** Kept beyond one opening of the view: what one said may be done with only in the next. */
const sayings = new Sayings((text, stays) => new Notice(text, stays ? 0 : undefined))

/**
 * The Sharing view: every file and folder the person can see, with who else sees it, and a Private switch on
 * their own. `reveal`: a file or folder to open the tree at (from a file menu).
 */
export class SharingModal extends Modal {
	#component: ReturnType<typeof mount> | null = null

	constructor(
		app: App,
		private readonly sync: SyncController,
		private readonly reveal: string | null = null,
		/** Called after the person changed a mark, so the vault's own marks follow. */
		private readonly changed: () => void = () => {},
		/** Chooses what this device keeps (confirms and reports; see SharingFeature.chooseDeviceMode). */
		private readonly chooseDevice: (path: string, mode: DeviceMode | null) => Promise<boolean> = async () => false
	) {
		super(app)
	}

	onOpen() {
		holdsWhileOpen(this, 'sharing being looked at')
		this.setTitle('Sharing and Sync settings')
		this.modalEl.addClass('oxidian-sharing-modal')
		const ports = sharingPorts(this.app, this.sync, this.changed, this.chooseDevice)
		if (!ports) {
			this.contentEl.setText('Sync isn’t set up on this device. Set it up in Settings → Oxidian → Sync.')
			return
		}
		const model = new SharingModel(ports)
		if (this.reveal) model.reveal(this.reveal)
		this.#component = mount(SharingView, { target: this.contentEl, props: { model } })
		void model.load()
	}

	onClose() {
		if (this.#component) void unmount(this.#component)
		this.#component = null
		this.contentEl.empty()
	}
}

/** The model's ports over Obsidian and this device's sync engine, or null without sync. */
export function sharingPorts(
	app: App,
	sync: SyncController,
	changed: () => void,
	chooseDevice: (path: string, mode: DeviceMode | null) => Promise<boolean>
): SharingPorts | null {
	const engine = sync.engine
	const me = sync.device?.device.personId
	if (!engine || !me) return null
	return {
		me,
		configDir: app.vault.configDir,
		async load() {
			if (engine.serverVersion && olderVersion(engine.serverVersion, SHARING_SERVER)) {
				throw new Error(`The Sharing view needs Oxidian Server ${SHARING_SERVER} or later (this one is ${engine.serverVersion}). Update it in Settings → Oxidian → Sync.`)
			}
			const [tree, { people }, rules] = await Promise.all([engine.api.sharingTree(), engine.api.people(), engine.api.rules()])
			return { tree, people: people.filter((p) => !p.removed), rules }
		},
		async setMark(kind, target, level) {
			// (When its answer never comes, the server may have done it all the same.)
			await engine.api.setPathSetting(kind, target, level).finally(changed)
		},
		async removeProperty(path) {
			const file = app.vault.getFileByPath(path)
			if (!file) throw new Error(`${path} isn’t on this device yet.`)
			await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				for (const key of Object.keys(fm)) if (key.toLowerCase() === 'private') delete fm[key]
			})
			changed()
		},
		confirm: (message, action) => confirmChoice(app, { title: action === 'Share' ? 'Share?' : 'Make private?', message, confirm: action }),
		notice: (text) => new Notice(text),
		progress: (path, text) => sayings.about(path, text),
		release: (fileId) => engine.api.release(fileId).then(() => {}),
		open(path) {
			const file = app.vault.getAbstractFileByPath(path)
			if (file instanceof TFile) void app.workspace.getLeaf(false).openFile(file)
			else new Notice(`${path} isn’t on this device yet.`)
		},
		now: () => Date.now(),
		deviceChoice: (path) => deviceChoice(path, engine.deviceModes()),
		chooseDevice,
		demandDays: () => engine.demandDays(),
		placeholders: (path) => engine.placeholdersIn(path).length,
		download: async (path) => {
			await sync.onDemand?.downloadAll(path)
		}
	}
}
