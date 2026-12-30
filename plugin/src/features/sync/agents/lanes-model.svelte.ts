/*
	──────────────────────────────
	   The lanes window's state
	──────────────────────────────
	The lanes waiting for the person, the open one's files with what each changes, what was chosen for the files that
	changed in both places, and merging or discarding.

	→ KEY: only what is on screen is merged, or deleted by discarding. A merge names its files, never "everything", and says which version of each
	  was shown (`LaneMergeRequest.seen`): of the texts when they're open, of the row otherwise. The server leaves a file
	  that is anything else by now (`changed`), and it is shown again.
	→ KEY: a file that moves on while the window is open says so on its row, and loses the choice made about it: the lane is
	  fetched again as the agent works, and the new version would otherwise pass for the one the person read.
	→ The server says who may merge what (`refused`); nothing here decides it.
*/

import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import { LIMITS, SyncError, type Lane, type LaneFile, type LaneMergeResult } from '@oxidian/protocol'
import { laneParts, type DiffPart } from './lane-diff'
import type { AgentPorts } from './ports'
import { cut, discardConfirm, discardLeft, errorText, isOldServer, mergedNotice, UPDATE_SERVER } from './wording'
import { whileWorking } from '../../../shared/held-work'

export type LanePorts = Pick<AgentPorts, 'api' | 'confirm' | 'notice' | 'open' | 'now' | 'onChanged'>

const KEEP = ['lane', 'base'] as const
type Keep = (typeof KEEP)[number]

/** A file's change on screen. */
interface Shown {
	/** Null while it's fetched the first time, or when it couldn't be. */
	parts: DiffPart[] | null
	/** Which version these texts are; null without any. */
	version: string | null
	error: string | null
}

export class LanesModel {
	lanes = $state<Lane[]>([])
	loaded = $state(false)
	error = $state<string | null>(null)
	busy = $state(false)
	now = $state(0)
	selected = $state<string | null>(null)
	files = $state<LaneFile[]>([])
	/** The files whose change is shown, by path, and the change once it's fetched. */
	readonly shown = new SvelteMap<string, Shown>()
	/** What was chosen for a file changed in both places. */
	readonly keep = new SvelteMap<string, Keep>()
	/** Files the person left out of the merge. */
	readonly left = new SvelteSet<string>()
	/** Files that changed after the person could look at them, until they look again. */
	readonly movedOn = new SvelteSet<string>()

	readonly lane: Lane | null = $derived(this.lanes.find((l) => l.laneId === this.selected) ?? null)
	/** What Merge would merge now: every file not left out, and those changed in both places once chosen. */
	readonly ready: LaneFile[] = $derived(this.files.filter((f) => !this.left.has(f.path) && (f.state !== 'conflict' || this.keep.has(f.path))))

	/** @param at - a lane to open, or a folder whose lane to open */
	constructor(
		private readonly ports: LanePorts,
		private readonly at: { laneId?: string; base?: string } = {}
	) {
		this.now = ports.now()
	}

	async load(): Promise<void> {
		try {
			this.lanes = (await this.ports.api.lanes()).filter((l) => l.state === 'open')
			this.error = null
		} catch (e) {
			this.error = isOldServer(e) ? UPDATE_SERVER : errorText(e, 'lane')
			return
		} finally {
			this.loaded = true
			this.now = this.ports.now()
		}
		const { laneId, base } = this.at
		const wanted = this.lane ?? this.lanes.find((l) => (laneId ? l.laneId === laneId : base !== undefined && l.base.toLowerCase() === base.toLowerCase())) ?? this.lanes[0]
		if (wanted) await this.open(wanted.laneId)
		else this.selected = null
	}

	/** Opens a lane, or looks at the open one again: choices about files still there are kept. */
	async open(laneId: string): Promise<void> {
		if (laneId !== this.selected) {
			this.files = []
			this.shown.clear()
			this.keep.clear()
			this.left.clear()
			this.movedOn.clear()
		}
		this.selected = laneId
		try {
			const diff = await this.ports.api.laneDiff(laneId)
			if (this.selected !== laneId) return
			this.took(diff.files)
			this.error = null
		} catch (e) {
			if (this.selected === laneId) this.error = errorText(e, 'lane')
		}
	}

	/** The version of a file the person has on screen. */
	private onScreen(file: LaneFile): string {
		return this.shown.get(file.path)?.version ?? file.version
	}

	/**
	 * Takes a fresh list of files. One that isn't the version on screen any more is marked, its choice is dropped, and its
	 * texts, when open, are fetched again (the old ones stay, as the old version, until the new ones are here).
	 */
	private took(files: LaneFile[]): void {
		const now = new Map(files.map((f) => [f.path, f]))
		const old = this.files
		const moved = old.filter((f) => now.has(f.path) && now.get(f.path)!.version !== this.onScreen(f))
		const gone = old.filter((f) => !now.has(f.path))
		this.files = files
		for (const { path } of gone) {
			this.shown.delete(path)
			this.keep.delete(path)
			this.left.delete(path)
			this.movedOn.delete(path)
		}
		for (const { path } of moved) {
			this.keep.delete(path)
			this.movedOn.add(path)
			if (this.shown.has(path)) void this.fetchTexts(now.get(path)!)
		}
	}

	/** Shows or hides what a file's change is. */
	async toggle(file: LaneFile): Promise<void> {
		this.movedOn.delete(file.path)
		if (this.shown.delete(file.path)) return
		this.shown.set(file.path, { parts: null, version: null, error: null })
		await this.fetchTexts(file)
	}

	/** Puts a file's texts on screen, with their version. */
	private async fetchTexts(file: LaneFile): Promise<void> {
		const { lane } = this
		if (!lane) return
		let shown: Shown
		try {
			const texts = await this.ports.api.laneTexts(lane.laneId, file.path)
			shown = { parts: laneParts(texts, lane.base, file.state === 'conflict'), version: texts.version, error: null }
		} catch (e) {
			// REPORT: said under the file.
			shown = { parts: null, version: null, error: errorText(e, 'lane') }
		}
		if (this.selected === lane.laneId && this.shown.has(file.path)) this.shown.set(file.path, shown)
	}

	choose(path: string, keep: string): void {
		const chosen = KEEP.find((k) => k === keep)
		// The lane's version of a blocked file can't be merged by anyone: it isn't offered, and not taken either.
		const blocked = this.files.some((f) => f.path === path && f.blocked)
		if (chosen && !(blocked && chosen === 'lane')) this.keep.set(path, chosen)
		else this.keep.delete(path)
	}

	/** Leaves a file out of the merge, or takes it in again. */
	include(path: string, yes: boolean): void {
		if (yes) this.left.delete(path)
		else this.left.add(path)
	}

	/** Opens the lane's own copy of a file. */
	openFile(file: LaneFile): void {
		if (this.lane) this.ports.open(`${this.lane.folder}/${file.path}`)
	}

	/** Merges what is on screen and not left out, as it is on screen, `LIMITS.laneBatch` files a call. */
	async merge(): Promise<void> {
		const { lane } = this
		const files = this.ready
		if (!lane || !files.length) return
		await this.run(async () => {
			// What was on screen as they pressed Merge, for every call: news may arrive between two.
			const asked = files.map((f) => ({ path: f.path, version: this.onScreen(f), keep: this.keep.get(f.path) }))
			const total: Pick<LaneMergeResult, 'merged' | 'conflicts' | 'refused' | 'changed'> = { merged: [], conflicts: [], refused: [], changed: [] }
			try {
				for (let i = 0; i < asked.length; i += LIMITS.laneBatch) {
					const batch = asked.slice(i, i + LIMITS.laneBatch)
					const keep = Object.fromEntries(batch.flatMap((f) => (f.keep ? [[f.path, f.keep]] : [])))
					const done = await this.ports.api.laneMerge(lane.laneId, {
						paths: batch.map((f) => f.path),
						seen: Object.fromEntries(batch.map((f) => [f.path, f.version])),
						...(Object.keys(keep).length ? { keep } : {})
					})
					total.merged.push(...done.merged)
					total.conflicts.push(...done.conflicts)
					total.refused.push(...done.refused)
					total.changed.push(...done.changed)
				}
			} finally {
				// Also when a later call failed: what the earlier ones merged is merged.
				if (Object.values(total).some((list) => list.length)) this.ports.notice(mergedNotice(total, lane.base))
				// Those left because they changed are on screen again as the server just said, marked, then as it says now.
				this.showAgain(total.changed)
				await this.load()
			}
		})
	}

	/** Puts files the server says are different by now on screen as they are, marked; those that came since are added. */
	private showAgain(changed: readonly LaneFile[]): void {
		if (!changed.length) return
		const now = new Map(changed.map((f) => [f.path, f]))
		const known = new Set(this.files.map((f) => f.path))
		this.took([...this.files.map((f) => now.get(f.path) ?? f), ...changed.filter((f) => !known.has(f.path))])
	}

	/** Closes the lane and deletes what was made in it, after asking; nothing, when any of it isn't as it was shown. */
	async discard(): Promise<void> {
		const { lane } = this
		if (!lane) return
		// Taken before asking: news may arrive behind the question, and nobody has looked at that.
		const seen = Object.fromEntries(this.files.map((f) => [f.path, this.onScreen(f)]))
		if (!(await this.ports.confirm(`Discard ${cut(lane.name)}?`, discardConfirm(lane), 'Discard'))) return
		await this.run(async () => {
			try {
				await this.ports.api.laneDiscard(lane.laneId, seen)
				this.ports.notice(`${cut(lane.name)} is discarded.`)
			} catch (e) {
				if (!(e instanceof SyncError && e.code === 'changed')) throw e
				// RECOVER: nothing was deleted; what changed is shown again, and Discard asks again.
				const changed = Array.isArray(e.detail) ? (e.detail as LaneFile[]) : []
				this.ports.notice(discardLeft(changed.length))
				if (this.selected === lane.laneId) this.showAgain(changed)
			}
			await this.load()
		})
	}

	private async run(action: () => Promise<void>): Promise<void> {
		if (this.busy) return
		this.busy = true
		try {
			await whileWorking('a lane being merged', action)
		} catch (e) {
			// REPORT: shown to the person.
			this.ports.notice(`Lanes: ${errorText(e, 'lane')}`)
		} finally {
			this.busy = false
		}
	}
}
