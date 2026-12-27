import type { App } from 'obsidian'
import { localStoreName, type DeviceInfo, type Ports, type StoredKeys } from '@oxidian/sync-client'
import type { SyncSettings } from '../../settings/settings'
import { personColor } from '../../shared/person-color'

/** What only this device knows: its key pair and which vault it's paired with. Never in data.json, which syncs. */
export interface DeviceState {
	/** `personName`: whose device it is, as the server called them when it joined (absent from older servers, and the setup program's). */
	device: DeviceInfo & { personName?: string }
	keys: StoredKeys
	deviceName: string
	/** Joined an existing vault (not the device that set it up): its first sync takes the vault's settings. */
	joined?: boolean
	/**
	 * What this device keeps, chosen before it joined (its join file's). Kept with the pairing, so every start hands
	 * it to the engine until the engine's store marks it applied: a crash between joining and the first sync, or a
	 * failed start, never lets a left-out folder come down.
	 */
	joinChoices?: Ports['joinChoices']
	/**
	 * The engine's IndexedDB database for this pairing (`localStoreName`, set when it was made). Absent on devices
	 * paired before it existed: they keep their old one, named by vault and person only (`storeOf`).
	 */
	store?: string
}

/**
 * @description A new pairing as it is saved: with a database of its own (`localStoreName`). IndexedDB is shared by
 *   every vault folder on the computer, so a name made of the vault and person alone was found again by the same
 *   person joining the same vault in a new folder (the setup program makes that easy), whose first scan then read
 *   the old file list's every file as deleted.
 */
export function newPairing(state: DeviceState): DeviceState {
	return { ...state, store: localStoreName(state.device) }
}

/**
 * @description The engine's database for a pairing: its own, or, for a device paired before pairings had one, the old
 *   name by vault and person, so an upgrade keeps its synced state rather than syncing again from nothing.
 */
export function storeOf(state: DeviceState): string {
	return state.store ?? `oxidian-sync/${state.device.vault}/${state.device.personId}`
}

/** @description The name of the person this device syncs as, or null where it isn't known without asking the server. */
export const personOf = ({ device }: DeviceState): string | null => device.personName || null

const KEY = 'oxidian-sync-device'

/** This device's pairing, or null when it hasn't joined a vault. Reads only `app.loadLocalStorage`. */
export function loadDevice(app: Pick<App, 'loadLocalStorage'>): DeviceState | null {
	const raw = app.loadLocalStorage(KEY) as unknown
	if (!raw || typeof raw !== 'object') return null
	const state = raw as DeviceState
	return state.device?.deviceId && state.keys?.publicKey ? state : null
}

/**
 * @description Saves this device's pairing (null: forgets it), and reads it back: Obsidian's `saveLocalStorage`
 *   swallows a failure, and a pairing that didn't stick mustn't be reported as joined.
 * @throws for a pairing without its own database (`newPairing` makes one), and when it can't be read back
 */
export function saveDevice(app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>, state: DeviceState | null): void {
	if (state && !state.store) throw new Error("Oxidian: a new pairing needs a sync database of its own (newPairing).")
	app.saveLocalStorage(KEY, state)
	const saved = loadDevice(app)
	const stuck = state ? saved?.device.deviceId === state.device.deviceId && saved.store === state.store : saved === null
	if (!stuck) throw new Error("Oxidian couldn't save this device's pairing in Obsidian's storage.")
}

/**
 * What Windows keeps at the top of a drive, for a vault that is a whole one: its recycle bin (whose files were thrown away) and a folder
 * that nobody may read. Never anybody's notes. (Not Linux' `lost+found`, which may be somebody's own folder: the real one can't be read.)
 */
const OF_THE_DRIVE = ['$RECYCLE.BIN', '$Recycle.Bin', 'System Volume Information']

/**
 * @description What the sync engine gets from this device's pairing and the person's sync settings (the rest of its
 *   ports are Obsidian's own pieces). The join choices travel with the pairing (see `DeviceState.joinChoices`).
 * @param configDir - the vault's config folder (`.obsidian`)
 */
export function engineOptions(
	state: DeviceState,
	settings: Pick<SyncSettings, 'exclusions' | 'deviceFiles' | 'displayName' | 'color'>,
	configDir: string
): Pick<Ports, 'device' | 'configDir' | 'exclusions' | 'deviceFiles' | 'adoptConfig' | 'joinChoices' | 'presence'> {
	const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)
	return {
		device: state.device,
		configDir,
		exclusions: [...lines(settings.exclusions), ...OF_THE_DRIVE],
		deviceFiles: lines(settings.deviceFiles),
		adoptConfig: state.joined === true,
		joinChoices: state.joinChoices,
		presence: { name: settings.displayName || state.deviceName, color: personColor(settings.color, state.device.personId) }
	}
}
