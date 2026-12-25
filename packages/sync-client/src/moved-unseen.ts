import { extensionOf, isBackupOf } from '@oxidian/paths';
import { foldersOf, staysBehind } from './emptied';
import { nameOf } from './missed-moves';
import type { Entry } from './ports';

/*
	──────────────────────────────
	  Moves that nothing told of
	──────────────────────────────
	Folders and files get other names while no Oxidian looks: in Explorer, by another program, in Obsidian just before it ends. What was
	known of the files and what is on the disk now tell which went where. Told as moves, files keep their ids, their history and who may see
	them, and a folder keeps its mark.

	→ KEY: a file is known again by its name, its size and its time to the millisecond, which a move keeps, and only where one pair fits.
	  With another name, or another time (some programs copy and delete, and keep none), it's only the same if its content is: the
	  proposals of `maybeSame` have to be read first.
	→ KEY: also with its name, its size and its time where another file could be meant: something is still where it was, or another one has
	  its size and time too. Taken for it, that one's text would be there for nobody but this device (`foundAgain`).
	→ KEY: a folder is known again by its files: none is left in it, nothing known is in the other one, and more than half of those found
	  again are there, each at the same place inside it. What else it had goes along then: a file that was edited is that file, edited.
	→ KEY: but an older copy of a folder isn't that folder (`olderCopies`). Most of its files are as they were last synced, and the others older: taken
	  for the folder, their older text went to everybody as an edit, and nobody was asked about those that were gone.
	→ KEY: no guesses. What isn't sure is left out here, and goes on as a file that is missing and a new one, or as an edit.
*/

/** A folder that has another name now, with all that is in it, or a file on its own (`file`). */
export interface UnseenMove {
	from: string;
	to: string;
	file?: true;
	/** Of a folder: files from elsewhere that are in it now, each by where it was. Told after it, to where they are. */
	joined?: { from: string; to: string }[];
}

export interface UnseenMoves {
	/** Files that went by themselves to places where nothing was: in any order, before the others. */
	free: UnseenMove[];
	/** To be made one after the other, as they are. Two names that were swapped go by way of a third. */
	inTurn: UnseenMove[];
}

/** A file as it was last synced, by where it was. */
type Known = Pick<Entry, 'path' | 'size' | 'mtime'>;

/** So many files that went are read though nothing else could be meant, and so much of them, in bytes. Where these are what they were, so are the rest. */
const READ_MOST = 100;
const READ_BYTES = 16 * 1024 * 1024;
/** So many files of one size and time, on either side, are told apart by what they hold. */
const TWINS_MOST = 8;

const isIn = (path: string, folder: string): boolean => path.startsWith(`${folder}/`);
const sizeAndTime = ({ size, mtime }: Known): string => `${size} ${mtime}`;

/** The time of a file may be cut to two seconds by the disk or the archive that a copy came from. */
const TIME_CUT_MS = 2_000;
/** Of more new files that share a name, such as `index.md`, only those are looked at whose folder has the same name too. */
const SAME_NAME_MOST = 50;

/**
 * @description The files of older copies of folders: a copy has another text at the same place inside it than one of the folder's missing files, from an earlier
 *   time than the one last synced. (Written into since, or moved by a program that keeps no times, it has a later one.)
 * @param missing - the known files that nothing is at the place of
 * @param come - what else is on the disk
 * @param isOther - whether a file of the same size as a missing one is known to hold something else
 * @returns the places of those that one of the missing files may be taken for
 */
export function olderCopies(missing: readonly Known[], come: readonly Known[], isOther: (missing: Known, there: Known) => boolean = () => false): Set<string> {
	if (!missing.length) return new Set();
	const lastTwo = (path: string) => path.split('/').slice(-2).join('/');
	const byName = groupedBy(come, ({ path }) => nameOf(path));
	const byTwo = groupedBy([...byName.values()].flatMap((named) => (named.length > SAME_NAME_MOST ? named : [])), ({ path }) => lastTwo(path));
	const sameName = ({ path }: Known) => {
		const named = byName.get(nameOf(path)) ?? [];
		return named.length > SAME_NAME_MOST ? (byTwo.get(lastTwo(path)) ?? []).slice(0, SAME_NAME_MOST) : named;
	};
	const names = (from: string, to: string) => namesOf(from, to).map((move) => `${move.from}\n${move.to}`);

	const older = new Set<string>();
	for (const file of missing) {
		for (const e of sameName(file)) if (e.mtime < file.mtime - TIME_CUT_MS && (e.size !== file.size || isOther(file, e))) for (const name of names(file.path, e.path)) older.add(name);
	}
	const out = new Set<string>();
	if (older.size) for (const file of missing) for (const e of sameName(file)) if (names(file.path, e.path).some((name) => older.has(name))) out.add(e.path);
	return out;
}

/** What isn't as it was: the files of `known` that aren't at their place any more (or aren't what is there), and what else is on the disk. */
function apart(known: readonly Known[], entries: readonly Entry[], not?: ReadonlyMap<string, string>): { own: Known[]; lost: Known[]; come: Entry[]; onDisk: Map<string, Entry> } {
	const own = known.filter((file) => !staysBehind(file.path));
	const was = new Map(own.map((file) => [file.path, file]));
	const onDisk = new Map(entries.filter((e) => !staysBehind(e.path)).map((e) => [e.path, e]));
	const same = (file: Known | undefined, e: Entry | undefined) => !!file && !!e && file.size === e.size && file.mtime === e.mtime;
	const lost = own.filter((file) => !same(file, onDisk.get(file.path)));
	const come = [...onDisk.values()].filter((e) => !same(was.get(e.path), e));
	const copies = olderCopies(lost.filter((file) => !onDisk.has(file.path)), come, (file, e) => not?.get(file.path) === e.path);
	return { own, onDisk, lost, come: come.filter((e) => !copies.has(e.path)) };
}

/** Pairs where one of each side fits the other alone. */
function pairUp(lost: readonly Known[], come: readonly Known[], like: (file: Known) => string): Map<string, string> {
	const there = groupedBy(come, like);
	return new Map([...groupedBy(lost, like)].flatMap(([key, files]) => (files.length === 1 && there.get(key)?.length === 1 ? [[files[0].path, there.get(key)![0].path]] : [])));
}

/**
 * @description Files that may be somewhere else, with another name but their size and time, or with their name and size but another time.
 *   They are the same only if their contents are, which is for the caller to see.
 * @param not - pairs that seemed sure, and aren't the same
 * @returns where each was, and where it may be
 */
export function maybeSame(known: readonly Known[], entries: readonly Entry[], not: ReadonlyMap<string, string> = new Map()): Map<string, string> {
	const { own, lost, come, onDisk } = apart(known, entries, not);
	const sure = surePairs(lost, come, not);
	const without = <T extends Known>(files: readonly T[], taken: Iterable<string>) => {
		const paths = new Set(taken);
		return files.filter((file) => file.size > 0 && !paths.has(file.path));
	};
	const [left, fresh] = [without(lost, sure.keys()), without(come, sure.values())];
	// (A note is no other kind of file under another name: the server doesn't take that as a move.)
	const byTime = new Map([...pairUp(left, fresh, (file) => `${sizeAndTime(file)} ${extensionOf(file.path) === 'md'}`)].filter(([from, to]) => !(onDisk.has(from) && isLeftBeside(to, from))));
	// (Something else at its old place says that it was edited there, not that it went.)
	const places = own.map((file) => file.path);
	const byName = pairUp(without(left, [...byTime.keys(), ...onDisk.keys()]), without(fresh, [...byTime.values(), ...places]), ({ path, size }) => `${size} ${nameOf(path)}`);
	return new Map([...byTime, ...byName]);
}

/** Whether a file is the backup that a program left as it wrote another one anew: the one it wrote is the file that was there, edited. */
const isLeftBeside = (path: string, of: string): boolean => path.slice(0, path.lastIndexOf('/') + 1) === of.slice(0, of.lastIndexOf('/') + 1) && isBackupOf(nameOf(path), nameOf(of));

/** Pairs with the same name, size and time. An empty file is like every other empty one. */
function surePairs(lost: readonly Known[], come: readonly Entry[], not: ReadonlyMap<string, string>): Map<string, string> {
	const pairs = pairUp(lost.filter((file) => file.size > 0), come, (file) => `${sizeAndTime(file)} ${nameOf(file.path)}`);
	return new Map([...pairs].filter(([from, to]) => not.get(from) !== to));
}

/**
 * @description The files that are somewhere else now, by what they hold where that isn't certain without it.
 * → KEY: a renamed folder isn't read through: some of its files are (`READ_MOST`), and all of them only if one of these is another file, as
 *   then a program gave its files the times of others. (Each is that has the size and the time of another one: out of an archive with one time for
 *   all of its files, that is most of them.)
 * @param holds - whether what is at a place now is what a known file held; null: that can't be read
 * @returns `same`: where each was that isn't told by its name, size and time, and where it is; `not`: pairs that seem to be one file by some of these, and
 *   are two
 */
export async function foundAgain(known: readonly Known[], entries: readonly Entry[], holds: (from: string, to: string) => Promise<boolean | null>): Promise<{ same: Map<string, string>; not: Map<string, string> }> {
	const { own, lost, come, onDisk } = apart(known, entries);
	const [same, not] = [new Map<string, string>(), new Map<string, string>()];
	const asked = new Map<string, boolean | null>();
	const isSame = async (from: string, to: string) => {
		const key = `${from}\n${to}`;
		if (!asked.has(key)) asked.set(key, await holds(from, to));
		return asked.get(key)!;
	};
	const sizes = new Map(lost.map((file) => [file.path, file]));
	const [likeKnown, likeCome] = [groupedBy(own, sizeAndTime), groupedBy(come, sizeAndTime)];

	const pairs = [...surePairs(lost, come, not)];
	const isDoubtful = ([from]: [string, string]) => onDisk.has(from) || [likeKnown, likeCome].some((like) => like.get(sizeAndTime(sizes.get(from)!))!.length > 1);
	const doubtful = pairs.filter(isDoubtful);
	const others = pairs.filter((pair) => !doubtful.includes(pair));
	const some = readable(others, (from) => sizes.get(from)!.size);
	const compare = async (these: readonly [string, string][]) => {
		// (RECOVER: one that can't be read is what its name, its size and its time say.)
		for (const [from, to] of these) if ((await isSame(from, to)) === false) not.set(from, to);
	};
	await compare(some);
	if (not.size) await compare(others);
	await compare(doubtful);

	// Another file is where one of these seemed to be: whichever of its size and time it is.
	const settled = new Set(pairs.filter(([from]) => !not.has(from)).flat());
	for (const key of new Set([...not.keys()].map((from) => sizeAndTime(sizes.get(from)!)))) {
		const isLeft = ({ path }: Known) => !settled.has(path);
		const [was, is] = [likeKnown.get(key)!.filter((file) => sizes.has(file.path) && isLeft(file)), likeCome.get(key)!.filter(isLeft)];
		if (Math.max(was.length, is.length) > TWINS_MOST) continue;
		const fits: [string, string][] = [];
		for (const { path } of was) for (const there of is) if (await isSame(path, there.path)) fits.push([path, there.path]);
		for (const [path, there] of fits) if (fits.filter((pair) => pair[0] === path || pair[1] === there).length === 1) same.set(path, there);
	}
	const taken = new Set([...same].flat());
	for (const [from, to] of maybeSame(known, entries, not)) {
		if (taken.has(from) || taken.has(to)) continue;
		const is = await isSame(from, to);
		if (is) same.set(from, to);
		else if (is === false) not.set(from, to);
	}
	return { same, not };
}

/** Files by what a key says of each. */
function groupedBy<T extends Known>(files: readonly T[], keyOf: (file: T) => string): Map<string, T[]> {
	const out = new Map<string, T[]>();
	for (const file of files) {
		const key = keyOf(file);
		const like = out.get(key);
		if (like) like.push(file);
		else out.set(key, [file]);
	}
	return out;
}

/** Some of many pairs, from all over the vault, that are quickly read. */
function readable(pairs: readonly [string, string][], sizeOf: (from: string) => number): [string, string][] {
	const every = Math.max(1, Math.ceil(pairs.length / READ_MOST));
	let bytes = 0;
	return pairs.filter(([from], i) => i % every === 0 && bytes + sizeOf(from) <= READ_BYTES && (bytes += sizeOf(from)) >= 0);
}

/**
 * @param known - the files this device had, where each was
 * @param entries - all that is on the disk
 * @param same - those of `maybeSame` whose contents are the same
 * @param not - those that only seem the same by their names, sizes and times (`foundAgain`)
 */
export function movedUnseen(known: readonly Known[], entries: readonly Entry[], same: ReadonlyMap<string, string> = new Map(), not: ReadonlyMap<string, string> = new Map()): UnseenMoves {
	const { own, lost, come, onDisk } = apart(known, entries, not);
	if (!lost.length || !come.length) return { inTurn: [], free: [] };
	const isNew = new Set(come.map((e) => e.path));
	const pairs = new Map([...surePairs(lost, come, not), ...[...same].filter(([, to]) => isNew.has(to))]);
	const folders = renamedFolders(own, onDisk, pairs, new Set(lost.map((file) => file.path)));

	// Told from the innermost folder outwards, a place inside a folder's new name is still one inside its old one.
	const byOld = new Map(folders.map((move) => [move.from, move]));
	const byNew = new Map(folders.map((move) => [move.to, move]));
	const before = (path: string) => {
		const over = nearest(byNew, path);
		return over ? { at: over.from + path.slice(over.to.length), over } : { at: path, over: undefined };
	};
	const places = new Set(own.map((file) => file.path));
	const taken = new Set(pairs.values());
	const inTurn: Step[] = folders.map((move) => ({ from: move.from, to: before(move.to).at, over: before(move.to).over?.from }));
	const free: UnseenMove[] = [];
	const after: UnseenMove[] = [];
	for (const [from, to] of pairs) {
		const its = nearest(byOld, from);
		if (from === to || (its && to === its.to + from.slice(its.from.length))) continue;
		const { at, over } = before(to);
		// From elsewhere, into a folder that has another name: after that one, as what it is and not as one of its own. (Unless another file
		// is where it was: then that one needs the place.)
		if (over && !isIn(from, over.from) && !taken.has(from)) {
			after.push({ from: its ? its.to + from.slice(its.from.length) : from, to, file: true });
			for (const step of inTurn) if (!step.file && isIn(at, step.from)) (step.joined ??= []).push({ from, to });
			continue;
		}
		if (over || places.has(to) || nearest(byOld, to)) inTurn.push({ from, to: at, file: true, over: over?.from });
		else free.push({ from, to, file: true });
	}
	return { inTurn: [...inOrder(inTurn, new Set([...places, ...onDisk.keys()])), ...after], free };
}

/** The innermost folder around a path that these have something of. */
function nearest<T>(byFolder: ReadonlyMap<string, T>, path: string): T | undefined {
	const folder = foldersOf(path)
		.reverse()
		.find((above) => byFolder.has(above));
	return folder === undefined ? undefined : byFolder.get(folder);
}

/** The folders with another name, each once: the outermost that says it all. One inside it that has another name too is one of its own. */
function renamedFolders(own: readonly Known[], onDisk: ReadonlyMap<string, Entry>, pairs: ReadonlyMap<string, string>, lost: ReadonlySet<string>): UnseenMove[] {
	/** How many files are still in a folder, as they were or edited. */
	const still = new Map<string, number>();
	const more = (counts: Map<string, number>, key: string, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by);
	for (const { path } of own) if (!lost.has(path) || (onDisk.has(path) && !pairs.has(path))) for (const folder of foldersOf(path)) more(still, folder);

	/** For each folder how many of its files were found again, and at the same place inside which other one. */
	const found = new Map<string, number>();
	const votes = new Map<string, { move: UnseenMove; n: number }>();
	const count = ([from, to]: readonly [string, string], by: 1 | -1) => {
		for (const folder of foldersOf(from)) more(found, folder, by);
		for (const move of namesOf(from, to)) {
			const key = `${move.from}\n${move.to}`;
			const vote = votes.get(key) ?? { move, n: 0 };
			vote.n += by;
			votes.set(key, vote);
		}
	};
	/** The files found again that were in a folder, but for those that a folder's new name says it all of. */
	const inside = new Map<string, Set<readonly [string, string]>>();
	for (const pair of pairs) {
		count(pair, 1);
		for (const folder of foldersOf(pair[0])) inside.set(folder, (inside.get(folder) ?? new Set()).add(pair));
	}

	const out: UnseenMove[] = [];
	const [olds, news] = [new Set<string>(), new Set<string>()];
	const possible = [...votes.values()].filter(({ move: { from, to } }) => !still.get(from) && !still.get(to) && !isIn(from, to) && !isIn(to, from));
	for (;;) {
		let best: (typeof possible)[number] | null = null;
		for (const vote of possible) {
			const { move, n } = vote;
			if (n <= 0 || n * 2 <= found.get(move.from)! || olds.has(move.from) || news.has(move.to)) continue;
			if (!best || n > best.n || (n === best.n && move.from.length < best.move.from.length)) best = vote;
		}
		if (!best) return out;
		const { from, to } = best.move;
		out.push({ from, to });
		olds.add(from);
		news.add(to);
		for (const pair of [...inside.get(from)!]) {
			if (pair[1] !== to + pair[0].slice(from.length)) continue;
			count(pair, -1);
			for (const folder of foldersOf(pair[0])) inside.get(folder)!.delete(pair);
		}
	}
}

/** The folders whose new name one file may show: those it was in at the same place as now, below which nothing changed for it. */
function namesOf(from: string, to: string): UnseenMove[] {
	const [was, is] = [from.split('/'), to.split('/')];
	const out: UnseenMove[] = [];
	for (let along = 1; along < Math.min(was.length, is.length) && was[was.length - along] === is[is.length - along]; along++)
		out.push({ from: was.slice(0, was.length - along).join('/'), to: is.slice(0, is.length - along).join('/') });
	return out.filter((move) => move.from !== move.to);
}

/** A move that is made after others, and one it's part of the way of: the folder it goes on with (`over`, by where that is). */
interface Step extends UnseenMove {
	over?: string;
}

/**
 * Puts moves in an order in which each finds its new place free: what is inside a folder before the folder, and whoever leaves a place
 * before what comes there. Where they wait for each other in a circle, one goes by a name of its own.
 */
function inOrder(steps: readonly Step[], names: Set<string>): UnseenMove[] {
	const from = new Map(steps.map((step) => [step.from, step]));
	const to = new Map(steps.map((step) => [step.to, step]));
	const above = (path: string) => foldersOf(path).slice(1);
	/** Which come after a step, and how many each waits for. */
	const after = new Map(steps.map((step) => [step, new Set<Step>()]));
	const waits = new Map(steps.map((step) => [step, 0]));
	const goesBefore = (first: Step | undefined, then: Step | undefined) => {
		if (!first || !then || first === then || after.get(first)!.has(then)) return;
		after.get(first)!.add(then);
		waits.set(then, waits.get(then)! + 1);
	};
	for (const step of steps) {
		for (const folder of above(step.from)) goesBefore(step, from.get(folder));
		for (const place of [step.from, ...above(step.from)]) goesBefore(step, to.get(place));
		if (step.over) goesBefore(step, from.get(step.over));
		for (const folder of above(step.to)) if (!step.over || (folder !== step.over && !isIn(step.over, folder))) goesBefore(from.get(folder), step);
	}

	const out: UnseenMove[] = [];
	const add = (step: Step, place: string) => out.push({ from: step.from, to: place, ...(step.file ? { file: true as const } : {}), ...(step.joined ? { joined: step.joined } : {}) });
	const left = new Set(steps);
	const ready = steps.filter((step) => !waits.get(step));
	const isGone = (step: Step) => {
		for (const then of after.get(step)!) {
			waits.set(then, waits.get(then)! - 1);
			if (!waits.get(then)) ready.push(then);
		}
		after.get(step)!.clear();
	};
	while (left.size) {
		const step = ready.pop();
		if (step) {
			left.delete(step);
			add(step, step.to);
			isGone(step);
			continue;
		}
		// Those left wait for each other: one that others wait for makes room.
		const first = [...left].find((other) => after.get(other)!.size > 0)!;
		const aside = nameAside(first, above(first.from).some((folder) => from.has(folder)), names);
		const old = first.from;
		add(first, aside);
		// What is still inside it goes from there now, and what is to be put inside it goes there.
		for (const step of left) {
			if (step === first) step.from = aside;
			else if (isIn(step.from, old)) step.from = aside + step.from.slice(old.length);
			if (step.over === old && isIn(step.to, old)) step.to = aside + step.to.slice(old.length);
		}
		isGone(first);
	}
	return out;
}

/** A name that nothing has: beside the old one, or at the top of the vault when the folder it's in moves too (`out`). */
function nameAside({ from, file }: UnseenMove, out: boolean, names: Set<string>): string {
	const name = out ? nameOf(from) : from;
	const dot = file && nameOf(name).lastIndexOf('.') > 0 ? name.lastIndexOf('.') : -1;
	const [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
	for (let n = 1; ; n++) {
		const aside = `${stem} (moving${n > 1 ? ` ${n}` : ''})${end}`;
		if ([...names].some((other) => other === aside || isIn(other, aside))) continue;
		names.add(aside);
		return aside;
	}
}
