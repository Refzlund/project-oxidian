/*
	"Remind me on this device" belongs to ONE device, so it lives in Obsidian's per-device local
	storage, not in data.json (which syncs to every device of the person and would make the
	computer's choice silence the phone's Obsidian too, or the other way round).
*/
import type { App } from 'obsidian'
import { remindModes, type RemindMode } from '../../../settings/settings'

const KEY = 'oxidian-calendar-remind-on-this-device'

/**
 * @description This device's choice.
 * @param fallback - the value data.json had before the choice moved here, used until the device chooses
 */
export function remindMode(app: App, fallback: RemindMode = 'always'): RemindMode {
	const saved = app.loadLocalStorage(KEY) as unknown
	return (remindModes as readonly unknown[]).includes(saved) ? (saved as RemindMode) : fallback
}

/** Saves this device's choice (never synced). */
export function setRemindMode(app: App, mode: RemindMode): void {
	app.saveLocalStorage(KEY, mode)
}
