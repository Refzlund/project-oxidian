import type { SyncProgress } from '@oxidian/sync-client'
import { askWithButtons, type AskedAbout } from './question-notice'

/** Files that wait because they clashed too often, or because the vault holds many conflict copies. */
export type Clashing = NonNullable<SyncProgress['conflictCap']>

/** At most this many are named: the settings have them all. */
const NAMED = 3

/** The question, in words. */
export function clashText({ paths, kind }: Clashing): string {
	const one = paths.length === 1
	const more = paths.length - NAMED
	const names = [...paths.slice(0, NAMED), ...(more > 0 ? [`${more} more`] : [])].join(', ')
	const waits = one ? "It isn't synced for now, and stays as it is on this device." : "They aren't synced for now, and stay as they are on this device."
	if (kind === 'vault') return `The vault already has many conflict copies, so none was made of ${names}. ${waits} Delete the copies you don't need, or keep both versions all the same?`
	return `${names} ${one ? 'keeps' : 'keep'} being changed here and on another device at once, several times today. ${waits} Keep both versions once more?`
}

const DAY_MS = 86_400_000

/**
 * @description Which files the person was asked about, so a file that goes on clashing isn't asked about at every clash: once a day.
 *   In between, the settings and the status bar still say that it waits.
 */
export class AskedOnce {
	private readonly at = new Map<string, number>()

	/** Whether `path` is to be asked about now; if so, that counts as asked. */
	mayAsk(path: string, now: number): boolean {
		for (const [other, at] of this.at) if (now - at >= DAY_MS) this.at.delete(other)
		if (this.at.has(path)) return false
		this.at.set(path, now)
		return true
	}

	/** The person answered for these, and for this once: the next clash is asked about anew. */
	answered(paths: readonly string[]): void {
		for (const path of paths) this.at.delete(path)
	}
}

/** Asks whether the two versions of each may be kept once more. Dismissed without an answer, the question is still in the settings. */
export function askAboutClashes(clashing: Clashing, keepBoth: () => void): AskedAbout<Clashing> {
	return askWithButtons(clashing, clashText, [{ cls: 'mod-cta', words: ({ paths }) => (paths.length === 1 ? 'Keep both versions' : 'Keep both versions of each'), run: keepBoth }])
}
