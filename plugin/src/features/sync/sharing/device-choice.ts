/*
	──────────────────────────────
	  What this device keeps: words
	──────────────────────────────
	The words around "Keep on this device" / "On demand" / "Not on this device" (selective sync): menu titles, the
	Sharing view's control, the confirm before files are removed here, and what happened afterwards. Pure, so
	each sentence is tested. The engine does the work (`SyncEngine.setDeviceMode`).
*/

import { settingFor, type DeviceMode, type DeviceModeResult, type DeviceModeSetting, type SyncEngine } from '@oxidian/sync-client'

/** A path's mode on this device, and where it comes from. */
export interface DeviceChoice {
	mode: DeviceMode
	/** The setting it comes from: its own path, a folder's, or null (the default, kept). */
	from: string | null
}

/** A path's mode and its source, from the device's settings (the nearest one wins; see the engine's `settingFor`). */
export function deviceChoice(path: string, settings: readonly DeviceModeSetting[]): DeviceChoice {
	const best = settingFor(path, settings)
	return best ? { mode: best.mode, from: best.path } : { mode: 'keep', from: null }
}

/** What a path's mode is without a setting of its own: the one of the folder around it, or kept. */
export const inheritedChoice = (path: string, settings: readonly DeviceModeSetting[]): DeviceChoice =>
	deviceChoice(
		path,
		settings.filter((setting) => setting.path.toLowerCase() !== path.toLowerCase())
	)

/** One mode a person can choose for a path: its menu title and icon. */
export interface ModeChoice {
	mode: DeviceMode
	/** The menu item / button that switches to it. */
	title: string
	icon: string
}

/** The three modes, in the order menus list them. */
export const MODE_CHOICES: readonly ModeChoice[] = [
	{ mode: 'keep', title: 'Keep on this device', icon: 'hard-drive' },
	{ mode: 'demand', title: 'On demand on this device', icon: 'cloud' },
	{ mode: 'skip', title: "Don't keep on this device", icon: 'cloud-off' }
]

/** The modes a path can switch to: every mode but the one it has. */
export function menuChoices(choice: DeviceChoice): ModeChoice[] {
	return MODE_CHOICES.filter((c) => c.mode !== choice.mode)
}

/** The mode a row's button switches to: the next one along (kept → on demand → not here → kept). */
export function nextChoice(choice: DeviceChoice): ModeChoice {
	const at = MODE_CHOICES.findIndex((c) => c.mode === choice.mode)
	return MODE_CHOICES[(at + 1) % MODE_CHOICES.length]
}

/** The icon showing a mode. */
export const modeIcon = (mode: DeviceMode) => MODE_CHOICES.find((c) => c.mode === mode)!.icon

/** The short label for a row ("On this device", "On demand", "Not on this device"). */
export const modeLabel = (mode: DeviceMode) => (mode === 'keep' ? 'On this device' : mode === 'demand' ? 'On demand' : 'Not on this device')

/**
 * What on demand means, for the details panel and the settings. `days` is the quiet period (0: never cleared).
 * The search limit is the owner's own condition (2026-12-12): contents are searchable only for downloaded files.
 */
export function demandText(days: number): string {
	const clear = days > 0 ? `, and go back to placeholders after ${count(days, 'day')} unused` : ''
	return `Files here download when you open them${clear}. Search finds their names, folders and properties; their text only once downloaded.`
}

/** The sentence for the details panel: the mode and, when inherited, from which folder. */
export function choiceText(path: string, choice: DeviceChoice): string {
	const label = modeLabel(choice.mode)
	if (!choice.from) return `${label} (everything is, unless you choose otherwise).`
	if (choice.from.toLowerCase() === path.toLowerCase()) return `${label}: chosen here.`
	return `${label}: follows ${choice.from}.`
}

/**
 * @description What the confirm before removing this device's copies says, or null when nothing is here to remove.
 * @param here - what `SyncEngine.onDevice` says of the path: as long as it isn't counted, that is the least it can be, and there may be files
 *   here that it doesn't know of
 */
export function skipConfirm(path: string, { files, bytes, isCounted }: ReturnType<SyncEngine['onDevice']>): string | null {
	const after = "on the server and on your other devices, and changes not sent yet go up first. New files from elsewhere won't come here until you choose to keep it again."
	if (isCounted) return files ? `This removes ${files === 1 ? 'its copy' : `${files} files`} in ${path} from this device (${formatBytes(bytes)}). They stay ${after}` : null
	const why = 'Sync may not know of everything there yet, so'
	if (!files) return `This removes what sync has of ${path} from this device. ${why} it can't say how much that is. It stays ${after}`
	return `This removes at least ${count(files, 'file')} in ${path} from this device (${formatBytes(bytes)}). ${why} it may be more. They stay ${after}`
}

/** What a switch did, for a notice. */
export function resultNotice(path: string, result: DeviceModeResult): string {
	const parts: string[] = []
	if (result.removed.length) parts.push(`removed ${count(result.removed.length, 'file')} from this device`)
	if (result.downloaded.length) parts.push(`downloaded ${count(result.downloaded.length, 'file')}`)
	const open = result.kept.filter((k) => k.reason === 'open')
	const unsent = result.kept.filter((k) => k.reason === 'unsent')
	const locked = result.kept.filter((k) => k.reason === 'locked')
	let text = parts.length ? `${path}: ${parts.join(', ')}.` : `${path}: nothing to change on this device.`
	if (open.length) text += ` ${count(open.length, 'file')} open in an editor (${open.map((k) => k.path).slice(0, 3).join(', ')}) ${open.length === 1 ? 'leaves' : 'leave'} this device once closed.`
	if (unsent.length) text += ` ${count(unsent.length, 'file')} with changes not sent yet ${unsent.length === 1 ? 'leaves' : 'leave'} once they're sent.`
	if (locked.length) text += ` ${count(locked.length, 'file')} (${locked.map((k) => k.path).slice(0, 3).join(', ')}) can't be removed yet, maybe because another program has ${locked.length === 1 ? 'it' : 'them'} open, and ${locked.length === 1 ? 'goes' : 'go'} once that's possible.`
	return text
}

/** "1.2 MB" and the like. */
export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	const units = ['KB', 'MB', 'GB', 'TB']
	let n = bytes / 1024
	let i = 0
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024
		i++
	}
	return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
