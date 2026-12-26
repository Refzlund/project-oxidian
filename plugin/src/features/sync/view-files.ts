import { JustWritten, type MergeRecords, type SyncEngine } from '@oxidian/sync-client'
import type { NoteFiles, Replaces } from '../../shared/save-over'

/**
 * What spreadsheets and drawings save their files through, and learn what a program that saved one had read (see `shared/save-over.ts`).
 *
 * → KEY: of a file that is synced, sync knows both, also what it wrote into it itself, and another view of the note. Of one that isn't, or as long as sync
 *   is off, what was just saved here is remembered by the file's path.
 */
export class ViewFiles implements NoteFiles {
	private readonly here = new JustWritten(Date.now)

	constructor(
		private readonly engine: () => SyncEngine | null,
		readonly replaces: Replaces
	) {}

	/** Sync, and the id it has a file under; null when it has none. */
	private synced(path: string): { engine: SyncEngine; fileId: string } | null {
		const engine = this.engine()
		const fileId = engine?.fileIdOf(path)
		return engine && fileId ? { engine, fileId } : null
	}

	saved(path: string, before: string, text: string): void {
		const synced = this.synced(path)
		if (synced) synced.engine.viewSaved(synced.fileId, before, text)
		else this.here.wrote(path, before, text)
	}

	async ofLast(path: string, now: string, last: string, merge: MergeRecords): Promise<string> {
		const synced = this.synced(path)
		if (synced) return synced.engine.ofLast(synced.fileId, now, last, merge)
		return this.here.ofLast(path, { older: this.here.older(path, now, last), now, last }, merge)
	}
}
