import type { Sql } from './sql';

/*
	──────────────────────────────
	   A device's first read of the log
	──────────────────────────────
	A device that joins reads the vault's log from its start, page by page, and has a request or more to make for every
	file in it. Plugins up to 0.17.0 keep their place only at the end of a page. On a phone, where Obsidian is often open for
	less than the minutes a full page takes, they began the same page anew at every start: nothing past it ever came, an
	update of Oxidian included, and as they send nothing before the log is read, nothing of that phone's went anywhere.
	They can't be changed any more, so they get short pages until they have read the log to its end once.

	→ NOTE: only until then. After it, a page as long as ever is worth more: files that swapped names within it are moved
	  together, and in two pages they would be in each other's way.
	→ NOTE: a device that was there before this was kept counts as not through until it next reads to the end. So each of them
	  gets short pages once, however long ago it joined: a few requests more, and files that swapped names while it was away may
	  come to it in two pages.
*/

/** The entries one page of a first read holds, for a device that doesn't say how many it wants. */
export const FIRST_READ_PAGE = 50;

/** The `meta` row of each device that has read the log to its end: this, and its id. */
const THROUGH = 'read-through:';

/** Which devices have read the whole log once. */
export class FirstReads {
	/** Those known to have, so an ordinary read asks nothing of the database. */
	private readonly through = new Set<string>();

	constructor(private readonly sql: Sql) {}

	/** Whether this device is still on its first read of the log. */
	underWay(deviceId: string): boolean {
		if (this.through.has(deviceId)) return false;
		const known = this.sql.all('SELECT 1 FROM meta WHERE key = ?', THROUGH + deviceId).length > 0;
		if (known) this.through.add(deviceId);
		return !known;
	}

	/** This device has just read the log to its end. */
	done(deviceId: string): void {
		if (!this.underWay(deviceId)) return;
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', THROUGH + deviceId, '');
		this.through.add(deviceId);
	}

	/** Devices were just removed from the vault: nothing is kept of them here. They never read the log again, and no other gets their id. */
	forgetRemoved(): void {
		this.sql.run('DELETE FROM meta WHERE key IN (SELECT ? || device_id FROM devices WHERE revoked = 1)', THROUGH);
		this.through.clear();
	}
}
