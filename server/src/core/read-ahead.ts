import type { ChunkRef, Level } from '@oxidian/protocol';
import { chunksOf, getFile, type FileRow } from './rows';
import type { Sql } from './sql';

/*
	──────────────────────────────
	      Many files, read at once
	──────────────────────────────
	What a reader may do with a file is worked out by `Sharing.level`, file by file, and it asks the database a few small questions of
	each. For a list of all files those were most of the work: some 28,000 questions for 6,000 files, while everybody else waits. Here
	each question is asked once for a few hundred files (`Batch`) and answered from memory for each of them.

	→ KEY: nothing is decided here, and nothing decided is kept. `Sharing.level` is asked of every file as ever; only the rows it goes by
	  come from here, each question with its two ways side by side: of one file, and of many. They must say the same.
	→ KEY: a batch is good until the next write, whatever that writes (`written`): from then on each file is asked for by itself again.
	  A look at a file can write (`AgentMade.gives`), so this happens in the middle of a list.
*/

/** Files read at once: enough that a question costs little for each, and few enough that a write in between wastes little. */
export const BATCH = 500;

/** Somebody who is kept from a file (`isShut`: and doesn't only wait for it), of all who don't have it now. */
interface Lacks {
	person: string;
	isShut: boolean;
}

/** SQL: whether somebody (`a`, `e`: what they have in `access` and `embed_access`) doesn't have a file now. */
const LACKS = "(COALESCE(a.level, 'hidden') = 'hidden' OR COALESCE(e.level, 'edit') = 'hidden')";
/** SQL: whether they are kept from it, and don't only wait for it. */
export const SHUT = `((COALESCE(a.level, 'hidden') = 'hidden' AND COALESCE(a.pending, 'hidden') = 'hidden')
	OR (COALESCE(e.level, 'edit') = 'hidden' AND COALESCE(e.pending, 'hidden') = 'hidden'))`;

/** Files that are asked about together, and what was read of them so far. */
export class Batch {
	readonly rows: ReadonlyMap<string, FileRow>;
	/** By question. */
	readonly known = new Map<string, unknown>();
	/** Their ids, as SQL takes a list: Cloudflare takes 100 values with a statement. */
	readonly ids: string;

	/** @param at - how much had been written when they were read */
	constructor(
		rows: readonly FileRow[],
		readonly at: number
	) {
		this.rows = new Map(rows.map((row) => [row.file_id, row]));
		this.ids = JSON.stringify([...this.rows.keys()]);
	}
}

/** What access goes by of single files, read for many at once where many are looked at. */
export class ReadAhead {
	private writes = 0;
	private batch: Batch | null = null;
	/** So many files make a batch of a list. */
	private readonly most = BATCH;

	constructor(private readonly sql: Sql) {}

	/** Something is being written: what was read before may not be so any more. */
	written(): void {
		this.writes++;
	}

	/** Files as just read, to be looked at one by one (`during`). */
	batchOf(rows: readonly FileRow[]): Batch {
		return new Batch(rows, this.writes);
	}

	/** While `look` works, what it asks of the files of a batch is read for all of them. */
	during<T>(batch: Batch, look: () => T): T {
		const before = this.batch;
		this.batch = batch;
		try {
			return look();
		} finally {
			this.batch = before;
		}
	}

	/** Looks at files, as just read, one after the other and in their order. */
	each<T>(rows: readonly FileRow[], look: (row: FileRow) => T): T[] {
		const out: T[] = [];
		for (let i = 0; i < rows.length; i += this.most) {
			const some = rows.slice(i, i + this.most);
			this.during(this.batchOf(some), () => {
				for (const row of some) out.push(look(row));
			});
		}
		return out;
	}

	/** What `read` gives of the batch under way, read once; null when the file isn't of it, or something was written since. */
	private known<T>(fileId: string, question: string, read: (ids: string) => T): T | null {
		const { batch } = this;
		if (!batch || batch.at !== this.writes || !batch.rows.has(fileId)) return null;
		if (!batch.known.has(question)) batch.known.set(question, read(batch.ids));
		return batch.known.get(question) as T;
	}

	// ── The questions ──

	/** Files as they are now, by their ids: for a batch of them. */
	files(fileIds: readonly string[]): FileRow[] {
		return this.sql.all<FileRow>('SELECT f.* FROM json_each(?) j CROSS JOIN files f ON f.file_id = j.value', JSON.stringify([...new Set(fileIds)]));
	}

	/** A file as it is now. */
	file(fileId: string): FileRow | null {
		return this.known(fileId, 'file', () => true) ? this.batch!.rows.get(fileId)! : getFile(this.sql, fileId);
	}

	/** What `access` lets somebody do with a file; null: it has nothing of it for them. */
	access(fileId: string, person: string): Level | null {
		const known = this.known(
			fileId,
			`access ${person}`,
			(ids) => new Map(this.sql.all<{ file_id: string; level: Level }>('SELECT a.file_id, a.level FROM json_each(?) j CROSS JOIN access a ON a.file_id = j.value AND a.person_id = ?', ids, person).map((a) => [a.file_id, a.level]))
		);
		if (known) return known.get(fileId) ?? null;
		return this.sql.all<{ level: Level }>('SELECT level FROM access WHERE file_id = ? AND person_id = ?', fileId, person)[0]?.level ?? null;
	}

	/** Whether a file is held from somebody, or opens to them only in a while. */
	isHeld(fileId: string, person: string): boolean {
		const known = this.known(
			fileId,
			`held ${person}`,
			(ids) =>
				new Set(
					this.sql
						.all<{ file_id: string }>('SELECT a.file_id FROM json_each(?) j CROSS JOIN access a ON a.file_id = j.value AND a.person_id = ? AND (a.held = 1 OR a.loosen_at IS NOT NULL)', ids, person)
						.map((a) => a.file_id)
				)
		);
		return known ? known.has(fileId) : this.sql.all('SELECT 1 FROM access WHERE file_id = ? AND person_id = ? AND (held = 1 OR loosen_at IS NOT NULL)', fileId, person).length > 0;
	}

	/** The limit that `embed_access` has of a file for somebody. */
	limit(fileId: string, person: string): Level | null {
		const known = this.known(
			fileId,
			`limit ${person}`,
			(ids) => new Map(this.sql.all<{ file_id: string; level: Level }>('SELECT e.file_id, e.level FROM json_each(?) j CROSS JOIN embed_access e ON e.file_id = j.value AND e.person_id = ?', ids, person).map((e) => [e.file_id, e.level]))
		);
		if (known) return known.get(fileId) ?? null;
		return this.sql.all<{ level: Level }>('SELECT level FROM embed_access WHERE file_id = ? AND person_id = ?', fileId, person)[0]?.level ?? null;
	}

	/** The people, its owner aside, who are kept from a file and don't only wait for it. */
	shutOut(fileId: string, owner: string): string[] {
		return this.lacking(fileId, owner).flatMap(({ person, isShut }) => (isShut ? [person] : []));
	}

	/** Whether anybody but its owner doesn't have a file now. */
	isLacked(fileId: string, owner: string): boolean {
		return this.lacking(fileId, owner).length > 0;
	}

	/** Whoever doesn't have a file now, its owner aside. */
	private lacking(fileId: string, owner: string): readonly Lacks[] {
		const known = this.known(fileId, 'lacking', (ids) => {
			const lacking = new Map<string, Lacks[]>();
			const found = this.sql.all<{ file_id: string; person_id: string; shut: number }>(
				`SELECT j.value AS file_id, p.person_id, ${SHUT} AS shut FROM json_each(?) j CROSS JOIN people p
				 LEFT JOIN access a ON a.person_id = p.person_id AND a.file_id = j.value
				 LEFT JOIN embed_access e ON e.person_id = p.person_id AND e.file_id = j.value
				 WHERE p.removed = 0 AND ${LACKS}`,
				ids
			);
			for (const { file_id, person_id, shut } of found) {
				const list = lacking.get(file_id);
				if (list) list.push({ person: person_id, isShut: !!shut });
				else lacking.set(file_id, [{ person: person_id, isShut: !!shut }]);
			}
			return lacking;
		});
		// (Whose it is comes from who asks, as it does of one file.)
		if (known) return (known.get(fileId) ?? NOBODY).filter(({ person }) => person !== owner);
		return this.sql
			.all<{ person_id: string; shut: number }>(
				`SELECT p.person_id, ${SHUT} AS shut FROM people p LEFT JOIN access a ON a.person_id = p.person_id AND a.file_id = ?
				 LEFT JOIN embed_access e ON e.person_id = p.person_id AND e.file_id = ?
				 WHERE p.removed = 0 AND p.person_id != ? AND ${LACKS}`,
				fileId,
				fileId,
				owner
			)
			.map(({ person_id, shut }) => ({ person: person_id, isShut: !!shut }));
	}

	/** What a file in a lane was copied from (`CopyOf`, lane-places.ts); null for one that is no lane's copy. */
	copyOf(fileId: string): { base_file_id: string | null; by_agent: string | null } | null {
		const known = this.known(
			fileId,
			'copy',
			(ids) =>
				new Map(
					this.sql
						.all<{ file_id: string; base_file_id: string | null; by_agent: string | null }>('SELECT c.file_id, c.base_file_id, c.by_agent FROM json_each(?) j CROSS JOIN lane_copies c ON c.file_id = j.value', ids)
						.map(({ file_id, ...of }) => [file_id, of])
				)
		);
		if (known) return known.get(fileId) ?? null;
		return this.sql.all<{ base_file_id: string | null; by_agent: string | null }>('SELECT base_file_id, by_agent FROM lane_copies WHERE file_id = ?', fileId)[0] ?? null;
	}

	/** Whether agents weren't told of a new file yet (`agent_waits`). */
	waitsForAgents(fileId: string): boolean {
		return this.isIn('agent_waits', fileId);
	}

	/** Whether only Private notes embedded a picture when the last of them let go of it (`private_pictures`). */
	wasPrivate(fileId: string): boolean {
		return this.isIn('private_pictures', fileId);
	}

	private isIn(table: 'agent_waits' | 'private_pictures', fileId: string): boolean {
		const known = this.known(fileId, table, (ids) => new Set(this.sql.all<{ file_id: string }>(`SELECT t.file_id FROM json_each(?) j CROSS JOIN ${table} t ON t.file_id = j.value`, ids).map((t) => t.file_id)));
		return known ? known.has(fileId) : this.sql.all(`SELECT 1 FROM ${table} WHERE file_id = ?`, fileId).length > 0;
	}

	/** Whether a live file is surely the only one at its path. (False: they have to be looked at.) */
	isAlone({ file_id, path_key }: Pick<FileRow, 'file_id' | 'path_key'>): boolean {
		// → GOTCHA: a path's key begins with a character that a list in SQL ends at (`pathKey`): so the files are asked for by their ids.
		const beside = this.known(
			file_id,
			'beside',
			(ids) =>
				new Set(
					this.sql
						.all<{ file_id: string }>(
							`SELECT DISTINCT f.file_id FROM json_each(?) j CROSS JOIN files f ON f.file_id = j.value
							 CROSS JOIN files g ON g.path_key = f.path_key AND g.deleted = 0 AND g.file_id != f.file_id`,
							ids
						)
						.map((f) => f.file_id)
				)
		);
		return !!beside && this.batch!.rows.get(file_id)!.path_key === path_key && !beside.has(file_id);
	}

	/** When a note was last changed, as the log tells everybody; null for what has no such entry. */
	lastChange(fileId: string): number | null {
		const known = this.known(
			fileId,
			'changed',
			(ids) =>
				new Map(
					this.sql
						.all<{ file_id: string; at: number | null }>("SELECT j.value AS file_id, (SELECT MAX(at) FROM log WHERE file_id = j.value AND action = 'note' AND person IS NULL) AS at FROM json_each(?) j", ids)
						.map(({ file_id, at }) => [file_id, at])
				)
		);
		if (known) return known.get(fileId) ?? null;
		return this.sql.all<{ at: number | null }>("SELECT MAX(at) AS at FROM log WHERE file_id = ? AND action = 'note' AND person IS NULL", fileId)[0]?.at ?? null;
	}

	/** A file's content of a version. */
	chunks(fileId: string, version: number): ChunkRef[] {
		const known = this.known(fileId, 'chunks', (ids) => {
			const chunks = new Map<string, ChunkRef[]>();
			const found = this.sql.all<ChunkRef & { file_id: string; version: number }>(
				`SELECT c.file_id, c.version, c.hash, c.size FROM json_each(?) j CROSS JOIN files f ON f.file_id = j.value
				 CROSS JOIN file_chunks c ON c.file_id = f.file_id AND c.version = COALESCE(f.content_version, f.version) ORDER BY c.file_id, c.ord`,
				ids
			);
			for (const { file_id, version, hash, size } of found) {
				const key = `${file_id} ${version}`;
				const list = chunks.get(key);
				if (list) list.push({ hash, size });
				else chunks.set(key, [{ hash, size }]);
			}
			return chunks;
		});
		// (None: of another version than the file has now, or it is empty.)
		return known?.get(`${fileId} ${version}`) ?? chunksOf(this.sql, fileId, version);
	}
}

const NOBODY: readonly Lacks[] = [];
