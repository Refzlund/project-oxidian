import type { FilterFile, FilterVault } from '@oxidian/filters';
import { EMPTY_FACTS, type FileFacts } from '@oxidian/protocol';
import { storedBaseFacts } from './base-facts';
import type { FileRow } from './rows';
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
 * The facts a subscription matches a file by: a note's own (null when they couldn't be read: it matches nothing),
 * a base's read from its YAML when they're current (base-facts.ts), else none, as for any other file.
 */
export function factsOf(row: FileRow): FileFacts | null {
	if (!row.facts) return row.kind === 'note' ? null : (storedBaseFacts(row) ?? EMPTY_FACTS);
	try {
		const f = JSON.parse(row.facts) as FileFacts | { error: string };
		return 'error' in f ? null : f;
	} catch {
		// RECOVER: unreadable stored facts read as unread (null), which the caller already handles.
		return null;
	}
}

/** `%`, `_` and `\` escaped for a LIKE pattern with `ESCAPE '\'`. */
const likeEscaped = (text: string) => text.replace(/[\\%_]/g, (c) => '\\' + c);
const lastPart = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The vault as one reader sees it (see the section above). */
export class ReaderVault implements FilterVault {
	private readonly byName = new Map<string, Seen[]>();

	/**
	 * @param visible - whether the reader may see a live file (anything but `hidden`)
	 * @param shown - the path the reader sees a file at (its owner's name added after a clash)
	 */
	constructor(
		private readonly sql: Sql,
		private readonly visible: (row: FileRow) => boolean,
		private readonly shown: (row: FileRow) => string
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
			// `path_key` ends with the path in lower case as JavaScript lowers it (rows.ts), which SQLite's lower() doesn't.
			const rows = this.sql.all<FileRow>(
				"SELECT * FROM files WHERE deleted = 0 AND (path_key LIKE ? ESCAPE '\\' OR path_key LIKE ? ESCAPE '\\')",
				'%/' + likeEscaped(storedName),
				'%\u0000' + likeEscaped(storedName)
			);
			for (const row of rows) {
				if (found.some((s) => s.row.file_id === row.file_id) || !this.visible(row)) continue;
				const path = this.shown(row);
				if (lastPart(path).toLowerCase() !== name) continue;
				const facts = factsOf(row);
				const file: FilterFile = { path, facts: facts ?? EMPTY_FACTS, size: row.size, mtime: row.mtime };
				if (facts === null) file.unread = true;
				found.push({ row, file });
			}
		}
		this.byName.set(name, found);
		return found;
	}
}
