import type { Sql } from './sql';

/*
	──────────────────────────────
	   An older server in between
	──────────────────────────────
	A server can be put back to the version before and forward again. The older one goes on with the same database, and knows nothing of what
	this one has added: what changed meanwhile may have to be looked at again. No row of the database says which version wrote it, so a sign
	is left for it. The servers before `older_runs` was kept have how far they've read notes for their reader under `facts_read`, and take the
	notes that failed at an earlier start off that list at their first step, to read them once more. So with something on that list that is no
	note, the row isn't what it was once one of them has run. Those since say in `older_runs` itself which they are (`KNOWS`).

	→ KEY: whoever has something to look at again keeps the number that `olderRuns` gave, and looks when it's another. What is added in a
	  later release raises `KNOWS`, or the servers from here to there aren't seen as older ones.
	→ NOTE: one that never read notes again (before facts-reread.ts) leaves no sign.
*/

/** The older servers' row in `meta`, and this one's: how often one was seen to have run, and what it left there itself. */
const THEIRS = 'facts_read';
const OURS = 'older_runs';
/** Stands on their list, and is no note's id. */
const NO_NOTE = '-';

/** What a server knows to look at again: 1, the files that notes show (facts-reread.ts READS); 2, what rules say of notes that can't be read (rules-again.ts). */
const KNOWS = 2;

interface Seen {
	times: number;
	knows: number;
	/** Their row as this server left it. */
	left: string | null;
}

/** What is kept of it, and their row now. */
function look(sql: Sql): { seen: Seen | null; theirs: string | null } {
	const kept = new Map(sql.all<{ key: string; value: string }>(`SELECT key, value FROM meta WHERE key IN ('${THEIRS}', '${OURS}')`).map(({ key, value }) => [key, value]));
	return { seen: read(kept.get(OURS)) as Seen | null, theirs: kept.get(THEIRS) ?? null };
}

function read(json: string | null | undefined): unknown {
	try {
		return JSON.parse(json ?? 'null');
	} catch (e) {
		// RECOVER: only a server writes these, with JSON.stringify. One that can't be read counts as none.
		if (e instanceof SyntaxError) return null;
		throw e;
	}
}

/** @description How many times another server was seen to have run on this database before this one; at its very first start that counts too. */
export function olderRuns(sql: Sql): number {
	const { seen, theirs } = look(sql);
	if (seen && seen.left === theirs && seen.knows === KNOWS) return seen.times;
	const times = (seen?.times ?? 0) + 1;
	sql.tx(() => leave(sql, { times, knows: KNOWS, left: withSign(theirs) }, theirs));
	return times;
}

/** Every note has been read, and with the older servers' reader too (`reader`): there is nothing left in that for one of them. */
export function nothingLeftForOlder(sql: Sql, reader: number): void {
	const { seen, theirs } = look(sql);
	const left = JSON.stringify({ reader, after: null, retry: [], failed: [NO_NOTE], failedTwice: [] });
	if (theirs !== left) sql.tx(() => leave(sql, { times: seen?.times ?? 1, knows: KNOWS, left }, theirs));
}

function leave(sql: Sql, seen: Seen, theirs: string | null): void {
	if (seen.left !== null && seen.left !== theirs) sql.run(`INSERT OR REPLACE INTO meta (key, value) VALUES ('${THEIRS}', ?)`, seen.left);
	sql.run(`INSERT OR REPLACE INTO meta (key, value) VALUES ('${OURS}', ?)`, JSON.stringify(seen));
}

/** Their row with the sign on it. One that hasn't read every note yet writes there at its first step anyway, and has to go on with that. */
function withSign(theirs: string | null): string | null {
	const place = read(theirs) as { after?: unknown; failed?: unknown } | null;
	if (place?.after !== null || !Array.isArray(place.failed)) return theirs;
	return JSON.stringify({ ...place, failed: [...place.failed.filter((id) => id !== NO_NOTE), NO_NOTE] });
}
