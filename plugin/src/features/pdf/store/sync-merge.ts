import type { NoteMerges } from '@oxidian/sync-client'
import { isCompanionPath } from '../core/companion'
import { companionNoteMerge } from '../core/note-merge'

/** What registering the merge needs of the plugin: its clean-ups, and its sync's merges. */
export interface MergeHost {
	register(cleanUp: () => void): void
	sync: { merges: Pick<NoteMerges, 'register'> }
}

/**
 * Has sync merge companion notes (main notes and their parts) annotation by annotation when it merges one no editor
 * holds (`core/note-merge.ts`), rather than line by line. Taken away when the plugin unloads.
 *
 * Called once the plugin's sync exists (`start.ts`, after `registerSync`): its merges last the plugin's life, so
 * this holds whether sync is on yet or not, and for each engine sync turned on again makes.
 */
export function registerPdfSyncMerge(plugin: MergeHost): void {
	plugin.register(plugin.sync.merges.register('PDFs', isCompanionPath, (base, disk, doc) => companionNoteMerge(base, disk, doc)))
}
