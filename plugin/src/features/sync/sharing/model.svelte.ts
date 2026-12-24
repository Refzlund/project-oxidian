/*
	──────────────────────────────
	   The Sharing view's state
	──────────────────────────────
	What the modal shows (the tree, which folders are open, the selection, the filter) and what its menus do.
	Obsidian and the server stay behind `SharingPorts`, so this runs in tests without either.

	→ Making something Private applies as soon as the server answers, and only then is it shown as Private (`marking` says so
	  meanwhile); making it Shared asks first (the server then waits 30 quiet seconds before anyone else gets it).
	→ The tree comes from the server only: the local vault can't say who else sees a file.
*/

import { SvelteSet } from 'svelte/reactivity'
import type { PathSetting, Person, PersonId, RuleInput, SharingTree } from '@oxidian/protocol'
import { atOnceQuestion, shareAll, sharedText } from '../held'
import { buildTree, filesIn, findNode, foldersTo, isClosed, markAgain, NO_FILTER, toggleOf, toggleOps, visibleRows, type FileNode, type Filter, type FolderNode, type Row, type SharingKind, type TreeNode } from './tree'
import { closedAnywayText, goneText, markedText, markingText, notMarkedText, privateConfirm, shareConfirm, unknownMarkText, whyNotMarked, type Names } from './wording'
import type { DeviceChoice } from './device-choice'
import type { DeviceMode } from '@oxidian/sync-client'

/** What the model needs from Obsidian and the server. */
export interface SharingPorts {
	/** The reader's person id. */
	me: PersonId
	/** The vault's settings folder (`.obsidian`), which has no switches. */
	configDir: string
	/** Everything the view shows, fetched afresh. */
	load(): Promise<{ tree: SharingTree; people: Person[]; rules: RuleInput[] }>
	/** Sets or clears a Private mark (see `PathSetting`). */
	setMark(kind: PathSetting['kind'], target: string, level: 'hidden' | null): Promise<void>
	/** Removes `Private` from a note's properties. */
	removeProperty(path: string): Promise<void>
	/** Asks before a change; resolves true to go ahead. */
	confirm(text: string, action: string): Promise<boolean>
	/** Says something briefly (an error, what just changed). */
	notice(text: string): void
	/**
	 * Says something of a row for as long as it takes, also once the view is closed; what it returns says what came of it instead.
	 * `stays`: until the reader has seen it, or tries again (sayings.ts).
	 */
	progress(path: string, text: string): (result: string, stays: boolean) => void
	/** The owner's "Share as it is now" for a held file. */
	release(fileId: string): Promise<void>
	/** Opens a file in the workspace. */
	open(path: string): void
	/** The reader's clock. */
	now(): number
	/** What this device keeps of a path, and where that comes from. */
	deviceChoice(path: string): DeviceChoice
	/** Chooses what this device keeps (asks first when files would go); resolves whether it went ahead. */
	chooseDevice(path: string, mode: DeviceMode | null): Promise<boolean>
	/** This device's quiet period for files on demand, in days (0: never cleared). */
	demandDays(): number
	/** How many placeholders (files on demand not downloaded) are under a path. */
	placeholders(path: string): number
	/** Downloads every placeholder under a path ("Download now"). */
	download(path: string): Promise<void>
}

export class SharingModel {
	root = $state<FolderNode | null>(null)
	names = $state<Names>(new Map())
	/** Rule id → "2: file.inFolder("Family")", as the rules editor numbers them. */
	ruleNames = $state<ReadonlyMap<string, string>>(new Map())
	readonly expanded = new SvelteSet<string>()
	selected = $state<string | null>(null)
	filter = $state<Filter>({ ...NO_FILTER, sharing: [], device: [] })
	error = $state<string | null>(null)
	busy = $state(false)
	/** The row being made Private: the server hasn't answered yet, so it isn't. */
	marking = $state<string | null>(null)
	loaded = $state(false)
	/** The reader's clock minus the server's, for countdowns. */
	skew = $state(0)
	now = $state(0)

	readonly rows: Row[] = $derived(this.root ? visibleRows(this.root, this.expanded, this.filter, (path) => this.deviceChoice(path).mode) : [])
	readonly selectedNode: TreeNode | null = $derived(this.root && this.selected !== null ? findNode(this.root, this.selected) : null)

	constructor(private readonly ports: SharingPorts) {
		this.now = ports.now()
	}

	get me(): PersonId {
		return this.ports.me
	}

	/** Fetches the tree again, keeping what's open and selected. */
	async load(): Promise<void> {
		try {
			const { tree, people, rules } = await this.ports.load()
			this.now = this.ports.now()
			this.skew = this.now - tree.now
			this.names = new Map(people.map((p) => [p.personId, p.name]))
			this.ruleNames = new Map(rules.map((r, i) => [r.id, `${i + 1}: ${typeof r.filter === 'string' ? r.filter : JSON.stringify(r.filter)}`]))
			this.root = buildTree(tree, this.ports.me, this.skew, this.ports.configDir)
			this.error = null
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e)
		} finally {
			this.loaded = true
		}
	}

	/** Opens the folders down to a file or folder and selects it. */
	reveal(path: string): void {
		for (const folder of foldersTo(path)) this.expanded.add(folder)
		this.selected = path
	}

	/** Opens or closes a folder. */
	setOpen(path: string, open: boolean): void {
		if (open) this.expanded.add(path)
		else this.expanded.delete(path)
	}

	/** Moves the selection by `delta` rows (the arrow keys). */
	move(delta: number): void {
		const rows = this.rows
		if (!rows.length) return
		const at = rows.findIndex((r) => r.node.path === this.selected)
		const next = at < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + delta))
		this.selected = rows[next].node.path
	}

	/** Whether anything is about to change on its own (a countdown, a new file): the view then refreshes sooner. */
	get changing(): boolean {
		const walk = (node: FolderNode): boolean =>
			node.children.some((c) => (c.kind === 'folder' ? walk(c) : c.status === 'becoming' || c.status === 'new'))
		return !!this.root && walk(this.root)
	}

	/** Goes up after each device choice, so rows read the device's settings again. */
	deviceVersion = $state(0)

	/** This device's quiet period for files on demand (see `demandText`). */
	demandDays(): number {
		return this.ports.demandDays()
	}

	/** What this device keeps of a row (read again after each choice). */
	deviceChoice(path: string): DeviceChoice {
		void this.deviceVersion
		return this.ports.deviceChoice(path)
	}

	/** Chooses what this device keeps of a row: kept, on demand or not here. */
	async chooseDevice(node: TreeNode, mode: DeviceMode): Promise<void> {
		if (this.busy || !node.path) return
		this.busy = true
		try {
			if (await this.ports.chooseDevice(node.path, mode)) this.deviceVersion++
		} finally {
			this.busy = false
		}
	}

	/** Turns one filter option on or off. */
	toggleFilter(group: 'sharing', value: SharingKind): void
	toggleFilter(group: 'device', value: DeviceMode): void
	toggleFilter(group: 'sharing' | 'device', value: string): void {
		const list = this.filter[group] as string[]
		const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value]
		this.filter = { ...this.filter, [group]: next }
	}

	/** Shows everything again (the search stays). */
	clearFilter(): void {
		this.filter = { ...this.filter, sharing: [], device: [] }
	}

	/** How many files on demand under a row aren't downloaded (read again after each choice). */
	placeholders(path: string): number {
		void this.deviceVersion
		return this.ports.placeholders(path)
	}

	/** "Download now" on a row. */
	async download(node: TreeNode): Promise<void> {
		if (this.busy) return
		this.busy = true
		try {
			await this.ports.download(node.path)
			this.deviceVersion++
		} finally {
			this.busy = false
		}
	}

	/** Makes a row Private or Shared, as chosen from its menu; nothing when it already is (or can't be changed). */
	async setPrivate(node: TreeNode, makePrivate: boolean): Promise<void> {
		const plan = toggleOps(node)
		if (plan?.makePrivate === makePrivate) await this.toggle(node, plan)
		else if (makePrivate) await this.toggle(node, markAgain(node))
	}

	/** "Share as it is now" for one of the reader's held files. */
	async release(node: FileNode): Promise<void> {
		const question = atOnceQuestion(node)
		if (question && !(await this.ports.confirm(`${node.path}: ${question}`, 'Share'))) return
		this.busy = true
		const tried = await shareAll([node], this.ports.release)
		await this.load()
		this.busy = false
		const waiting = this.root && !this.error ? new Set(filesIn(this.root).flatMap((f) => (f.status === 'held' || f.status === 'new' ? [f.fileId] : []))) : null
		const { text, stays } = sharedText(tried, waiting)
		// (That it went well is seen on its row, unless the view couldn't be fetched again: that still says that it's held.)
		if (stays || !waiting) this.ports.notice(`Sharing: ${text}`)
	}

	open(path: string): void {
		this.ports.open(path)
	}

	/**
	 * Switches a row between Private and Shared. Private asks only when other people's files are in the folder, and applies once the
	 * server has answered; Shared asks first, saying who will see what.
	 */
	async toggle(node: TreeNode, plan = toggleOps(node)): Promise<void> {
		if (!plan || this.busy) return
		const { makePrivate, ops } = plan
		const text = makePrivate ? privateConfirm(node, this.names) : shareConfirm(node, this.names, this.ports.me)
		if (text && !(await this.ports.confirm(text, makePrivate ? 'Make private' : 'Share'))) return
		this.busy = true
		const said = makePrivate ? this.ports.progress(node.path, markingText(node.name)) : null
		if (makePrivate) this.marking = node.path
		try {
			for (const op of ops) {
				if (op.op === 'mark') await this.ports.setMark(op.kind, op.target, op.level)
				else await this.ports.removeProperty(op.path)
			}
			await this.load()
			said?.(markedText(node.name), false)
		} catch (e) {
			if (!said) return this.ports.notice(`Sharing: ${e instanceof Error ? e.message : String(e)}`)
			// The server may have done it all the same (the connection went before its answer came): it's asked.
			await this.load()
			said(...this.standsAs(node, whyNotMarked(e)))
		} finally {
			this.marking = null
			this.busy = false
		}
	}

	/**
	 * What to say of a row that couldn't be made Private, and whether that stays, by the tree that was just asked for.
	 * → KEY: by what others get of it, not by the mark.
	 */
	private standsAs({ path, name }: TreeNode, why: string): [text: string, stays: boolean] {
		if (!this.root || this.error) return [unknownMarkText(name, why), true]
		const now = findNode(this.root, path)
		if (!now) return [goneText(name, why), true]
		if (!isClosed(now)) return [notMarkedText(name, why), true]
		return toggleOf(now).state === 'on' ? [markedText(name), false] : [closedAnywayText(now, why), true]
	}
}
