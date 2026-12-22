/*
	──────────────────────────────
	   The lanes window's state
	──────────────────────────────
	The lanes waiting for the person, the open one's files with what each changes, what was chosen for the files that
	changed in both places, and merging or discarding.

	→ KEY: a merge names the files that are on screen, never "everything": what an agent adds to its lane while the person
	  reads must not be merged unseen. The lane is also compared again just before, and a different answer stops the merge.
	→ The server says who may merge what (`refused`); nothing here decides it.
*/

import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import { LIMITS, type Lane, type LaneFile, type LaneMergeResult } from '@oxidian/protocol'
import { laneParts, type DiffPart } from './lane-diff'
import type { AgentPorts } from './ports'
import { discardConfirm, errorText, isOldServer, LANE_MOVED_ON, mergedNotice, UPDATE_SERVER } from './wording'

export type LanePorts = Pick<AgentPorts, 'api' | 'confirm' | 'notice' | 'open' | 'now' | 'onChanged'>

const KEEP = ['lane', 'base'] as const
type Keep = (typeof KEEP)[number]

/** Whether two answers say the same about every file. */
const sameFiles = (a: readonly LaneFile[], b: readonly LaneFile[]) => {
	const key = (files: readonly LaneFile[]) => files.map((f) => `${f.path}\u0000${f.change}\u0000${f.state}`).sort().join('\n')
	return key(a) === key(b)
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
	readonly shown = new SvelteMap<string, { parts: DiffPart[] | null; error: string | null }>()
	/** What was chosen for a file changed in both places. */
	readonly keep = new SvelteMap<string, Keep>()
	/** Files the person left out of the merge. */
	readonly left = new SvelteSet<string>()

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

	/** Takes a fresh list of files. A file whose state moved on is shown and chosen afresh. */
	private took(files: LaneFile[]): void {
		const now = new Map(files.map((f) => [f.path, f]))
		for (const old of this.files) {
			const next = now.get(old.path)
			if (next && next.state === old.state && next.change === old.change) continue
			this.shown.delete(old.path)
			this.keep.delete(old.path)
			if (!next) this.left.delete(old.path)
		}
		this.files = files
	}

	/** Shows or hides what a file's change is. */
	async toggle(file: LaneFile): Promise<void> {
		const { lane } = this
		if (!lane) return
		if (this.shown.delete(file.path)) return
		this.shown.set(file.path, { parts: null, error: null })
		let shown: { parts: DiffPart[] | null; error: string | null }
		try {
			shown = { parts: laneParts(await this.ports.api.laneTexts(lane.laneId, file.path), lane.base, file.state === 'conflict'), error: null }
		} catch (e) {
			// REPORT: said under the file.
			shown = { parts: null, error: errorText(e, 'lane') }
		}
		if (this.selected === lane.laneId && this.shown.has(file.path)) this.shown.set(file.path, shown)
	}

	choose(path: string, keep: string): void {
		const chosen = KEEP.find((k) => k === keep)
		if (chosen) this.keep.set(path, chosen)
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

	/** Merges what is on screen and not left out, `LIMITS.laneBatch` files a call. */
	async merge(): Promise<void> {
		const { lane } = this
		const files = this.ready
		if (!lane || !files.length) return
		await this.run(async () => {
			const again = await this.ports.api.laneDiff(lane.laneId)
			if (!sameFiles(again.files, this.files)) {
				this.took(again.files)
				this.shown.clear()
				return this.ports.notice(LANE_MOVED_ON)
			}
			const total: Pick<LaneMergeResult, 'merged' | 'conflicts' | 'refused'> = { merged: [], conflicts: [], refused: [] }
			try {
				for (let i = 0; i < files.length; i += LIMITS.laneBatch) {
					const paths = files.slice(i, i + LIMITS.laneBatch).map((f) => f.path)
					const keep = Object.fromEntries(paths.flatMap((p) => (this.keep.has(p) ? [[p, this.keep.get(p)!]] : [])))
					const done = await this.ports.api.laneMerge(lane.laneId, { paths, ...(Object.keys(keep).length ? { keep } : {}) })
					total.merged.push(...done.merged)
					total.conflicts.push(...done.conflicts)
					total.refused.push(...done.refused)
				}
			} finally {
				// Also when a later call failed: what the earlier ones merged is merged.
				if (total.merged.length || total.conflicts.length || total.refused.length) this.ports.notice(mergedNotice(total, lane.base))
				await this.load()
			}
		})
	}

	/** Deletes the lane's folder, after asking. */
	async discard(): Promise<void> {
		const { lane } = this
		if (!lane || !(await this.ports.confirm(`Discard ${lane.name}?`, discardConfirm(lane), 'Discard'))) return
		await this.run(async () => {
			await this.ports.api.laneDiscard(lane.laneId)
			this.ports.notice(`${lane.name} is discarded.`)
			await this.load()
		})
	}

	private async run(action: () => Promise<void>): Promise<void> {
		if (this.busy) return
		this.busy = true
		try {
			await action()
		} catch (e) {
			// REPORT: shown to the person.
			this.ports.notice(`Lanes: ${errorText(e, 'lane')}`)
		} finally {
			this.busy = false
		}
	}
}
