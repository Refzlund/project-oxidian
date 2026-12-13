import type { SharingEntry } from '@oxidian/protocol'
import { SvelteMap } from 'svelte/reactivity'

/*
	Who can't see a file, for greying people in the `@` list (Docs/Comments (design).md → The thread card →
	Mentions). Only the owner of a file is told who else gets it (`SharingEntry.mine`), so for anyone else's
	file nobody is greyed.
*/

/** Where the people a file is hidden from come from (sync's sharing call); null without sync. */
export interface AudienceSource {
	/** The person ids a file is hidden from; empty when the user doesn't own it. Rejects when sync can't answer. */
	hiddenFrom(path: string): Promise<ReadonlySet<string>>
}

/** How long one answer for a file is used before asking again. */
const FRESH_MS = 60 * 1000

/**
 * @description The people one of the user's own files is hidden from: those whose access is `hidden` now. A person
 *   with no access row gets the file (no rows means shared with everyone). A level still waiting to loosen is
 *   not open yet, so it counts as what it is now.
 * @param entry - the file's entry in the sharing tree, if the user can see it at all
 */
export function hiddenPeople(entry: SharingEntry | undefined): Set<string> {
	return new Set(entry?.mine?.access.filter((access) => access.level === 'hidden').map((access) => access.person) ?? [])
}

/** The people each file is hidden from, loaded when the `@` list first asks, reactive once loaded. */
export class MentionAudience {
	#source: AudienceSource | null
	#hidden = new SvelteMap<string, ReadonlySet<string>>()
	#askedAt = new Map<string, number>()

	constructor(source: AudienceSource | null) {
		this.#source = source
	}

	/**
	 * @description Whether `person` can't see the file at `path`, as far as is known: false until sync has answered,
	 *   and always false without sync, without a path, or for files the user doesn't own. Asks sync (at most once a
	 *   minute per file) when the answer is missing or old.
	 */
	cannotSee(path: string | undefined, person: string): boolean {
		if (!path || !this.#source) return false
		this.#ask(path)
		return this.#hidden.get(path)?.has(person) ?? false
	}

	#ask(path: string): void {
		const asked = this.#askedAt.get(path)
		if (asked !== undefined && Date.now() - asked < FRESH_MS) return
		this.#askedAt.set(path, Date.now())
		this.#source!.hiddenFrom(path).then(
			(hidden) => this.#hidden.set(path, hidden),
			(error: unknown) => {
				// RECOVER: nobody is greyed for this file; mentioning someone who can't see it just does nothing for them.
				console.warn(`Oxidian comments: could not learn who can see ${path}`, error)
			}
		)
	}
}
