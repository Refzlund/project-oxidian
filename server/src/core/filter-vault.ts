import type { FilterFile, FilterVault } from '@oxidian/filters';
import { EMPTY_FACTS, type FileFacts } from '@oxidian/protocol';
import { FACTS_READER, viewFacts } from '@oxidian/metadata';
import { storedBaseFacts } from './base-facts';
import { getFile, type FileRow } from './rows';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   The vault as a reader sees it
	──────────────────────────────
	What a lenient filter reads to follow links (`link()`, `file()`, a `[[link]]` property, `this`): files by name
	and by path, for ONE person on one device.

	→ KEY (security): only files the reader may see are ever listed or loaded (`visible`, the same check as every
	  read), and by the path the reader sees them at. A hidden file is never a candidate, so a link resolves as if
	  it didn't exist, and no answer can tell a hidden file from a missing one.
	→ NOTE: answers are kept for the life of one instance, so make a new one per batch of evaluations during
	  which no file changes (one registration, one changed file).
*/

/** A file a reader may see, as the vault keeps it for them: its row and its filter file. */
interface Seen {
	row: FileRow;
	file: FilterFile;
}

/**
 * @description Whether a file's kept facts were read by the facts reader this server runs: stamped with its
 *   FACTS_READER as `reader`, which @oxidian/metadata puts on every facts it stores (from FACTS_READER 3). Facts
 *   from any other reader (an older one, unstamped before 3; a newer one, after a rollback) are stale until the
 *   background pass reads the note again (facts-reread.ts), which a whole-file note waits for its next upload for.
 *   → NOTE: the router's `{"error":"missing"}` for a whole-file note with a missing chunk is unstamped on purpose:
 *     it reads as unread either way, as nothing was read.
 * @param stored - a file's kept facts, parsed from JSON
 * @example factsCurrent({ reader: FACTS_READER, properties: {}, … }) // true
 */
export function factsCurrent(stored: unknown): boolean {
	return typeof stored === 'object' && stored !== null && (stored as { reader?: unknown }).reader === FACTS_READER;
}

/** A row's kept facts parsed from JSON; undefined when none are kept, or they aren't JSON. */
function keptFacts(row: FileRow): unknown {
	if (!row.facts) return undefined;
	try {
		return JSON.parse(row.facts);
	} catch {
		// RECOVER: facts that aren't JSON were never read, as far as a view can tell: the caller's "none" (null).
		return undefined;
	}
}

/** factsOf, from the row's kept facts already parsed (`keptFacts`). */
function viewOf(row: FileRow, kept: unknown): FileFacts | null {
	if (!row.facts) return row.kind === 'note' ? null : (storedBaseFacts(row) ?? EMPTY_FACTS);
	return viewFacts(kept);
}

/**
 * The facts a subscription matches a file by: a note's own (null when they couldn't be read: a strict filter
 * matches nothing; with a frontmatter that isn't valid YAML, the rest of them with no properties, as Obsidian
 * shows it), a base's read from its YAML when they're current (base-facts.ts), else none, as for any other file.
 */
export function factsOf(row: FileRow): FileFacts | null {
	return viewOf(row, keptFacts(row));
}

/** A file's facts as a lenient filter reads them, and whether it reads the file as unread (FilterFile.unread). */
export interface LenientFacts {
	/** factsOf's, or none (EMPTY_FACTS) when there are none. */
	facts: FileFacts;
	/**
	 * No facts could be read (factsOf's null: `{ error }` kept, as for a frontmatter too large to read; none kept
	 * yet), or another reader read them (`factsCurrent`): a filter is unsure of all but the file's path.
	 */
	unread: boolean;
}

/**
 * @description The facts a lenient filter reads a file by (see LenientFacts): unlike a strict one, it still
 *   answers by a note's path when its facts can't be trusted, and is unsure of the rest.
 */
export function lenientFactsOf(row: FileRow): LenientFacts {
	const kept = keptFacts(row);
	const facts = viewOf(row, kept);
	if (!facts) return { facts: EMPTY_FACTS, unread: true };
	// Only facts kept in `facts` are the reader's: a base's own (base-facts.ts) and a blob's none never go stale.
	return { facts, unread: !!row.facts && !factsCurrent(kept) };
}

/**
 * A file as a lenient filter reads it. No modified time: a note's is when the server first had it, a blob's that
 * of the device that sent it, never Obsidian's on the reader's device. No size for a note: the server keeps
 * none. The filter is unsure of both. A note's text is read only when the filter asks about its links or a
 * property written as `[[…]]`; what it says is kept with this object, the text isn't (@oxidian/filters).
 * @param read - its facts, and whether they're read as unread (`lenientFactsOf`)
 * @param text - the note's text (read on demand)
 */
export function lenientFile(row: FileRow, path: string, read: LenientFacts, text: () => string): FilterFile {
	const file: FilterFile = { path, facts: read.facts };
	if (read.unread) file.unread = true;
	if (row.kind === 'note') file.text = text;
	else file.size = row.size;
	return file;
}

/** A path's or link's last part: the file's name. */
export const lastPart = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Every live file's id by its stored name in lower case (the end of its `path_key`), read in one pass the first
 * time a name is asked for, then kept: one batch's links cost one read of the files, not one per name.
 * → NOTE: lists files of every person; ReaderVault keeps only those its reader may see.
 */
export class VaultNames {
	private byName: Map<string, string[]> | null = null;

	constructor(private readonly sql: Sql) {}

	/** The ids of the live files stored under `name` (lower case), any person's. */
	ids(name: string): readonly string[] {
		if (!this.byName) {
			const byName = new Map<string, string[]>();
			for (const row of this.sql.all<{ file_id: string; path_key: string }>('SELECT file_id, path_key FROM files WHERE deleted = 0')) {
				// `path_key` is the path in lower case after a NUL (and its owner, for a personal file): rows.ts.
				const key = row.path_key;
				const stored = key.slice(Math.max(key.lastIndexOf('/'), key.lastIndexOf('\u0000')) + 1);
				const ids = byName.get(stored);
				if (ids) ids.push(row.file_id);
				else byName.set(stored, [row.file_id]);
			}
			this.byName = byName;
		}
		return this.byName.get(name) ?? [];
	}
}

/** The names a file shown as `name` (lower case) may be stored under: that, and without the owner's name a clash adds. */
export function storedNames(name: string): string[] {
	const clash = /^(.*) \([^()]*\)(\.[^./]*)?$/.exec(name);
	return clash ? [name, clash[1] + (clash[2] ?? '')] : [name];
}

/** The vault as one reader sees it (see the section above). */
export class ReaderVault implements FilterVault {
	private readonly byName = new Map<string, Seen[]>();

	/**
	 * @param names - every file by its stored name, for this batch (shared by every reader)
	 * @param visible - whether the reader may see a live file (anything but `hidden`)
	 * @param shown - the path the reader sees a file at (its owner's name added after a clash)
	 * @param text - a note's text, by file id (read only when a filter asks about the note's links)
	 * @param asked - told each stored name (lower case) an answer goes by, whether or not a file has it
	 */
	constructor(
		private readonly sql: Sql,
		private readonly names: VaultNames,
		private readonly visible: (row: FileRow) => boolean,
		private readonly shown: (row: FileRow) => string,
		private readonly text: (fileId: string) => string,
		private readonly asked: (name: string) => void = () => {}
	) {}

	named(name: string): readonly string[] {
		return this.seen(name).map((s) => s.file.path);
	}

	file(path: string): FilterFile | null {
		return this.entry(path)?.file ?? null;
	}

	/** A file the reader may see at exactly `path` as they see it, with its row; null when there's none. */
	entry(path: string): Seen | null {
		return this.seen(lastPart(path).toLowerCase()).find((s) => s.file.path === path) ?? null;
	}

	/**
	 * Every live file the reader may see whose name, as they see it, is `name` (lower case). Looked up by the
	 * stored name, and by the stored name of a clash-renamed one (`Plan (Basia).md` is stored as `Plan.md`).
	 */
	private seen(name: string): Seen[] {
		const stored = storedNames(name);
		// Also of one known already: each subscription is told on its own.
		stored.forEach(this.asked);
		const known = this.byName.get(name);
		if (known) return known;
		const found: Seen[] = [];
		for (const storedName of stored) {
			for (const id of this.names.ids(storedName)) {
				const row = getFile(this.sql, id);
				if (!row || row.deleted || found.some((s) => s.row.file_id === id) || !this.visible(row)) continue;
				const path = this.shown(row);
				if (lastPart(path).toLowerCase() !== name) continue;
				found.push({ row, file: lenientFile(row, path, lenientFactsOf(row), () => this.text(id)) });
			}
		}
		this.byName.set(name, found);
		return found;
	}
}
