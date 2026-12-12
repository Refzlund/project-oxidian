import type { FileBuilds } from '@oxidian/protocol'
import { SvelteMap } from 'svelte/reactivity'

/*
	The build gate: a device writes comments into a file only when every device that syncs it keeps them
	(Docs/Comments (design).md → Rolling it out, release 2). The server counts the devices behind
	(`GET files/<id>/builds`, 0.1.30+); without sync there is nobody to wait for.

	→ GOTCHA: an unknown answer (never asked, or the server unreachable before the first answer) REFUSES, with
	  its own message: writing then could put comments into a file an older device drops when it merges. A
	  known answer is kept through later failures.
*/

/**
 * → TODO(comments lead): the first release whose devices keep comments (release 1). Set it to that release's
 *   version when it is cut; until then every device that reports a build at all counts.
 */
export const COMMENTS_MIN_BUILD = '0.1.0'

/** How long a server answer is trusted before the next check asks again. */
const FRESH_MS = 5 * 60 * 1000

/**
 * @description The gate's message for the server's count, or null when nothing holds writing back.
 * @example gateReason({ devices: 4, behind: 2 }) // 'Waiting for 2 devices to update'
 */
export function gateReason(builds: FileBuilds | null): string | null {
	if (!builds || builds.behind <= 0) return null
	return `Waiting for ${builds.behind} ${builds.behind === 1 ? 'device' : 'devices'} to update`
}

/**
 * @description Why comments can't be written into a file whose drawing or sheet block isn't closed: saving the
 *   block rewrites the note up to its end, so the comments section after it would be lost
 *   (`writeDrawingNote`, the sheet's writer). A host's `cannotWrite` returns it.
 * @param what - the block's kind, as the message names it
 */
export function unclosedBlockReason(what: 'drawing' | 'sheet'): string {
	return `This ${what}'s block isn't closed (its closing \`\`\` is missing), so comments can't be saved in this note.`
}

/** Why comments can't be written into a note that ends inside an unclosed code block (`endsInsideCodeFence`). */
export const unclosedFenceReason = "This note ends inside a code block that isn't closed, so comments can't be saved in it."

/** What the gate asks sync. */
export interface BuildsSource {
	/** Whether the file is synced (has a file id on a server). Not synced: nobody else has it. */
	synced(path: string): boolean
	/** The server's count for the file; rejects when the server can't be reached. */
	builds(path: string): Promise<FileBuilds>
}

/** Before the first answer for a synced file. */
const UNCHECKED = 'Checking that every device can keep comments…'
/** The server couldn't be asked, and never answered for this file. */
const UNREACHABLE = "Can't reach the sync server to check that every device can keep comments"

/** The gate for each file: reactive, so a card shows the reason as soon as it's known. */
export class BuildGate {
	#source: BuildsSource | null
	#now: () => number
	/** Per path: the last reason (null: may write) and when the server last answered (null: it never has). */
	#known = new SvelteMap<string, { reason: string | null; at: number | null }>()
	#asking = new Map<string, Promise<void>>()

	/**
	 * @param source - sync's answers; null without sync (never waits)
	 * @param now - the clock, in ms
	 */
	constructor(source: BuildsSource | null, now: () => number = Date.now) {
		this.#source = source
		this.#now = now
	}

	/** Why comments can't be written into `path` now, or null. Reactive. */
	reason(path: string): string | null {
		if (!this.#source?.synced(path)) return null
		const known = this.#known.get(path)
		return known ? known.reason : UNCHECKED
	}

	/** Asks the server again unless its answer is fresh; one question per file at a time. */
	check(path: string): Promise<void> {
		const source = this.#source
		if (!source?.synced(path)) return Promise.resolve()
		const known = this.#known.get(path)
		if (known?.at != null && this.#now() - known.at < FRESH_MS) return Promise.resolve()

		const asking = this.#asking.get(path)
		if (asking) return asking
		const question = source
			.builds(path)
			.then(
				(builds) => void this.#known.set(path, { reason: gateReason(builds), at: this.#now() }),
				(error: unknown) => {
					// RECOVER: a known answer stays; without one, writing stays refused with its own message.
					console.warn(`Oxidian comments: could not ask the server which devices sync ${path}`, error)
					if (!this.#known.get(path)) this.#known.set(path, { reason: UNREACHABLE, at: null })
				}
			)
			.finally(() => this.#asking.delete(path))
		this.#asking.set(path, question)
		return question
	}
}
