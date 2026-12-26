import { normalizePath } from 'obsidian'

/*
	──────────────────────────────
	   What is done through Obsidian
	──────────────────────────────
	Obsidian tells of what happens to a file, and not whether that was done in it or by another program. Whatever the person, a plugin or sync
	does goes through its calls. They are listened to here, for what each works on (own-deletes.ts, own-makes.ts, own-saves.ts).

	→ GOTCHA: these calls are everybody's. Theirs is what is called, with what it was given, and what it returns or throws goes back to the
	  caller. A promise is passed on by a `then` of its own, so one that fails with nobody listening is reported as it would have been.
*/

/** A call of Obsidian's: what it works on is one of its arguments, as a path or as a file or folder. */
type Call = (this: unknown, ...args: unknown[]) => unknown

/** Calls of one object, by their names. */
export interface CallsOf {
	on: object
	names: readonly string[]
	/** Which argument is what they work on. (0) */
	at?: number
	/** An Obsidian may lack them. */
	mayLack?: true
	/**
	 * Told of each call as it begins: the path, and all that it was given. What it returns is told what the call returned. An error of either is
	 * Oxidian's own, and the call goes on.
	 */
	told?: (path: string, args: unknown[]) => ((value: unknown) => void) | void
}

/** Tells what listens, and never fails: the call is somebody else's, and what they save has to be saved. */
function tell<T>(listener: () => T): T | undefined {
	try {
		return listener()
	} catch (e) {
		// REPORT: what was to be known of this call isn't.
		console.error("Oxidian: couldn't take note of a call of Obsidian's", e)
		return undefined
	}
}

/**
 * How long after a call has returned what it worked on still counts as its own: Obsidian stops waiting for a disk that doesn't answer, and
 * would tell later in a version that worked otherwise.
 */
const STILL_ITS_OWN_MS = 5_000
/** A call that hasn't returned after so long is stuck: what it was to do is no longer waited for. */
const STUCK_MS = 600_000

const pathOf = (what: unknown): string | null => {
	const path = typeof what === 'string' ? what : (what as { path?: unknown } | null | undefined)?.path
	return typeof path === 'string' ? normalizePath(path) : null
}

/** Listens to some of Obsidian's calls, from when it's made until `stop`. */
export class OwnCalls {
	/** What is being worked on now: when each call that does it began. */
	private readonly going = new Map<string, number[]>()
	/** What was worked on lately, and when its call returned. */
	private readonly done = new Map<string, number>()
	private readonly undo: (() => void)[] = []
	private stopped = false

	private constructor(private readonly now: () => number) {}

	/** @returns null where one of them isn't there or can't be listened to: then nothing is known, and nothing was changed */
	static listenTo(calls: readonly CallsOf[], now: () => number): OwnCalls | null {
		const own = new OwnCalls(now)
		try {
			for (const { on, names, at = 0, mayLack, told } of calls) for (const name of names) if (!mayLack || typeof (on as Record<string, unknown>)[name] === 'function') own.listen(on as Record<string, unknown>, name, at, told)
			return own
		} catch {
			// RECOVER: as before there was this. The person can do nothing about it, and nothing they had is missing.
			own.stop()
			return null
		}
	}

	/** Whether one of the calls works on what is at a path, or did so just now: on itself, or on a folder that it's in. Null: none did. */
	on(path: string): 'under way' | 'done' | null {
		const now = this.now()
		let isDone = false
		// (By its own path and each of its folders. Gone through one by one, the deletes of a few seconds took seconds themselves.)
		for (let at = normalizePath(path); at; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
			if (this.going.get(at)?.some((since) => now - since < STUCK_MS)) return 'under way'
			isDone ||= this.going.has(at) || now - (this.done.get(at) ?? -Infinity) <= STILL_ITS_OWN_MS
		}
		return isDone ? 'done' : null
	}

	/** When the last call that worked on just this returned, if that was a moment ago. */
	doneAt(path: string): number | null {
		return this.done.get(normalizePath(path)) ?? null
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

	private listen(on: Record<string, unknown>, name: string, which: number, told?: CallsOf['told']): void {
		const theirs = on[name]
		if (typeof theirs !== 'function') throw new Error(`no ${name}`)
		const [call, heard] = [theirs as Call, (what: unknown) => this.begin(what)]
		const stopped = () => this.stopped
		const ours: Call = function (this: unknown, ...args) {
			if (stopped()) return call.apply(this, args)
			const end = heard(args[which])
			const path = told && pathOf(args[which])
			const returned = path ? tell(() => told(path, args)) : undefined
			const givesBack = (value: unknown) => {
				if (returned) tell(() => returned(value))
				end()
				return value
			}
			let result: unknown
			try {
				result = call.apply(this, args)
			} catch (e) {
				end()
				throw e
			}
			if (!(result instanceof Promise)) return givesBack(result)
			return result.then(givesBack, (e: unknown) => {
				end()
				throw e
			})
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
