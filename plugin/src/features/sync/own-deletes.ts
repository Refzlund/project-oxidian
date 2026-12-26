import type { DeletedBy } from '@oxidian/sync-client'
import type { App } from 'obsidian'
import { OwnCalls } from './own-calls'

/*
	──────────────────────────────
	   Deletes made in Obsidian
	──────────────────────────────
	Obsidian tells of each file that is deleted, and not whether that was done in it or by another program. What is deleted in Obsidian,
	by the person, a plugin or sync, goes through one of the calls below. Each deletes, tells of it, and only then returns, on a computer
	and on a phone. Another program's deletes are found by looking at the disk, with none of these calls under way.

	→ KEY: what was deleted in Obsidian is counted with the many all the same: a plugin may delete a lot through these calls by mistake, and
	  one that deletes in another way looks like another program.
*/

/** Tells the deletes made in Obsidian from those of other programs, from when it's made until `stop`. */
export class OwnDeletes {
	private constructor(private readonly calls: OwnCalls) {}

	/**
	 * @description Listens to every call of Obsidian's that deletes.
	 * @returns null where one of them isn't there or can't be listened to: then nothing is known of who deletes, and nothing was changed
	 */
	static watch({ vault, fileManager }: App, now: () => number = Date.now): OwnDeletes | null {
		// (Those of the vault and the file manager call the adapter's. Listened to as well, a delete made in Obsidian isn't taken for another
		// program's by a version whose adapter has a further way to delete.)
		const calls = OwnCalls.listenTo(
			[
				{ on: vault.adapter, names: ['trashSystem', 'trashLocal', 'rmdir', 'remove'] },
				{ on: vault, names: ['delete', 'trash'] },
				{ on: fileManager, names: ['trashFile'] }
			],
			now
		)
		return calls && new OwnDeletes(calls)
	}

	/** Who deletes, or deleted, the file at a path: itself, or with a folder that it's in. */
	by(path: string): DeletedBy {
		const how = this.calls.on(path)
		return how === null ? 'another' : how === 'done' ? 'here' : how
	}

	/** Puts the calls back as they were. One that somebody else listens to by now stays below theirs, and only passes on. */
	stop(): void {
		this.calls.stop()
	}
}
