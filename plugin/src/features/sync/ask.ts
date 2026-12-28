import { confirmChoice, type ConfirmChoice } from '../../shared/confirm-choice'
import type { SyncController } from './index'

/**
 * Asks in the sync settings before something is changed for good, in Obsidian's own window. (Not with the browser's `confirm`: nothing here
 * could keep an Enter that is still held down from answering it.)
 * → KEY: everything goes on while the question stands. The settings may be closed, sync may stop, or this device may join another vault: a yes
 *   counts only for the sync it was asked about. Whoever asks takes what it's about, a person or a device say, before, and not from a list after.
 * @returns whether to go ahead
 * @throws when sync isn't set up, or isn't the same any more by the time of a yes: to be said, as nothing was changed
 */
export async function askSync(sync: Pick<SyncController, 'app' | 'engine'>, choice: ConfirmChoice): Promise<boolean> {
	const { engine } = sync
	if (!engine) throw new Error('Sync is not set up on this device.')
	if (!(await confirmChoice(sync.app, choice))) return false
	if (sync.engine !== engine) throw new Error('nothing was changed, as sync was stopped or started again before you answered.')
	return true
}
