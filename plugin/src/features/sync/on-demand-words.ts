/*
	──────────────────────────────
	   On demand: marks and words
	──────────────────────────────
	The pure parts of "On demand" in the plugin (selective sync, wave 2): the stylesheet that marks placeholders in
	the file explorer, the quiet-period choices, and the notices. `on-demand.ts` wires them to Obsidian.
*/

import { cssString } from './sharing/guards'

/** The quiet-period choices in settings, in days (0: never). The engine takes 0 to `LIMITS.demandDaysMax`. */
export const QUIET_DAY_CHOICES = [0, 1, 3, 7, 14, 30, 90] as const

/** A quiet-period choice's label. */
export const quietLabel = (days: number) => (days === 0 ? 'Never' : days === 1 ? 'After 1 day' : `After ${days} days`)

/** Lucide's "cloud", as a mask: the mark drawn after a placeholder's name. */
const CLOUD =
	"url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z'/%3E%3C/svg%3E\")"

const ICON = `content: ''; display: inline-block; width: 0.85em; height: 0.85em; vertical-align: -0.1em; background-color: currentColor; -webkit-mask: ${CLOUD} no-repeat center / contain; mask: ${CLOUD} no-repeat center / contain;`

/**
 * The stylesheet marking placeholders in the file explorer and Notebook Navigator: the name dimmed, with a cloud.
 * Empty when there are none. Selected by `data-path`, which both lists keep across re-renders (a class added to an
 * element would be lost). Paths come from other people, so they go through the Sharing marks' escape.
 * → Notebook Navigator's `::after` already carries the Sharing view's owner labels, so its cloud is a `::before`.
 */
export function marksCss(paths: readonly string[]): string {
	if (!paths.length) return ''
	const sels = paths.map((p) => `[data-path="${cssString(p)}"]`)
	const names = sels.flatMap((s) => [`.nav-file-title${s}`, `.nn-file${s} .nn-file-name`])
	return [
		`${names.join(',\n')} { color: var(--text-faint); }`,
		`${sels.map((s) => `.nav-file-title${s} .nav-file-title-content::after`).join(',\n')} { ${ICON} margin-inline-start: 0.35em; }`,
		`${sels.map((s) => `.nn-file${s} .nn-file-name::before`).join(',\n')} { ${ICON} margin-inline-end: 0.35em; }`
	].join('\n')
}

/** The notice when a placeholder couldn't be downloaded (offline, or the server didn't answer). */
export const notDownloaded = (path: string) => `Couldn't download ${path} yet: it's on demand. Open it again once you're online.`

/**
 * The notice when something was written into a placeholder of a text file (`standIn` of the engine's `unsaved`).
 * → NOTE: it says nothing of the whole file coming down, which can still fail then (a full disk).
 */
export const writtenIntoStandIn = (path: string, copy: string) =>
	`Sync: something was written to ${path} on this device while the whole file wasn't here yet. The file itself wasn't changed by it. What was written is kept in ${copy}.`

/** The notice after "Download now" on a folder. */
export function downloadedNotice(path: string, done: number, failed: number): string {
	if (!done && !failed) return `${path}: everything is already on this device.`
	const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`
	let text = `${path}: downloaded ${files(done)}.`
	if (failed) text += ` ${files(failed)} couldn't be downloaded yet; try again once you're online.`
	return text
}
