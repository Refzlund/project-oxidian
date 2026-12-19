import type { FilterFile, FilterVault } from '@oxidian/filters';
import { EMPTY_FACTS, type FileFacts } from '@oxidian/protocol';
import { viewFacts } from '@oxidian/metadata';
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
 * The facts a subscription matches a file by: a note's own (null when they couldn't be read: it matches nothing;
 * with a frontmatter that isn't valid YAML, the rest of them with no properties, as Obsidian shows it), a base's read
 * from its YAML when they're current (base-facts.ts), else none, as for any other file.
 */
export function factsOf(row: FileRow): FileFacts | null {
	if (!row.facts) return row.kind === 'note' ? null : (storedBaseFacts(row) ?? EMPTY_FACTS);
	try {
		return viewFacts(JSON.parse(row.facts));
	} catch {
		// RECOVER: unreadable stored facts read as unread (null), which the caller already handles.
		return null;
	}
}

/**
 * A file as a lenient filter reads it. No modified time: a note's is when the server first had it, a blob's that
 * of the device that sent it, never Obsidian's on the reader's device. No size for a note: the server keeps
 * none. The filter is unsure of both. A note's text is read only when the filter asks about its links or a
 * property written as `[[…]]`; what it says is kept with this object, the text isn't (@oxidian/filters).
 * @param text - the note's text (read on demand)
 */
export function lenientFile(row: FileRow, path: string, facts: FileFacts, text: () => string): FilterFile {
	const file: FilterFile = { path, facts };
	if (row.kind === 'note') file.text = text;
	else file.size = row.size;
	return file;
}

const lastPart = (path: string) => path.slice(path.lastIndexOf('/') + 1);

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

/** The vault as one reader sees it (see the section above). */
export class ReaderVault implements FilterVault {
	private readonly byName = new Map<string, Seen[]>();

	/**
	 * @param names - every file by its stored name, for this batch (shared by every reader)
	 * @param visible - whether the reader may see a live file (anything but `hidden`)
	 * @param shown - the path the reader sees a file at (its owner's name added after a clash)
	 * @param text - a note's text, by file id (read only when a filter asks about the note's links)
	 */
	constructor(
		private readonly sql: Sql,
		private readonly names: VaultNames,
		private readonly visible: (row: FileRow) => boolean,
		private readonly shown: (row: FileRow) => string,
		private readonly text: (fileId: string) => string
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
		const known = this.byName.get(name);
		if (known) return known;
		const stored = new Set([name]);
		const clash = /^(.*) \([^()]*\)(\.[^./]*)?$/.exec(name);
		if (clash) stored.add(clash[1] + (clash[2] ?? ''));
		const found: Seen[] = [];
		for (const storedName of stored) {
			for (const id of this.names.ids(storedName)) {
				const row = getFile(this.sql, id);
				if (!row || row.deleted || found.some((s) => s.row.file_id === id) || !this.visible(row)) continue;
				const path = this.shown(row);
				if (lastPart(path).toLowerCase() !== name) continue;
				const facts = factsOf(row);
				const file = lenientFile(row, path, facts ?? EMPTY_FACTS, () => this.text(id));
				if (facts === null) file.unread = true;
				found.push({ row, file });
			}
		}
		this.byName.set(name, found);
		return found;
	}
}
