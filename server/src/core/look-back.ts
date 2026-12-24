import type { LeftMark } from '@oxidian/protocol';
import { inside, isMost, sameInside, within } from './left-closed';
import type { FileRow } from './rows';
import type { Sharing } from './sharing';
import type { Sql } from './sql';
import { textHash } from './text-hash';

/*
	──────────────────────────────
	   Private folders with nothing in them
	──────────────────────────────
	A folder marked Private may have nothing in it any more: emptied, deleted, or under another name. Its person is told of it, and of the
	folder that seems to be its new name, by the same rule as left-closed.ts has for marking one (`isMost`): most of what went from it is
	in there, by content and at the same place inside, nothing was there before, and nobody else has anything there. Most of all that ever
	went from it, though, as that may be long ago, and by more than one page: many folders may have the same one from a template. For them
	alone, and only told: whether another folder is to be Private is theirs to say.

	→ KEY: what others have there and this person can't see changes nothing in the answer.
	→ KEY: their files are read through once, however many marks there are, and only when one of the marked folders is empty. Nothing is
	  written: an index for the deleted ones would cost a row at each delete, for a question that a device asks once.
	→ NOTE: a note is found again for as long as a deleted one's text is kept.
*/

/** So many notes' texts are read for one answer. Where that isn't enough to tell, no folder is named. */
const TEXTS_MOST = 4000;
/** So many of the files found again are told for each folder (`LeftMark.files`). */
const FILES_TOLD = 100;

type Row = Pick<FileRow, 'file_id' | 'path' | 'path_key' | 'kind' | 'hash' | 'size' | 'deleted'>;

/** A file that went from a marked folder. */
interface Went extends Row {
	/** Its place in that folder, as in its key: `/2024/3.md`. */
	place: string;
	at: number;
}

/** A file that went, and one that is at the same place in another folder. */
interface Pair {
	was: Went;
	is: Row;
}

/** A file that is found again, with the folder it's in now in the old one's stead. */
interface Found {
	fileId: string;
	folder: string;
	hash: string;
	size: number;
	/** When the old one went. */
	at: number;
}

interface Content {
	hash: string;
	size: number;
}

export class LookBack {
	/** What each file holds or held, read once; null: it isn't known. */
	private readonly contents = new Map<string, Content | null>();
	private texts = 0;

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing,
		/** The text a note was deleted with; null: it isn't kept any more. */
		private readonly lastText: (fileId: string) => string | null
	) {}

	/**
	 * The person's marked folders that have nothing in them, though they had: the outermost of those in each other. Not one whose files are
	 * closed where they are now, or that was marked under its new name already, whether its person left that mark or took it off.
	 */
	of(person: string): LeftMark[] {
		const marked = this.sql.all<{ was: string; folder: string; off_at: number | null }>('SELECT was, folder, off_at FROM marked_closed WHERE person = ?', person);
		const isMarked = (folder: string) => marked.some(({ was }) => isIn(folder, was));
		const isTakenOff = (folder: string) => marked.some((mark) => mark.off_at !== null && isIn(folder, mark.folder));

		const empty = this.sharing.pathSettings(person).flatMap(({ kind, target }) => (kind === 'folder' && !this.hasFiles(person, target) ? [target] : []));
		const folders = empty.filter((folder) => !empty.some((other) => inside(folder, other)) && !isMarked(folder));
		if (!folders.length) return [];

		const { went, live } = this.read(person, folders);
		return folders.flatMap((folder): LeftMark[] => {
			const files = went.get(folder);
			if (!files) return [];
			const again = this.newName(person, folder, files, live);
			if (!again) return [{ folder, now: null, files: [] }];
			const [{ folder: now }] = again;
			return this.sharing.isClosedFolder(person, now) || isTakenOff(now) ? [] : [{ folder, now, files: again.slice(0, FILES_TOLD).map((file) => file.fileId) }];
		});
	}

	/** Whether there is a file in a folder that the person sees. @param by - `others`: only if it's somebody else's */
	private hasFiles(person: string, folder: string, by: 'anybody' | 'others' = 'anybody'): boolean {
		return (
			this.sql.all(
				`SELECT 1 FROM files f WHERE f.path_key >= ? AND f.path_key < ? AND f.deleted = 0 AND f.scope = 'vault'
				   AND ((f.owner = ? AND ? = 'anybody') OR (f.owner != ? AND EXISTS (SELECT 1 FROM access a WHERE a.file_id = f.file_id AND a.person_id = ? AND a.level != 'hidden'))) LIMIT 1`,
				...within(folder),
				person,
				by,
				person,
				person
			).length > 0
		);
	}

	/** What went from each of these folders, the last file of each place there; and of the person's live files those at such a place in any folder, by it. */
	private read(person: string, folders: readonly string[]): { went: Map<string, Went[]>; live: Map<string, Row[]> } {
		const files = this.sql.all<Row>("SELECT file_id, path, path_key, kind, hash, size, deleted FROM files WHERE owner = ? AND scope = 'vault'", person);
		const byKey = new Map(folders.map((folder) => [within(folder)[0], folder]));
		const gone = files.flatMap((file) => {
			if (!file.deleted) return [];
			const place = placesOf(file.path_key).find((at) => byKey.has(`${file.path_key.slice(0, -at.length)}/`));
			return place ? [{ ...file, place, folder: byKey.get(`${file.path_key.slice(0, -place.length)}/`)! }] : [];
		});

		const deleted = new Map(
			this.sql
				.all<{ file_id: string; at: number }>(
					"SELECT l.file_id, MAX(l.at) AS at FROM json_each(?) j JOIN log l ON l.file_id = j.value AND l.action = 'delete' GROUP BY l.file_id",
					JSON.stringify(gone.map((file) => file.file_id))
				)
				.map((line) => [line.file_id, line.at])
		);
		const last = new Map<string, Went & { folder: string }>();
		for (const file of gone) {
			const at = deleted.get(file.file_id) ?? 0;
			if (at >= (last.get(file.path_key)?.at ?? 0)) last.set(file.path_key, { ...file, at });
		}
		const went = new Map<string, Went[]>();
		for (const file of last.values()) put(went, file.folder, file);

		const places = new Set(gone.map((file) => file.place));
		const live = new Map<string, Row[]>();
		for (const file of files) if (!file.deleted) for (const place of placesOf(file.path_key)) if (places.has(place)) put(live, place, file);
		return { went, live };
	}

	/** What went from this folder and is in the one that is its new name by that; null when there is none, or when two are that alike. */
	private newName(person: string, folder: string, files: readonly Went[], live: ReadonlyMap<string, readonly Row[]>): Found[] | null {
		const [from] = within(folder);
		const byFolder = new Map<string, Pair[]>();
		for (const was of files)
			for (const is of live.get(was.place) ?? []) {
				const key = is.path_key.slice(0, -was.place.length);
				if (!from.startsWith(`${key}/`)) put(byFolder, key, { was, is });
			}
		// (By the names alone first, which takes no text, and the likeliest of them before the others.)
		const alike = ([{ was, is }]: readonly Pair[]) => sameInside(was.path, is.path);
		const likely = [...byFolder.values()].filter((pairs) => pairs.length * 2 > files.length).sort((a, b) => alike(b) - alike(a));
		if (!likely.length) return null;

		// (An empty file says nothing, here or there.)
		const went = files.filter((file) => this.contentOf(file)?.size !== 0);
		let most: Found[] = [];
		let isOnlyOne = true;
		for (const pairs of likely) {
			const found = this.found(pairs, most.length);
			if (found.length < most.length) continue;
			isOnlyOne = found.length > most.length;
			if (isOnlyOne) most = found;
		}
		if (!isOnlyOne || !isMost(most, went) || this.texts > TEXTS_MOST) return null;
		const isOnePage = most.every((file) => file.hash === most[0].hash);
		const [{ folder: now }] = most;
		return isOnePage || this.hasFiles(person, now, 'others') || this.sharing.leftClosed.wasThere(now, most, { of: person }) ? null : most;
	}

	/** Those that hold what they held, unless they can't be as many as `least` any more: then some of them, and no more texts are read for it. */
	private found(pairs: readonly Pair[], least: number): Found[] {
		const found: Found[] = [];
		for (const [i, { was, is }] of pairs.entries()) {
			if (found.length + pairs.length - i < least) break;
			const same = this.same(was, is);
			if (same) found.push(same);
		}
		return found;
	}

	/** Null: it's another file, or what one of them holds isn't known. */
	private same(was: Went, is: Row): Found | null {
		const [held, holds] = [this.contentOf(was), this.contentOf(is)];
		if (!held?.size || held.hash !== holds?.hash) return null;
		return { ...held, fileId: is.file_id, folder: is.path.split('/').slice(0, 1 - was.place.split('/').length).join('/'), at: was.at };
	}

	private contentOf(row: Row): Content | null {
		const known = this.contents.get(row.file_id);
		if (known !== undefined) return known;
		const content = this.readContent(row);
		this.contents.set(row.file_id, content);
		return content;
	}

	private readContent(row: Row): Content | null {
		if (row.kind !== 'note') return { hash: row.hash, size: row.size };
		if (++this.texts > TEXTS_MOST) return null;
		if (!row.deleted) return this.sharing.leftClosed.contentOf(row);
		const text = this.lastText(row.file_id);
		return text === null ? null : { hash: textHash(text), size: text.length };
	}
}

/** The places a file may have in a folder it's in, by its key, from the innermost folder's outwards: `/3.md`, `/2024/3.md`. */
function placesOf(key: string): string[] {
	const places: string[] = [];
	for (let at = key.lastIndexOf('/'); at > 0; at = key.lastIndexOf('/', at - 1)) places.push(key.slice(at));
	return places;
}

function put<K, V>(groups: Map<K, V[]>, key: K, value: V): void {
	const group = groups.get(key);
	if (group) group.push(value);
	else groups.set(key, [value]);
}

const isIn = (path: string, folder: string): boolean => inside(`${path}/`, folder);
