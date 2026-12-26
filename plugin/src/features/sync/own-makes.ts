import type { MadeBy } from '@oxidian/sync-client'
import type { App, TFile } from 'obsidian'
import { OwnCalls } from './own-calls'

/*
	──────────────────────────────
	   Files made in Obsidian
	──────────────────────────────
	Obsidian tells of each new file and each change, and not whether that was done in it or by another program. What is made in Obsidian, by the
	person, a plugin or sync, goes through one of the calls below: written, copied, or given its name there.

	→ KEY: it matters for copies of files that others don't see alone (`MayBe` in the sync client). Taken for another program's, a file waits
	  only if it's such a copy.
*/

/** What is written so long after a call of Obsidian's has returned was written by another program. (Disks round their times.) */
const LATER_MS = 1_000

/** Tells the files made in Obsidian from those of other programs, from when it's made until `stop`. */
export class OwnMakes {
	private constructor(
		private readonly calls: OwnCalls,
		/** When something was last written in a file, by the disk. */
		private readonly writtenAt: (path: string) => number | undefined
	) {}

	/**
	 * @description Listens to every call of Obsidian's that makes a file, or gives one its name.
	 * @returns null where one that is always there isn't, or can't be listened to: then nothing is known of who makes files, and nothing was changed
	 */
	static watch({ vault }: App, now: () => number = Date.now): OwnMakes | null {
		// (The vault's call the adapter's. Listened to as well, a file made in Obsidian isn't taken for another program's by a version whose adapter has
		// a further way to write.)
		const calls = OwnCalls.listenTo(
			[
				{ on: vault.adapter, names: ['write', 'writeBinary', 'append', 'process'] },
				{ on: vault.adapter, names: ['appendBinary'], mayLack: true },
				{ on: vault.adapter, names: ['copy', 'rename'], at: 1 },
				{ on: vault, names: ['create', 'createBinary'] },
				{ on: vault, names: ['copy', 'rename'], at: 1 }
			],
			now
		)
		return calls && new OwnMakes(calls, (path) => (vault.getAbstractFileByPath(path) as Partial<TFile> | null)?.stat?.mtime)
	}

	/** Who made the file at a path or wrote in it, asked as Obsidian tells of it: itself, or with a folder that it's in. */
	by(path: string): MadeBy {
		const [is, done] = [this.calls.on(path), this.calls.doneAt(path)]
		if (is === null) return 'another'
		// (Sync writes a file, say, and a program writes it over in the next seconds.)
		return is === 'done' && done !== null && (this.writtenAt(path) ?? 0) > done + LATER_MS ? 'another' : 'here'
	}

	stop(): void {
		this.calls.stop()
	}
}
