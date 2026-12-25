import type { DeletedBy } from '@oxidian/sync-client'
import { normalizePath, type App } from 'obsidian'

/*
	──────────────────────────────
	   Deletes made in Obsidian
	──────────────────────────────
	Obsidian tells of each file that is deleted, and not whether that was done in it or by another program. What is deleted in Obsidian,
	by the person, a plugin or sync, goes through one of the calls below. Each deletes, tells of it, and only then returns, on a computer
	and on a phone. Another program's deletes are found by looking at the disk, with none of these calls under way.

	→ KEY: what was deleted in Obsidian is counted with the many all the same: a plugin may delete a lot through these calls by mistake, and
	  one that deletes in another way looks like another program.
	→ GOTCHA: these calls are everybody's. Theirs is what is called, with what it was given, and what it returns or throws goes back to the
	  caller. A promise is passed on by a `then` of its own, so one that fails with nobody listening is reported as it would have been.
*/

/** A function of Obsidian's that deletes something; what it deletes is its first argument, as a path or as a file or folder. */
type DeleteCall = (this: unknown, ...args: unknown[]) => unknown

/**
 * How long after a call has returned what it deleted still counts as its own: Obsidian stops waiting for a disk that doesn't answer, and
 * would tell later in a version that worked otherwise.
 */
const STILL_ITS_OWN_MS = 5_000
/** A call that hasn't returned after so long is stuck: what it was to delete is no longer waited for. */
const STUCK_MS = 600_000

const pathOf = (what: unknown): string | null => {
	const path = typeof what === 'string' ? what : (what as { path?: unknown } | null | undefined)?.path
	return typeof path === 'string' ? normalizePath(path) : null
}

/** Tells the deletes made in Obsidian from those of other programs, from when it's made until `stop`. */
export class OwnDeletes {
	/** What is being deleted now: when each call that does it began. */
	private readonly going = new Map<string, number[]>()
	/** What was deleted lately, and when its call returned. */
	private readonly done = new Map<string, number>()
	private readonly undo: (() => void)[] = []
	private stopped = false

	private constructor(private readonly now: () => number) {}

	/**
	 * @description Listens to every call of Obsidian's that deletes.
	 * @returns null where one of them isn't there or can't be listened to: then nothing is known of who deletes, and nothing was changed
	 */
	static watch({ vault, fileManager }: App, now: () => number = Date.now): OwnDeletes | null {
		const own = new OwnDeletes(now)
		// (Those of the vault and the file manager call the adapter's. Listened to as well, a delete made in Obsidian isn't taken for another
		// program's by a version whose adapter has a further way to delete.)
		const calls: [object, string[]][] = [
			[vault.adapter, ['trashSystem', 'trashLocal', 'rmdir', 'remove']],
			[vault, ['delete', 'trash']],
			[fileManager, ['trashFile']]
		]
		try {
			for (const [on, names] of calls) for (const name of names) own.listen(on as Record<string, unknown>, name)
			return own
		} catch {
			// RECOVER: as before there was this. The person can do nothing about it, and nothing they had is missing.
			own.stop()
			return null
		}
	}

	/** Who deletes, or deleted, the file at a path: itself, or with a folder that it's in. */
	by(path: string): DeletedBy {
		const now = this.now()
		let here = false
		// (By its own path and each of its folders. Gone through one by one, the deletes of a few seconds took seconds themselves.)
		for (let at = normalizePath(path); at; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
			if (this.going.get(at)?.some((since) => now - since < STUCK_MS)) return 'under way'
			here ||= this.going.has(at) || now - (this.done.get(at) ?? -Infinity) <= STILL_ITS_OWN_MS
		}
		return here ? 'here' : 'another'
	}

	/** Puts the calls back as they were. One that somebody else listens to by now stays below theirs, and only passes on. */
	stop(): void {
		this.stopped = true
		for (const undo of this.undo.splice(0).reverse()) {
			try {
				undo()
			} catch {
				// RECOVER: it stays, and only passes on.
			}
		}
	}

	private listen(on: Record<string, unknown>, name: string): void {
		const theirs = on[name]
		if (typeof theirs !== 'function') throw new Error(`no ${name}`)
		const [call, heard] = [theirs as DeleteCall, (what: unknown) => this.begin(what)]
		const stopped = () => this.stopped
		const ours: DeleteCall = function (this: unknown, ...args) {
			if (stopped()) return call.apply(this, args)
			const end = heard(args[0])
			let result: unknown
			try {
				result = call.apply(this, args)
			} catch (e) {
				end()
				throw e
			}
			if (!(result instanceof Promise)) {
				end()
				return result
			}
			return result.then(
				(value: unknown) => {
					end()
					return value
				},
				(e: unknown) => {
					end()
					throw e
				}
			)
		}
		const before = Object.getOwnPropertyDescriptor(on, name)
		on[name] = ours
		// (An object that takes no changes may refuse without a word.)
		if (on[name] !== ours) throw new Error(`can't listen to ${name}`)
		this.undo.push(() => {
			if (on[name] !== ours) return
			if (before) Object.defineProperty(on, name, before)
			else delete on[name]
		})
	}

	/** @returns what says that the call has returned */
	private begin(what: unknown): () => void {
		const path = pathOf(what)
		if (path === null) return () => {}
		const since = this.now()
		this.going.set(path, [...(this.going.get(path) ?? []), since])
		return () => {
			const left = this.going.get(path)!
			left.splice(left.indexOf(since), 1)
			if (!left.length) this.going.delete(path)
			// (Set anew, it's the last of them: those that were done long ago come first, and are let go of.)
			this.done.delete(path)
			this.done.set(path, this.now())
			for (const [old, at] of this.done) {
				if (this.now() - at <= STILL_ITS_OWN_MS) break
				this.done.delete(old)
			}
		}
	}
}
