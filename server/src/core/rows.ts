import type { ChunkRef, FileKind, FileMeta, Level, Scope } from '@oxidian/protocol';
import type { Sql } from './sql';

export interface FileRow {
	file_id: string;
	path: string;
	scope: Scope;
	owner: string;
	kind: FileKind;
	version: number;
	hash: string;
	size: number;
	mtime: number;
	deleted: number;
	private: number;
	facts: string | null;
	path_key: string;
	embedded_ever: number;
	created: number;
	/** The version whose chunks are the file's content (null: `version`, for rows from before it was recorded). */
	content_version: number | null;
	/** JSON list of the removed people this file was handed over from, oldest first; their rules still cover it. */
	handed_from: string | null;
	/** Versions from before this aren't shown to the owner (handed over from a removed person). */
	history_from?: number | null;
	/** A new file held until this device's live edits up to `wait_mark` have arrived. */
	wait_device: string | null;
	/** `OVER` once its device has started anew and no note was found that shows it: no mark ends its wait any more. */
	wait_mark: number | null;
	/** The start of sync that it was made in (`CommitRequest.run`), for as long as it waits; null: its device didn't say. Told to nobody. */
	wait_run: string | null;
	/** A base's facts (base-facts.ts), JSON, read from the content whose hash is `base_hash`; null when never read. */
	base_facts?: string | null;
	base_hash?: string | null;
	/** How long this new file is held from others after its owner's last edit (null: `LIMITS.holdMs`). */
	hold_ms?: number | null;
}

/** `wait_mark` of a new file that waits for its owner, or for a note of theirs that shows it (`Sharing.marked`): no device ever counts that far. */
export const OVER = Number.MAX_SAFE_INTEGER;

/** What there is to know of a note to say what somebody has of it. */
export type NoteRef = Pick<FileRow, 'file_id' | 'owner' | 'path' | 'scope'>;

/** Everyone a file was handed over from, oldest first (a removed admin may have taken over someone else's files). */
// Server 0.1.2 stored a single person id, not a list.
export const handedFrom = (row: Pick<FileRow, 'handed_from'>): string[] =>
	!row.handed_from ? [] : row.handed_from.startsWith('[') ? JSON.parse(row.handed_from) : [row.handed_from];

/** Personal files share paths across people (everyone has `.obsidian/appearance.json`), so they're keyed per person. */
// Lower case: on Windows and macOS `Plan.md` and `plan.md` are one file, so the server treats them as one path.
export const pathKey = (path: string, scope: Scope, owner: string): string =>
	(scope === 'person' ? `${owner}\u0000${path}` : `\u0000${path}`).toLowerCase();

export function getFile(sql: Sql, fileId: string): FileRow | null {
	return sql.all<FileRow>('SELECT * FROM files WHERE file_id = ?', fileId)[0] ?? null;
}

export function chunksOf(sql: Sql, fileId: string, version: number): ChunkRef[] {
	return sql.all<ChunkRef>('SELECT hash, size FROM file_chunks WHERE file_id = ? AND version = ? ORDER BY ord', fileId, version);
}

/** @param content - a file's content of a version: `chunksOf`, or read for many files at once (`ReadAhead`) */
export function toMeta(content: { chunks(fileId: string, version: number): ChunkRef[] }, row: FileRow, level: Level): FileMeta {
	const meta: FileMeta = {
		fileId: row.file_id,
		path: row.path,
		kind: row.kind,
		scope: row.scope,
		owner: row.owner,
		version: row.version,
		hash: row.hash,
		size: row.size,
		mtime: row.mtime,
		deleted: !!row.deleted,
		level
	};
	if (row.kind === 'blob' && !row.deleted) meta.chunks = content.chunks(row.file_id, row.content_version ?? row.version);
	return meta;
}
