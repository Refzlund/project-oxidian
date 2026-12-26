/*
	──────────────────────────────
	   Install your vault: the words
	──────────────────────────────
	The sentences the install screens show, built from the native state. The owner's own words are kept as they
	were written; what varies (the size, the vault's name, the buttons) is filled in here, so `install-text.test.ts`
	checks every variant without a screen.

	→ The progress line ("1,240 of 3,100 files · 180 of 340 MB") is made by Kotlin (`progressText`), which also shows
	  it in the notification: the screen shows that same text rather than counting twice.
*/

import type { InstallState, KeepChoice, KeepMode } from '../../native/contract'

/** The checklist's lines, in order (the owner's words). */
export const STEP_LABELS = {
	obsidian: 'Latest version of Obsidian for Android',
	folder: 'Creating folder',
	files: 'Syncing files',
	link: 'Linking Oxidian to your vault'
} as const

/** The checklist's lines' keys, in order. */
export const STEP_ORDER = ['obsidian', 'folder', 'files', 'link'] as const satisfies readonly (keyof InstallState['steps'])[]

/**
 * @description A size for people: decimal megabytes (as Android's own storage screens count), whole from 10 MB, one
 * decimal below, never "0" for something that isn't empty.
 * @example megabytes(340_000_000) → '340 MB'
 */
export function megabytes(bytes: number): string {
	const mb = bytes / 1_000_000
	if (mb < 0.1) return '0.1 MB'
	return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb).toLocaleString('en-US')} MB`
}

/**
 * @description The confirm screen's sentence. The size is added once the vault's file list was read; an older server
 * can't download for the phone, so Oxidian syncs the files itself once Obsidian opens the vault.
 * @param size - the download's bytes, or null while it isn't known
 */
export function confirmSentence(size: number | null, olderServer: boolean): string {
	if (olderServer) return 'This will install the latest version of Obsidian and the plugins in your vault. Oxidian syncs your files once Obsidian opens it.'
	const about = size === null ? '' : ` (about ${megabytes(size)})`
	return `This will install the latest version of Obsidian, the plugins in your vault, and sync your files${about}`
}

/**
 * @description The vault folder's path as its name is typed (`Documents/Family`): the name alone when the parent isn't
 * known, and the parent alone while the field is empty.
 */
export function typedPath(parent: string | null, name: string): string {
	const trimmed = name.trim()
	if (!parent) return trimmed
	return trimmed ? `${parent}/${trimmed}` : parent
}

/** The modes' words, as the plugin's settings say them. */
export const KEEP_LABELS: Record<KeepMode, string> = {
	keep: 'Keep on this device',
	demand: 'On demand',
	skip: 'Don’t keep'
}

/**
 * @description The confirm screen's line for what this phone keeps: "Everything", or how many choices of which kind.
 */
export function keepSummary(keep: readonly KeepChoice[]): string {
	if (keep.length === 0) return 'Everything'
	const count = (mode: KeepMode) => keep.filter((k) => k.mode === mode).length
	const parts: string[] = []
	if (count('skip')) parts.push(`${count('skip')} not kept`)
	if (count('demand')) parts.push(`${count('demand')} on demand`)
	if (count('keep')) parts.push(`${count('keep')} kept inside those`)
	return `Everything, but ${parts.join(', ')}`
}

/** One button on the confirm screen. */
export interface ConfirmButton {
	/** Its words. */
	label: string
	/** Whether the download may use mobile data. */
	mobileData: boolean
	/** The default (filled) button, or the other (outlined). */
	main: boolean
}

/**
 * @description The confirm screen's buttons: Install on an unmetered network; on a metered one "Install on Wi-Fi"
 * (which waits) and "Use mobile data", in the order `choices` gives, its first the default (mobile data first when the
 * download fits Settings → Mobile data's limits).
 */
export function confirmButtons(state: Pick<InstallState, 'choices'>): ConfirmButton[] {
	if (!state.choices.includes('mobile')) return [{ label: 'Install', mobileData: false, main: true }]
	return state.choices.map((choice, i) =>
		choice === 'mobile' ? { label: 'Use mobile data', mobileData: true, main: i === 0 } : { label: 'Install on Wi-Fi', mobileData: false, main: i === 0 }
	)
}

/** @description What the install screen's title says for its phase. */
export function phaseTitle(state: Pick<InstallState, 'phase'>): string {
	switch (state.phase) {
		case 'idle':
		case 'confirm':
			return 'Install your vault'
		case 'waiting':
		case 'running':
			return 'Installing your vault'
		case 'done':
			return 'Vault installed on this phone'
		case 'failed':
			return 'Your vault couldn’t be installed'
	}
}

/** @description The line under the checklist while the job waits for its network. */
export function waitingLine(state: Pick<InstallState, 'phase' | 'network'>): string | null {
	if (state.phase !== 'waiting') return null
	return state.network === 'mobile'
		? 'Waiting for a connection. It goes on by itself once the phone is online.'
		: 'Waiting for Wi-Fi. It goes on by itself once the phone is on Wi-Fi.'
}

/** @description The done screen's notes about what Oxidian brings itself; empty when the app brought everything. */
export function leftNotes(state: Pick<InstallState, 'olderServer' | 'oldPlugin' | 'notesOnly' | 'leftToPlugin'>): string[] {
	const notes: string[] = []
	const readyOnly = state.olderServer || state.oldPlugin
	if (readyOnly) notes.push('Oxidian downloads your files the first time Obsidian opens the vault.')
	else if (state.notesOnly) notes.push('The phone was short of room, so only your notes came now. Oxidian brings the attachments when there is room.')
	if (!readyOnly && state.leftToPlugin > 0) {
		const files = state.leftToPlugin === 1 ? '1 file' : `${state.leftToPlugin.toLocaleString('en-US')} files`
		notes.push(`Oxidian brings ${files} itself once Obsidian opens the vault.`)
	}
	return notes
}

/**
 * @description The short guide to Obsidian's own one-time taps, shown before Obsidian first opens (the owner's words, with
 * Obsidian 1.15's names), and the way there when Obsidian opens an old vault first: it opens the one it had open last,
 * also an emptied one.
 * @param location - where the vault folder is (`Documents/Family`)
 */
export function guideSteps(location: string): string[] {
	return [
		'“Use my existing vault”, then “On this device” (“Local folder” in an older Obsidian), and tap its button. If Obsidian opens another vault instead: open the left side panel, tap that vault’s name, “Manage vaults”, then “Open folder as vault” or “Use my existing vault”.',
		'Allow storage access (“All files access”).',
		`Pick ${location}.`,
		'“Trust author and enable plugins”, then close the settings it opens.'
	]
}
