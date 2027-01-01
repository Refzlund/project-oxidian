import { agentSees, type AgentReach } from '@oxidian/access';
import { foldPath } from '@oxidian/paths';
import { laneFolders, type Level } from '@oxidian/protocol';
import { foldersOver, inFolder, relativeTo } from './folder-state';
import type { KeyRange } from './key-ranges';
import type { ReadAhead } from './read-ahead';
import { pathKey } from './rows';
import type { Sql } from './sql';

/*
	──────────────────────────────
	     What a lane's files stand for
	──────────────────────────────
	A file in a lane's folder stands for a place in the lane's base: `Site/Lanes/redesign x7Qa/pay/a.md` for `Site/pay/a.md`. An
	access sees it only where it sees that place too, whatever the lane's own folder says, unless it made the file itself; and a
	copy of a base file, unless it took that itself, only while it sees the file it was taken from. Asked at every look
	(`Sharing.level`), so it holds for every access alike: one made or changed later too, and for a file that was only ever in
	the lane.

	→ KEY: both outlast the lane, as files stay in its folder when it's closed or its access ends. `lane_places` keeps the pairs
	  of folders that `lanes` no longer says, or never did (a base renamed since), and `lane_copies` what each copy was taken
	  from, by its id, wherever it goes.
	→ KEY: a pair only ever takes something from an access's sight, so adding one is always safe, and none is dropped.
*/

/** What a file in a lane was copied from. */
export interface CopyOf {
	/** The base file; null for a file its owner shared as it is (`shared`), a copy or not: it's judged by its own path alone. */
	base_file_id: string | null;
	/** The access that took it; null when a person did. */
	by_agent: string | null;
}

/** A folder, and the folder its files stand for. */
interface Pair {
	folder: string;
	base: string;
}

/** One as `lanes` says it, or (with nobody named) `lane_places`. */
interface Known extends Pair {
	/** Whose lane it is. */
	person_id: string | null;
}

/** A path standing for more places than this is kept from every access: which they all are isn't worked out. */
export const PLACES_MAX = 200;

const at = (folder: string, rest: string): string => [folder, rest].filter(Boolean).join('/');

/** What the files in lanes' folders stand for. */
export class LanePlaces {
	/** By the folder's name as folders are compared; read once and dropped when one changes: every look at a file asks. */
	private known: ReadonlyMap<string, Known[]> | null = null;

	/** @param onChange - what goes by these places is another now */
	constructor(
		private readonly sql: Sql,
		private readonly ahead: ReadAhead,
		private readonly onChange = () => {}
	) {}

	/** A lane was opened, moved or forgotten, or that was undone. */
	changed(): void {
		this.known = null;
		this.onChange();
	}

	private pairs(): ReadonlyMap<string, Known[]> {
		if (this.known) return this.known;
		const known = new Map<string, Known[]>();
		const rows = this.sql.all<Known>('SELECT folder, base, person_id FROM lanes UNION ALL SELECT folder, base, NULL FROM lane_places');
		for (const row of rows) known.set(foldPath(row.folder), [...(known.get(foldPath(row.folder)) ?? []), row]);
		return (this.known = known);
	}

	/** The pairs whose folder a path is in. A base that was moved into its lane's folder is itself there, and stands for nothing. */
	private over(path: string): Known[] {
		const pairs = this.pairs();
		if (!pairs.size) return [];
		return foldersOver(foldPath(path))
			.flatMap((folder) => pairs.get(folder) ?? [])
			.filter(({ folder, base }) => !(inFolder(base, folder) && inFolder(path, base)));
	}

	/**
	 * The places a path stands for; none outside every lane. A base can itself have been in one, so each place is asked in turn, by
	 * whichever way it's come to. Folders renamed back and forth could lead on without an end: it stops past `PLACES_MAX`.
	 */
	places(path: string): string[] {
		const found = new Set<string>();
		const ask = [path];
		for (const from of ask) {
			for (const pair of this.over(from)) {
				const place = at(pair.base, relativeTo(from, pair.folder));
				if (place === path || found.has(place)) continue;
				found.add(place);
				ask.push(place);
			}
			if (found.size > PLACES_MAX) break;
		}
		return [...found];
	}

	/**
	 * Whether a path counts as in a lane where a note there would be taken for one beside the note it stands for. Its folder is
	 * named as a lane's and was one: a folder of a person's own that has just such a name isn't, nor is a lane's that they gave
	 * another name to keep what is in it (though it stands for the same places still). In a hidden folder, where the lane an access
	 * asked for there has no such name (`LaneOpenRequest.in`), all that stands for something else counts: Obsidian shows none of it.
	 */
	isIn(path: string): boolean {
		if (path.startsWith('.') || path.includes('/.')) return this.places(path).length > 0;
		return laneFolders(path).some((folder) => this.pairs().has(foldPath(folder)));
	}

	/** Every folder that `isIn` goes by. */
	folders(): string[] {
		return [...this.pairs().values()].map(([{ folder }]) => folder).filter((folder) => laneFolders(`${folder}/`).at(-1) === folder);
	}

	/** What an access's folders, hidden ones too, let it see at a path (`agentSees`): in a lane, nothing whose place in the base it may not see. */
	sees(path: string, agent: AgentReach): Level {
		const level = agentSees(path, agent);
		if (level === 'hidden') return level;
		const places = this.places(path);
		return places.length > PLACES_MAX || places.some((place) => agentSees(place, agent) === 'hidden') ? 'hidden' : level;
	}

	/** Notes that a file is a lane's copy of another. */
	copied(fileId: string, of: CopyOf): void {
		this.sql.run('INSERT OR REPLACE INTO lane_copies (file_id, base_file_id, by_agent) VALUES (?, ?, ?)', fileId, of.base_file_id, of.by_agent);
	}

	/** What a file was copied from, wherever either of them is now; null for one that is no lane's copy. */
	copyOf(fileId: string): CopyOf | null {
		return this.ahead.copyOf(fileId);
	}

	/** A copy's owner took it out of its lane: from now on it's a file of its own. */
	letGo(fileId: string): void {
		this.sql.run('DELETE FROM lane_copies WHERE file_id = ?', fileId);
	}

	/** A file's owner shares it as it is now, with whoever sees the folder it is in (`Sharing.release`). */
	shared({ file_id, path }: { file_id: string; path: string }): void {
		if (this.places(path).length) this.copied(file_id, { base_file_id: null, by_agent: null });
		else this.letGo(file_id);
	}

	/**
	 * Whether lanes' files may lie at a path: in a folder of lanes, in a hidden one, or where one is known to have been. A copy its
	 * owner puts anywhere else is a file of its own; one that comes to such a place may be there for its lane's folder being renamed.
	 */
	mayLieAt(path: string): boolean {
		return /(^|\/)lanes\/|\/\./i.test(path) || this.places(path).length > 0;
	}

	/** Whether files in lanes may stand for places in a folder. */
	mayStandFor(folder: string): boolean {
		return [...this.pairs().values()].some((pairs) => pairs.some(({ base }) => inFolder(base, folder) || inFolder(folder, base)));
	}

	/**
	 * @description The parts of the files table that hold every file that stands for another place, apart from each other. An accented
	 *   letter may be stored in two ways, which are one here (`foldPath`) and not in the table: a range goes by the name up to there.
	 *   → KEY: only for reading less. What is in a range may stand for nothing: `places` says.
	 */
	standing(): KeyRange[] {
		const starts = [...this.pairs().keys()].map((key) => /^[a-z0-9 _./()-]*/.exec(`${key}/`)![0]).sort();
		const apart = starts.filter((start, i) => !starts.some((other, j) => j < i && start.startsWith(other)));
		return apart.map((name) => {
			const start = pathKey(name, 'vault', '');
			return { start, end: start.slice(0, -1) + String.fromCharCode(start.charCodeAt(start.length - 1) + 1) };
		});
	}

	/**
	 * @description A folder was renamed: a lane's files stand for the new place as well as the old, as a folder hidden from an access
	 *   is hidden at both (`Agents.moveFolder`).
	 * @param person - who renamed it. In lanes that aren't theirs it counts only as far as `real` says it's one, so that nobody
	 *   takes files from another person's accesses by naming folders
	 * @returns whether anything stands for more than before: accesses may see less now
	 */
	moved(person: string, from: string, to: string, real: () => boolean): boolean {
		if (foldPath(from) === foldPath(to)) return false;
		const there = (path: string) => (inFolder(path, from) ? at(to, relativeTo(path, from)) : path);
		const next: Pair[] = [];
		for (const { folder, base, person_id } of [...this.pairs().values()].flat()) {
			const whole = inFolder(base, from) || inFolder(folder, from);
			const inLane = !whole && inFolder(from, folder);
			const part = !whole && !inLane && inFolder(from, base);
			// (Out of the lane, a folder's files go by their own place.)
			if (!(whole || part || (inLane && inFolder(to, folder))) || (person_id !== person && !real())) continue;
			// What the rename leaves behind stands for what it did, and for the new place.
			if (whole) next.push({ folder, base }, { folder, base: there(base) }, { folder: there(folder), base: there(base) });
			else if (part) next.push({ folder: at(folder, relativeTo(from, base)), base: to });
			else next.push({ folder: to, base: at(base, relativeTo(from, folder)) });
		}
		for (const { folder, base } of next) this.sql.run('INSERT OR IGNORE INTO lane_places (folder, base) VALUES (?, ?)', folder, base);
		if (next.length) this.changed();
		return next.length > 0;
	}

	/** Closed lanes are about to be forgotten: what their files stand for isn't. */
	keep(closedBefore: number): void {
		this.sql.run("INSERT OR IGNORE INTO lane_places (folder, base) SELECT folder, base FROM lanes WHERE state != 'open' AND closed <= ?", closedBefore);
	}
}
