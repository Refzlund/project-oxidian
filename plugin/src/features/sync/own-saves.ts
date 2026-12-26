import { JUST_MS, type SavedHere } from '@oxidian/sync-client'
import type { App, TextFileView } from 'obsidian'
import { OwnCalls } from './own-calls'

/*
	──────────────────────────────
	   How a file was saved here
	──────────────────────────────
	Whoever reads a file and writes it whole a moment later may have missed what came in between, and sync puts that back (`JustWritten` in the sync
	client). Two of Obsidian's own ways to save miss nothing, and what they take out is meant to go: a note's new name in the links to it, a task that is
	ticked in a list, a tab that saves what it shows. A plugin that reads a file and then calls `modify` may miss something, but hardly ever does.

	→ KEY: told by the very text that was saved, not by when: another program may write into the same file in the same moment.
	→ GOTCHA: `modify` calls the adapter's `write` with the same text, so a view's own save comes in twice: what is known best of a text counts.
*/

/** So many saves are kept of one file: the latest. */
const MOST = 8
/** For so long a call that is under way is waited for: Obsidian tells of a change before the call that made it has returned. */
const WAITS_MS = 500

/**
 * What a text is known by, as views have it: without the mark that a file may start with, and with one kind of line breaks. (Its length and two hashes
 * of the kind of FNV-1a. The texts themselves are too much to keep: a note's new name may change thousands of others.)
 */
function markOf(text: string): string {
	const plain = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
	let [a, b] = [0x811c9dc5, 0x01000193]
	for (let i = 0; i < plain.length; i++) {
		const letter = plain.charCodeAt(i)
		a = Math.imul(a ^ letter, 0x01000193)
		b = Math.imul(b ^ letter, 0x5bd1e995)
	}
	return `${plain.length} ${a} ${b}`
}

/** Knows how texts were saved, from when it's made until `stop`. */
export class OwnSaves {
	private readonly saves = new Map<string, { mark: string; how: SavedHere; at: number }[]>()
	private calls: OwnCalls | null = null

	private constructor(private readonly now: () => number) {}

	/** @returns null where Obsidian's calls can't be listened to: then nothing is known, and nothing was changed */
	static watch({ vault, workspace }: App, now: () => number = Date.now): OwnSaves | null {
		const own = new OwnSaves(now)
		/** Whether a view of the file is just saving this. (It notes it down before it calls, so no view has it from the disk.) */
		const isSaving = (path: string, text: string) => {
			let is = false
			workspace.iterateAllLeaves((leaf) => {
				const view = leaf.view as (TextFileView & { lastSavedData?: unknown }) | undefined
				is ||= view?.file?.path === path && view.lastSavedData === text
			})
			return is
		}
		own.calls = OwnCalls.listenTo(
			[
				{ on: vault.adapter, names: ['process'], told: (path) => (text) => own.keep(path, text, 'in step') },
				{ on: vault.adapter, names: ['write'], told: (path, [, text]) => own.keep(path, text, 'by a plugin') },
				{ on: vault, names: ['modify'], told: (path, [, text]) => (typeof text === 'string' && isSaving(path, text) ? own.keep(path, text, 'in step') : undefined) }
			],
			now
		)
		return own.calls && own
	}

	/** How the text that a file holds was saved. Null: by another program, or too long ago. */
	async saved(path: string, text: string): Promise<SavedHere | null> {
		for (let waited = 0; waited < WAITS_MS && this.calls?.on(path) === 'under way'; waited += 5) await new Promise((done) => window.setTimeout(done, 5))
		const saves = this.saves.get(path)
		if (!saves) return null
		const [mark, since] = [markOf(text), this.now() - JUST_MS]
		const hows = saves.filter((one) => one.mark === mark && one.at >= since).map(({ how }) => how)
		return hows.find((how) => how === 'in step') ?? hows[0] ?? null
	}

	stop(): void {
		this.calls?.stop()
		this.saves.clear()
	}

	private keep(path: string, text: unknown, how: SavedHere): void {
		if (typeof text !== 'string') return
		const since = this.now() - JUST_MS
		const saves = this.saves.get(path) ?? []
		// (Set anew, it's the last of them: those of long ago come first.)
		this.saves.delete(path)
		for (const [other, its] of this.saves) {
			if (its.at(-1)!.at >= since) break
			this.saves.delete(other)
		}
		this.saves.set(path, [...saves, { mark: markOf(text), how, at: this.now() }].slice(-MOST))
	}
}
