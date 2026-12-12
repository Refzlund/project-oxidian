import type { App } from 'obsidian'
import type { DeviceInfo, StoredKeys } from '@oxidian/sync-client'

/** What only this device knows: its key pair and which vault it's paired with. Never in data.json, which syncs. */
export interface DeviceState {
	device: DeviceInfo
	keys: StoredKeys
	deviceName: string
	/** Joined an existing vault (not the device that set it up): its first sync takes the vault's settings. */
	joined?: boolean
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
