import type { App } from 'obsidian'
import type { DeviceInfo, Ports, StoredKeys } from '@oxidian/sync-client'
import type { SyncSettings } from '../../settings/settings'

/** What only this device knows: its key pair and which vault it's paired with. Never in data.json, which syncs. */
export interface DeviceState {
	device: DeviceInfo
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
}

const KEY = 'oxidian-sync-device'

/** This device's pairing, or null when it hasn't joined a vault. Reads only `app.loadLocalStorage`. */
export function loadDevice(app: Pick<App, 'loadLocalStorage'>): DeviceState | null {
	const raw = app.loadLocalStorage(KEY) as unknown
	if (!raw || typeof raw !== 'object') return null
	const state = raw as DeviceState
	return state.device?.deviceId && state.keys?.publicKey ? state : null
}

export function saveDevice(app: App, state: DeviceState | null): void {
	app.saveLocalStorage(KEY, state)
}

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
		exclusions: lines(settings.exclusions),
		deviceFiles: lines(settings.deviceFiles),
		adoptConfig: state.joined === true,
		joinChoices: state.joinChoices,
		presence: { name: settings.displayName || state.deviceName, color: settings.color }
	}
}
