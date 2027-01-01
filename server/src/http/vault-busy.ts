import { SyncError } from '@oxidian/protocol';

/**
 * A vault took no call for a moment, whatever it was about: too many wait for it, or it starts anew. A client is told `server-error` and
 * tries again a while later. The server itself asks no second time: each more would make those that wait wait longer.
 */
export class VaultBusy extends SyncError {
	constructor() {
		super('server-error');
	}
}
