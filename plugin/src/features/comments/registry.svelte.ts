import type { CommentHost } from './host'

/*
	Which hosts exist, per leaf (or per embed's `Component`), and which one the comments panel follows.

	→ KEY: the panel follows the last leaf in the MAIN area or a pop-out window, never a sidebar leaf, so
	  clicking into the panel itself (a right-sidebar leaf) doesn't lose the file it shows.
	→ A Markdown leaf can have both a `note` (Live Preview) and a `reading` host; its mode picks one, so a
	  switch between them is followed on `layout-change`.
*/

/** One kind of host. */
export type HostKind = CommentHost['kind']

/** What the registry asks Obsidian's workspace about a leaf. */
export interface LeafInfo<Leaf> {
	/** Whether the leaf is in the main area or a pop-out window (not the left or right sidebar). */
	inMainArea(leaf: Leaf): boolean
	/** A Markdown view's mode (`MarkdownView.getMode()`), or null for any other view. */
	mode(leaf: Leaf): 'source' | 'preview' | null
}

/** The order hosts of a non-Markdown leaf are picked in (a leaf normally has one). */
const otherKinds: readonly HostKind[] = ['drawing', 'sheet', 'pdf', 'note', 'reading']

/** The registry of hosts, and the active one. */
export class CommentsRegistry<Leaf extends object> {
	/** The host the comments panel shows, or null. */
	active = $state.raw<CommentHost | null>(null)

	#info: LeafInfo<Leaf>
	#hosts = new Map<object, Partial<Record<HostKind, CommentHost>>>()
	#last: Leaf | null = null

	constructor(info: LeafInfo<Leaf>) {
		this.#info = info
	}

	/**
	 * @description Adds a host for `owner` (its leaf, or an embed's `Component`).
	 * @returns the removal
	 */
	register = (owner: object, host: CommentHost): (() => void) => {
		let hosts = this.#hosts.get(owner)
		if (!hosts) this.#hosts.set(owner, (hosts = {}))
		hosts[host.kind] = host
		this.#update()
		return () => {
			const current = this.#hosts.get(owner)
			if (current?.[host.kind] !== host) return
			delete current[host.kind]
			if (!Object.keys(current).length) this.#hosts.delete(owner)
			this.#update()
		}
	}

	/** The host a leaf shows now: by its mode for a Markdown leaf, else its one host. */
	hostOfLeaf = (leaf: Leaf): CommentHost | null => {
		const hosts = this.#hosts.get(leaf)
		if (!hosts) return null
		const mode = this.#info.mode(leaf)
		if (mode === 'source') return hosts.note ?? null
		if (mode === 'preview') return hosts.reading ?? null
		for (const kind of otherKinds) if (hosts[kind]) return hosts[kind]
		return null
	}

	/** `active-leaf-change`: a main-area leaf becomes the one followed; a sidebar leaf changes nothing. */
	leafChanged = (leaf: Leaf | null): void => {
		if (leaf && !this.#info.inMainArea(leaf)) return
		this.#last = leaf
		this.#update()
	}

	/** `layout-change` and `file-open`: the followed leaf may have switched mode or file. */
	layoutChanged = (): void => this.#update()

	#update(): void {
		const next = this.#last ? this.hostOfLeaf(this.#last) : null
		if (next !== this.active) this.active = next
	}
}
