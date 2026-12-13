import type { Person } from '@oxidian/protocol'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import type { CommentsSettings } from '../../settings/settings'
import { authorLook, commentAuthor, type AuthorLook, type LocalAuthor, type StoredAuthor, type SyncIdentity } from './authors'
import { BuildGate, type BuildsSource } from './gate'
import { MentionAudience, type AudienceSource } from './mention-audience'
import { CommentsStore } from './store.svelte'

/*
	What every pane's comments share: the store, the build gate, who the user is, the people list, and what
	this device remembers (threads seen, panes with comments hidden). Built once by `index.ts` from Obsidian
	and sync; everything here reaches them only through `CommentsPorts`.

	→ GOTCHA: comments mount when the workspace is ready, BEFORE sync's engine has started. So who the user is
	  and the people list arrive late: `syncChanged()` (called on every sync and settings change) re-reads
	  them, and the last list the server gave is kept on this device, so a restart shows names, colours and
	  the `@` list at once. An answer from "no engine yet" is never taken as a loaded list.
*/

/** What the shared state needs from Obsidian and sync. */
export interface CommentsPorts {
	settings(): CommentsSettings
	/** `SyncController.identity()`: null without sync. */
	identity(): SyncIdentity | null
	/** This device's display name and colour setting. */
	local(): LocalAuthor
	/**
	 * The vault's people (removed ones included); null while there is no sync engine to ask (without sync, or
	 * before it has started). Rejects when the server can't be reached.
	 */
	people(): Promise<Person[] | null>
	/** Sync's answers for the build gate; null without sync. */
	builds: BuildsSource | null
	/** Renders a message's Markdown into `el` (Obsidian's renderer); returns what unloads it. */
	render(el: HTMLElement, markdown: string, path: string): () => void
	/** Asks before something that loses work (`shared/confirm-choice.ts`). */
	confirm(choice: { title: string; message: string; confirm: string }): Promise<boolean>
	/** This device's own storage (`app.loadLocalStorage` / `saveLocalStorage`). */
	storage: { load(key: string): unknown; save(key: string, value: unknown): void }
	/** On a phone a gutter is always too narrow. */
	phone: boolean
	/** Who can't see the user's own files, for greying the `@` list; absent or null without sync. */
	audience?: AudienceSource | null
}

const SEEN_KEY = 'oxidian-comments-seen'
const HIDDEN_KEY = 'oxidian-comments-hidden'
/** The last people list the server gave, with the person it was asked as (another pairing's list isn't used). */
const PEOPLE_KEY = 'oxidian-comments-people'
/** How long a loaded people list is used before asking again. */
const PEOPLE_FRESH_MS = 5 * 60 * 1000
/** How long after a failed ask for the people list a sync change waits before asking again. */
const PEOPLE_RETRY_MS = 30 * 1000

/** A record of strings read from storage, anything else dropped. */
function stringRecord(value: unknown): [string, string][] {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
	return Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
}

/**
 * @description The people list kept on this device, when it was asked as `personId`; [] for anything else (none
 *   kept, another pairing's, or not a list of people).
 * @param value - what storage holds under `PEOPLE_KEY`
 */
function keptPeople(value: unknown, personId: string | undefined): Person[] {
	if (!personId || typeof value !== 'object' || value === null) return []
	const kept = value as { personId?: unknown; people?: unknown }
	if (kept.personId !== personId || !Array.isArray(kept.people)) return []
	return kept.people.filter((p): p is Person => typeof p?.personId === 'string' && typeof p?.name === 'string')
}

/** The comments feature's shared state. */
export class CommentsContext {
	readonly ports: CommentsPorts
	readonly gate: BuildGate
	readonly store: CommentsStore
	/** Who can't see which of the user's files (the `@` list greys them). */
	readonly audience: MentionAudience
	/** The vault's people, once loaded. */
	people = $state.raw<Person[]>([])
	/** Per thread, the newest message time seen on this device. */
	readonly seen: SvelteMap<string, string>
	/** The leaf ids of panes whose comments are hidden. */
	readonly hidden: SvelteSet<string>

	/** Bumped when sync or the settings change: who the user is and their name and colour are read anew. */
	#changes = $state(0)
	/** When the server last gave the people list (0: not yet, this session). */
	#peopleAt = 0
	/** When asking the server for it last failed: a sync change doesn't ask again sooner than `PEOPLE_RETRY_MS`. */
	#peopleFailedAt = 0
	#peopleLoading: Promise<void> | null = null

	constructor(ports: CommentsPorts) {
		this.ports = ports
		this.gate = new BuildGate(ports.builds)
		this.store = new CommentsStore({ author: () => this.me(), gate: (path) => this.gate.reason(path) })
		this.audience = new MentionAudience(ports.audience ?? null)
		this.seen = new SvelteMap(stringRecord(ports.storage.load(SEEN_KEY)))
		const hidden = ports.storage.load(HIDDEN_KEY)
		this.hidden = new SvelteSet(Array.isArray(hidden) ? hidden.filter((id): id is string => typeof id === 'string') : [])
		this.people = keptPeople(ports.storage.load(PEOPLE_KEY), ports.identity()?.personId)
	}

	get settings(): CommentsSettings {
		return this.ports.settings()
	}

	/** This device's sync person, or null without sync. Reactive on `syncChanged`. */
	get identity(): SyncIdentity | null {
		void this.#changes
		return this.ports.identity()
	}

	/** This device's display name and colour setting. Reactive on `syncChanged`. */
	get local(): LocalAuthor {
		void this.#changes
		return this.ports.local()
	}

	/** Who new comments are written as. Reactive on the people list and `syncChanged`. */
	me = (): StoredAuthor => commentAuthor(this.identity, this.people, this.local)

	/** How an author is shown: name, colour, and whether they left. Reactive on the people list and `syncChanged`. */
	look = (by: string, name: string): AuthorLook => authorLook({ by, name }, this.people, this.local, this.identity?.personId ?? null)

	/** Whether `@` can mention anyone: only people of a sync vault have ids to mention. */
	get canMention(): boolean {
		return this.identity !== null
	}

	/**
	 * @description The people an `@` being typed offers: everyone not removed whose name holds `query`, the user
	 *   included (mentioning yourself is allowed: a reminder in your own inbox). The user is offered even before
	 *   the list has loaded, by their own name.
	 * @param query - what follows the `@`, any case
	 * @param limit - the most to list
	 */
	mentionable = (query: string, limit = 8): Person[] => {
		const identity = this.identity
		const people = this.people.filter((p) => !p.removed)
		if (identity && !this.people.some((p) => p.personId === identity.personId)) {
			people.push({ personId: identity.personId, name: identity.name, admin: false, removed: false, color: this.local.color })
		}
		const wanted = query.toLocaleLowerCase()
		return people.filter((p) => p.name.toLocaleLowerCase().includes(wanted)).slice(0, limit)
	}

	/**
	 * Sync or the settings changed (sync connected, the device joined or left, the name or colour changed): who
	 * the user is is read anew, and the people list is asked for if the server hasn't given it this session.
	 */
	syncChanged = (): void => {
		this.#changes++
		if (this.#peopleAt === 0 && Date.now() - this.#peopleFailedAt >= PEOPLE_RETRY_MS) void this.refreshPeople()
	}

	/** Loads the people list unless it's fresh; no engine yet, or a failure, keeps the last list (or none). */
	refreshPeople = (): Promise<void> => {
		if (Date.now() - this.#peopleAt < PEOPLE_FRESH_MS) return Promise.resolve()
		this.#peopleLoading ??= this.ports
			.people()
			.then(
				(people) => {
					// (No engine to ask yet: nothing was loaded, so the next ask, on connecting, isn't skipped as fresh.)
					if (people === null) return
					this.people = people
					this.#peopleAt = Date.now()
					const personId = this.ports.identity()?.personId
					if (personId) this.ports.storage.save(PEOPLE_KEY, { personId, people })
				},
				(error: unknown) => {
					// RECOVER: names fall back to the ones stored on each line (or the list kept from last time), and
					// colours to the worked-out ones.
					this.#peopleFailedAt = Date.now()
					console.warn('Oxidian comments: could not load the people list', error)
				}
			)
			.finally(() => (this.#peopleLoading = null))
		return this.#peopleLoading
	}

	/** Marks a thread seen up to `at` (its newest message) on this device. */
	markSeen = (thread: string, at: string | undefined): void => {
		if (at === undefined || (this.seen.get(thread) ?? '') >= at) return
		this.seen.set(thread, at)
		this.ports.storage.save(SEEN_KEY, Object.fromEntries(this.seen))
	}

	/** Whether comments are shown in the pane with this leaf id (embeds, without one, always follow the setting). */
	shownIn = (pane: string | null): boolean => this.settings.enabled && (pane === null || !this.hidden.has(pane))

	/** Hides or shows comments in one pane, remembered on this device. */
	togglePane = (pane: string): void => {
		if (this.hidden.has(pane)) this.hidden.delete(pane)
		else this.hidden.add(pane)
		this.ports.storage.save(HIDDEN_KEY, [...this.hidden])
	}
}
