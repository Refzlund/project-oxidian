import { backedUp, extensionOf, foldPath, isCompanion } from '@oxidian/paths';
import { LIMITS, SyncError, type CommitOp, type FileId, type OverAnswer } from '@oxidian/protocol';
import type { Api } from './api';
import { textHash } from './context';
import { alikeTexts, likeness, nameOf, neighbours, stillHolds, withoutDates } from './missed-moves';
import type { LocalStore } from './ports';
import { asItWent, type TreeRecord, type TreeStore } from './tree';

/** So much of missing files' texts is held against new ones, and so much is compared in one go (`MayBe.alike`), in characters. */
const TEXTS_MOST = 4_000_000;
const COMPARED_MOST = 20_000_000;
/** What is compared within this time is one go: thousands of new notes at a start, but not those of a day. What the server said holds as long. */
const GO_MS = 60_000;
/** After so much of it Obsidian has its turn. */
const TURN = 200_000;
/** So many open files are looked at for what files of a kind have in common, and so much of them, in characters. */
const COMMON_MOST = 50;
const COMMON_TEXT = 1_000_000;
/** A content shorter than this is no sign of one file, in bytes: `{}` is every empty canvas. */
const SAYS_FROM = 4;
/** So many files that hold the same as a new one are named. */
const COPIES_MOST = 10;
/** A size smaller than this is no sign of one file where nothing else can be compared, in bytes. */
const SIZE_SAYS_FROM = 32;
/**
 * As long as so much of what a file held is in it still, it was written on, and a copy of what it was is a copy. With less of it there, the copy has what
 * is nowhere else: tables of one kind have all their labels in common, but not their numbers.
 */
const KEPT_SHARE = 0.75;
/** Store key prefix: what a note held until something else was put in its place, for as long as the server hasn't been told (`Replaced`). */
const REPLACED = 'replaced:';
/** Store key prefix: what a file held before its last edits, by its id (`Earlier`). So many of them count, for as long as one that went does. */
const EARLIER = 'earlier:';
const EARLIER_MOST = 10;
/** So long one that went counts, whatever has its place by now. */
const WENT_MS = 60 * 60_000;
/** What isn't written to under another name: a new picture is another one. */
const MEDIA = /^(png|jpe?g|gif|webp|avif|heic|bmp|ico|tiff?|mp[34]|m4[av]|wav|ogg|opus|flac|webm|mov|mkv|avi)$/;

/** A file that isn't at its place, or wasn't lately. */
interface Went {
	rec: TreeRecord;
	/** What a note or a table held. Read at once: it goes from the store with the file. */
	text?: string;
	/** It has a text, and there was too much to read it. */
	unread?: boolean;
	/** A new file holds just what it did. */
	found?: boolean;
	/** The size it was deleted with, when it had been written in since it was last synced. */
	edited?: number;
	/** Null: until the next look at the whole vault. */
	until: number | null;
}

/** What a note held until something else was put in its place. */
interface Replaced {
	fileId: FileId;
	hash: string;
	size: number;
}

/** What a file held before an edit, in bytes, and when that was. */
interface Earlier {
	hash: string;
	size: number;
	at: number;
}

/** What is in a file now. (Its text, where that was read already.) */
interface Is {
	hash: string;
	size: number;
	text?: string;
}

/** What `MayBe` asks of its engine. */
export interface MayBePorts {
	store: LocalStore;
	tree: TreeStore;
	api: Api;
	/** Whether a known file isn't at its place on the disk. */
	isMissing(rec: TreeRecord): Promise<boolean>;
	/** The files whose delete was told of, and whose look at that is still to come, with what they were then. */
	told(): { rec: TreeRecord; was?: { size: number; mtime: number } }[];
	/** Where a known file is on the disk. */
	placeOf(rec: TreeRecord): string;
	/** Whether what is there is what was last synced. Also when it can't be looked at. */
	isAsSynced(rec: TreeRecord): Promise<boolean>;
	/** The notes that are open live, or were as their files went. What was written in them since isn't in their records. */
	openNotes(): TreeRecord[];
	/** What one of them holds now. */
	openText(fileId: FileId): Promise<string>;
	/** Whether a file holds text, as a note or a table does. */
	hasText(path: string): boolean;
	/** What one on the disk holds; null: too much, or it can't be read. */
	textOf(path: string): Promise<string | null>;
	/** The hash that a file kept whole has with what is on the disk. */
	hashOf(path: string): Promise<string>;
	now(): number;
}

/** What goes along with a new file, in its operation. */
type Word = Pick<Extract<CommitOp, { op: 'put' }>, 'mayBe' | 'alike' | 'stays' | 'mayBeMore' | 'copyOf'>;

/**
 * Which files that are missing on this device a new one may be: the one thing the server can't know (left-closed.ts there, which decides
 * what follows). Every new content that goes up passes here, as a new file (`of`) or over one that is there (`over`).
 *
 * → KEY: asked of the disk at that moment, whatever told of the file, and in whatever order. A new one that is told of before the old one
 *   is deleted, by another program, is known again by that alone.
 * → KEY: only what is said of a closed file has anything follow. So where there is much to look at, the server is asked first which of it is
 *   closed (`closedOf`), and only that is looked at. What is still too much to say, or to compare, is said to be more: never none.
 * → KEY: so does a file count that is there, and that something else was put in the place of: what it held isn't in it any more. A program may
 *   copy a file first, and then write another one where it was. (An edit is none of that: `KEPT_SHARE`.)
 * → KEY: a note is known by the hash of its text, any other file by that of its pieces. So a copy of one as the other (`a.md.bak`) is looked for by its
 *   size first, and then by what it holds as the other kind is known (`asOther`).
 * → NOTE: what surely is the same file was told as a move before, if a whole look at the vault came first (moved-unseen.ts).
 */
export class MayBe {
	private went = new Map<FileId, Went>();
	/** How much of texts `went` holds. */
	private read = 0;
	private compared = { since: 0, size: 0 };
	/** Which files are closed to somebody, as the server said. */
	private asked = { since: 0, closed: new Map<FileId, boolean>() };
	/** When the server last gave no answer to that, for an edit (`mayBeClosed`). */
	private unanswered = -Infinity;
	/** What open files have in common (`commonIn`), for the folder and the kind of file it was last asked for. */
	private common = { key: '', since: 0, pairs: new Set<string>() };
	/** The files that were at their place since something last changed on the disk: thousands of one name aren't asked for with each new one. */
	private readonly there = new Set<string>();
	/** Those of them that hold what they did as they were last synced. */
	private readonly asSynced = new Set<string>();
	/** The files whose delete was told of just now (`MayBePorts.told`). */
	private told = new Map<FileId, Went>();
	/** Closed files that a look at the whole vault found with something else in their place, with what they held as they were last synced. */
	private written = new Map<FileId, Went>();
	/** Files that held something until something else was put in their place, by the hash of that, and since when. */
	private readonly former = new Map<string, Map<FileId, number>>();
	/**
	 * What files held before their last edits, by its hash, for `asOther` alone: whatever is a copy of that as another kind of file is what a program made of
	 * it. (Among files of one kind a copy of what one was is a copy.) Kept in the store, as an edit may be all that is done before Obsidian ends.
	 */
	private readonly earlier = new Map<string, Map<FileId, number>>();
	/** The same by file, as the store has it; null as long as that wasn't read. */
	private edits: Promise<Map<FileId, Earlier[]>> | null = null;
	/** How large files were with any of these in them, and those that went: see `asOther`. */
	private readonly formerSizes = new Set<number>();
	/** The contents (hashes) that new files were asked about, and when: one may be on its way, or wait to be shared, that holds what another one did. */
	private readonly asNew = new Map<string, number>();
	/** Of notes, what the server is still to be told of that, by the store's keys. What is there from before a start is read once (`owed`). */
	private readonly untold = new Map<string, Replaced>();
	private reading: Promise<void> | null = null;
	/** Telling it failed since the last look at the whole vault: it's tried again with the next one. */
	private isUnheard = false;
	/** The new files that a look at the whole vault found, and their names. */
	private fresh = { paths: new Set<string>(), names: new Set<string>() };

	constructor(private readonly ports: MayBePorts) {}

	/** Something changed on the disk: what was there may not be. */
	changed(): void {
		this.there.clear();
		this.asSynced.clear();
	}

	/**
	 * The files that are missing now, as a look at the whole vault found.
	 * @param fresh - the paths of the new ones it found
	 * @param changed - the known ones that aren't as they were last synced
	 */
	async missing(recs: readonly TreeRecord[], fresh: readonly string[], changed: readonly TreeRecord[] = []): Promise<void> {
		const now = this.ports.now();
		this.isUnheard = false;
		await this.tell();
		const mayHaveLeft = fresh.length ? changed.filter((rec) => !rec.placeholder && this.ports.hasText(rec.path)) : [];
		this.changed();
		this.went = new Map([...this.went].filter(([, { until }]) => until !== null && until > now));
		this.read = [...this.went.values()].reduce((sum, { text }) => sum + (text?.length ?? 0), 0);
		this.fresh = { paths: new Set(fresh), names: new Set(fresh.map(nameKey)) };
		this.asked = { since: now, closed: new Map() };
		this.common.key = '';
		try {
			if (recs.length + mayHaveLeft.length && fresh.length) await this.closedOf([...recs, ...mayHaveLeft].map((rec) => rec.fileId));
		} catch {
			// RECOVER: their texts are all read then, and it's asked again with the new file, which doesn't go up without the answer.
		}
		await this.note(recs, null);
		for (const known of [this.former, this.earlier]) for (const [hash, files] of known) if ([...files.values()].every((since) => now - since > WENT_MS)) known.delete(hash);
		await this.forgetEdits(now);
		for (const [hash, since] of this.asNew) if (now - since > GO_MS) this.asNew.delete(hash);
		this.written = new Map();
		for (const rec of mayHaveLeft) {
			if (this.isOpen(rec.fileId) || this.read > TEXTS_MOST) continue;
			const text = await this.keptText(rec);
			this.read += text?.length ?? 0;
			if (text?.trim() && !(await this.stillHas(rec, await this.ports.textOf(this.ports.placeOf(rec)), text))) this.written.set(rec.fileId, { rec, text, until: null });
		}
	}

	/** Files that are missing as something is about to have their place, or as they are deleted: they count for a while from now on. */
	async more(recs: readonly TreeRecord[]): Promise<void> {
		await this.note(recs, this.ports.now() + WENT_MS);
	}

	/**
	 * A file went from its name for a moment at least, or was written anew while a new file has its size and its time: a new file with just what it held isn't a
	 * copy that somebody made of it, but what a program kept of it.
	 */
	leaves(rec: TreeRecord): void {
		if (!this.ports.api.forAgent && !rec.placeholder && rec.size >= SAYS_FROM) this.held(rec.fileId, rec.hash, rec.size);
	}

	private async note(recs: readonly TreeRecord[], until: number | null): Promise<void> {
		for (const rec of recs) {
			const had = this.went.get(rec.fileId) ?? this.told.get(rec.fileId);
			const file: Went = { ...had, rec, until: until ?? had?.until ?? null };
			this.went.set(rec.fileId, file);
			this.formerSizes.add(rec.size);
			if (rec.deletedHere) file.edited ??= editedSize(rec, rec.deletedHere.was);
			await this.readText(file);
		}
	}

	private async readText(file: Went): Promise<void> {
		const { rec } = file;
		if (rec.placeholder || file.text !== undefined || !this.ports.hasText(rec.path)) return;
		if (this.isOpen(rec.fileId)) {
			// (Only `isBackAt` asks for it: a build writes its open files anew, and those of a closed one are much like them. The closed ones come first.)
			if (this.read <= TEXTS_MOST / 2) file.text = (await this.keptText(rec)) || undefined;
			this.read += file.text?.length ?? 0;
			return;
		}
		const text = this.read > TEXTS_MOST ? undefined : await this.keptText(rec);
		file.unread = text === undefined;
		file.text = text?.trim() ? text : undefined;
		this.read += file.text?.length ?? 0;
	}

	/**
	 * The files that were told of as deleted, and whose own look hasn't noted them yet (`more`), are looked at as well: only as long as that is so, as
	 * a program that saves a file may put it back in a moment.
	 */
	private async noteTold(): Promise<void> {
		const told = this.ports.told().filter(({ rec }) => !this.went.has(rec.fileId));
		const missing = new Set(told.length ? await this.withMissing([], told.map(({ rec }) => rec)) : []);
		const before = this.told;
		this.told = new Map();
		for (const { rec, was } of told) {
			if (!missing.has(rec.fileId)) continue;
			const file = before.get(rec.fileId) ?? { rec, until: null, edited: editedSize(rec, was) };
			this.told.set(rec.fileId, file);
			await this.readText(file);
		}
	}

	/** What a file held as it was last synced; undefined: that isn't kept, as it's large. */
	private async keptText(rec: TreeRecord): Promise<string | undefined> {
		const text = await this.ports.store.get<string>(`${rec.kind === 'note' ? 'text' : 'base'}:${rec.fileId}`);
		return text === undefined ? undefined : saidIn(rec.path, text);
	}

	// ── What something else was put in the place of ──

	/**
	 * @description Whether a file still has what it held, by its text. Without one that can be compared it's another one whenever it changed.
	 * @param now - its text now; null: it has none, or that can't be read
	 * @param was - what it held, as `keptText` gives it
	 */
	private async stillHas(rec: TreeRecord, now: string | null, was?: string): Promise<boolean> {
		const before = was ?? (await this.keptText(rec));
		if (before === undefined || now === null) return false;
		const after = saidIn(rec.path, now);
		// (It said nothing. So nothing went: programs begin their files like that.)
		if (!before.trim()) return true;
		return mostlySame(before, after) || stillHolds(before, after, KEPT_SHARE);
	}

	/** Whether something else was put in the place of a file that is there, which nothing has looked at yet. */
	private async isReplaced(rec: TreeRecord): Promise<boolean> {
		const at = this.ports.placeOf(rec);
		if (rec.placeholder || rec.deletedHere || this.asSynced.has(at)) return false;
		if (await this.ports.isAsSynced(rec)) {
			this.asSynced.add(at);
			return false;
		}
		return !(await this.stillHas(rec, this.ports.hasText(rec.path) ? await this.ports.textOf(at) : null));
	}

	/**
	 * @description What goes along with the new content of a file kept whole: whether what it held isn't in it any more.
	 * @param text - what it is now, where that is a text
	 */
	async replaces(rec: TreeRecord, hash: string, text: string | null): Promise<{ replaces?: true }> {
		if (this.ports.api.forAgent || rec.placeholder || rec.size < SAYS_FROM || rec.hash === hash) return {};
		await this.edited(rec.fileId, [{ hash: rec.hash, size: rec.size }]);
		if (await this.stillHas(rec, text)) return {};
		this.held(rec.fileId, rec.hash, rec.size);
		return { replaces: true };
	}

	/**
	 * A note's file has another text now. What it held is remembered (`earlier`). And where that isn't in it any more, the server is told: at once where
	 * a new file may have that, else before the next new one goes, or at the next look at the whole vault.
	 * → KEY: in one request, however many notes a program writes anew.
	 * → KEY: the edit waits for nothing here, neither for the server nor for the store.
	 * @param had - what it held, where this device knows it better than by what is kept: it's open live
	 */
	async textReplaced(rec: TreeRecord, now: string, had?: string): Promise<void> {
		if (this.ports.api.forAgent || rec.placeholder) return;
		const was = had ?? (await this.ports.store.get<string>(`text:${rec.fileId}`));
		if (was === undefined || was.length < SAYS_FROM || !was.trim() || was === now) return;
		const hashes = new Set([rec.hash, await textHash(was)]);
		await this.edited(rec.fileId, [...hashes].map((hash) => ({ hash, size: hash === rec.hash ? rec.size : bytesOf(was) })));
		if (await this.stillHas(rec, now, was)) return;
		const untold = await this.owed();
		for (const hash of hashes) {
			this.held(rec.fileId, hash, bytesOf(was));
			const [key, told]: [string, Replaced] = [`${REPLACED}${rec.fileId}:${hash}`, { fileId: rec.fileId, hash, size: was.length }];
			untold.set(key, told);
			// RECOVER: a store that is full doesn't take it. It's known here as long as Obsidian is open, and told from there.
			await this.ports.store.set(key, told).catch(() => undefined);
		}
		if ([...hashes].some((hash) => this.asNew.has(hash) || this.ports.tree.holding(hash).some((other) => other.fileId !== rec.fileId))) await this.tell();
	}

	/** @param size - of the file with that in it */
	private held(fileId: FileId, hash: string, size: number): void {
		this.former.set(hash, (this.former.get(hash) ?? new Map<FileId, number>()).set(fileId, this.ports.now()));
		this.formerSizes.add(size);
	}

	/** A file has something else in it now than this. */
	private async edited(fileId: FileId, held: readonly Omit<Earlier, 'at'>[]): Promise<void> {
		const now = this.ports.now();
		const some = held.filter(({ size }) => size >= SIZE_SAYS_FROM).map((is) => ({ ...is, at: now }));
		if (!some.length) return;
		// (Here at once: the next new file may be asked about before the store has it.)
		for (const { hash, size } of some) this.isEarlier(fileId, hash, size, now);
		const edits = await this.known();
		const all = [...some, ...(edits.get(fileId) ?? []).filter(({ hash, at }) => now - at < WENT_MS && !some.some((is) => is.hash === hash))].slice(0, EARLIER_MOST);
		edits.set(fileId, all);
		// RECOVER: a store that is full doesn't take it. It's known here as long as Obsidian is open.
		await this.ports.store.set(EARLIER + fileId, all).catch(() => undefined);
	}

	private isEarlier(fileId: FileId, hash: string, size: number, at: number): void {
		this.earlier.set(hash, (this.earlier.get(hash) ?? new Map<FileId, number>()).set(fileId, at));
		this.formerSizes.add(size);
	}

	/** What the store says of that from before a start, read once. */
	private known(): Promise<Map<FileId, Earlier[]>> {
		this.edits ??= (async () => {
			const edits = new Map<FileId, Earlier[]>();
			for (const key of await this.ports.store.keys(EARLIER)) {
				const held = (await this.ports.store.get<Earlier[]>(key)) ?? [];
				const fileId = key.slice(EARLIER.length);
				edits.set(fileId, held);
				for (const { hash, size, at } of held) if (!this.earlier.get(hash)?.has(fileId)) this.isEarlier(fileId, hash, size, at);
			}
			return edits;
		})().catch(() => {
			// RECOVER: what the store doesn't say now it's asked for again the next time. What is known here counts.
			this.edits = null;
			return new Map<FileId, Earlier[]>();
		});
		return this.edits;
	}

	private async forgetEdits(now: number): Promise<void> {
		const edits = await this.known();
		for (const [fileId, held] of edits) {
			if (held.some(({ at }) => now - at < WENT_MS)) continue;
			edits.delete(fileId);
			// RECOVER: it's forgotten at a later look, and counts for nothing until then.
			await this.ports.store.delete(EARLIER + fileId).catch(() => undefined);
		}
	}

	private async owed(): Promise<Map<string, Replaced>> {
		this.reading ??= (async () => {
			for (const key of await this.ports.store.keys(REPLACED)) {
				const told = await this.ports.store.get<Replaced>(key);
				if (!told) continue;
				this.untold.set(key, told);
				this.held(told.fileId, told.hash, told.size);
			}
		})();
		try {
			await this.reading;
		} catch {
			// RECOVER: what the store doesn't say now it's asked for again the next time. What is known here counts.
			this.reading = null;
		}
		return this.untold;
	}

	/** Tells the server what notes held until something else was put in their place. A new file goes up after that. */
	private async tell(): Promise<void> {
		const untold = await this.owed();
		if (!untold.size || this.isUnheard || this.ports.api.forAgent) return;
		const some = [...untold].slice(0, LIMITS.closedMost);
		try {
			await orOlder(this.ports.api.replaced(some.map(([, told]) => told)), undefined);
		} catch {
			// RECOVER: no connection, or a server that fails over it. It's told later, and a new file of just that says so itself (`former`).
			this.isUnheard = true;
			return;
		}
		for (const [key, told] of some) {
			if (untold.get(key) === told) untold.delete(key);
			// RECOVER: it's told once more after the next start, which changes nothing.
			await this.ports.store.delete(key).catch(() => undefined);
		}
		if (untold.size) await this.tell();
	}

	/** @param file - a new file's content: a note's by its text */
	async of(path: string, file: { hash: string; size: number } | { text: string }): Promise<Word> {
		if (this.ports.api.forAgent) return {};
		const text = 'text' in file ? file.text : undefined;
		const { hash, size } = 'text' in file ? { hash: await textHash(file.text), size: file.text.length } : file;
		if (!size) return { mayBe: [] };
		this.asNew.set(hash, this.ports.now());
		await this.tell();
		const same = await this.holding(hash, size);
		for (const fileId of same) {
			const went = this.went.get(fileId);
			if (went) went.found = true;
		}
		// (Of so many that hold the same, some say it for all. What was written in one without a connection the server doesn't know: it goes by this word.)
		// (Others that hold it are named as well: a program that moves one of them may copy it first, and take it away a little later.)
		const copies = size < SAYS_FROM ? [] : this.ports.tree.holding(hash).filter((rec) => !same.includes(rec.fileId)).slice(0, COPIES_MOST);
		const word = copies.length ? { copyOf: copies.map((rec) => rec.fileId) } : {};
		if (same.length) {
			const some = same.slice(0, LIMITS.mayBeMost);
			const stays = await this.staying(some);
			return { mayBe: some, alike: some, ...(stays.length ? { stays } : {}), ...word };
		}

		await this.noteTold();
		const { sure, unsure } = await this.alike(path, size, text);
		const other = await this.asOther(path, text === undefined ? size : bytesOf(text), text);
		const alike = [...other, ...(sure.length && !(await this.isBackAt(path, size, sure, text)) ? sure : [])].slice(0, LIMITS.mayBeMost);
		const how = { ...(alike.length ? { alike } : {}), ...word };
		const like = new Set([...other, ...(await this.named(path)), ...(isCompanion(path) ? [] : this.besideIt(path)), ...sure, ...unsure]);
		const all = [...(like.size ? like : this.besides(path))];
		if (all.length <= LIMITS.mayBeMost) return { mayBe: all, ...how };
		const closed = new Set([...alike, ...(await this.closedOf(all))]);
		return { mayBe: [...closed].slice(0, LIMITS.mayBeMost), ...(closed.size > LIMITS.mayBeMost ? { mayBeMore: true } : {}), ...how };
	}

	/** Whether a new file may be the one that went from its very place, written anew: then that it's like others (`alike`) as well says nothing. */
	private async isBackAt(path: string, size: number, alike: readonly FileId[], text?: string): Promise<boolean> {
		const files = this.leftOf(extensionOf(path));
		const were = files.filter(([, { rec }]) => asItWent(rec).path === path);
		if (!were.length) return false;
		if (!this.ports.hasText(path)) return were.some(([, { rec }]) => rec.size === size);
		const now = text ?? (await this.ports.textOf(path));
		if (now === null || were.some(([, was]) => was.unread)) return true;
		const is = withoutDates(saidIn(path, now));
		const most = (some: typeof files, how: (was: string) => number) => Math.max(0, ...some.map(([, was]) => (was.text === undefined ? 0 : how(withoutDates(was.text)))));
		if (most(were, (was) => likeness(was, is)) < 0.5) return false;
		const pairs = neighbours(is);
		// (How much of the new text each accounts for. Of a bare template all is in whatever was made from it.)
		const explains = (was: string) => {
			const had = new Set(neighbours(was));
			return pairs.filter((pair) => had.has(pair)).length;
		};
		return most(were, explains) >= most(files.filter(([fileId]) => alike.includes(fileId)), explains);
	}

	/** Missing files that held just this, and those that something else was put in the place of. */
	private async holding(hash: string, size: number, but?: FileId): Promise<FileId[]> {
		if (size < SAYS_FROM) return [];
		const went = [...this.went.values()].flatMap(({ rec }) => (holds(rec, hash) ? [rec.fileId] : []));
		const recs = this.ports.tree.holding(hash);
		const ids = new Set(await this.withMissing(went, recs));
		for (const rec of recs.slice(0, COPIES_MOST)) if (rec.fileId !== but && !ids.has(rec.fileId) && (await this.isReplaced(rec))) ids.add(rec.fileId);
		for (const [fileId, since] of this.former.get(hash) ?? []) {
			if (this.ports.now() - since >= WENT_MS || ids.has(fileId)) continue;
			const rec = this.ports.tree.byFile(fileId);
			if (!rec || !holds(rec, hash) || !(await this.ports.isAsSynced(rec))) ids.add(fileId);
		}
		for (const fileId of await this.withMissing([], this.ports.openNotes())) if ((await textHash(await this.ports.openText(fileId))) === hash) ids.add(fileId);
		return [...ids].filter((fileId) => fileId !== but);
	}

	/**
	 * @description Files of the other kind that hold just what a new one does, or did lately: notes for a file that is none, and other files for a note. Also those
	 *   that are there as they were: it's no second file like that one, but what a program makes of it (a backup, an export).
	 * → KEY: the new one is read for it only where one of them has just its size, or had.
	 * @param size - in bytes; without a byte order mark, which a text doesn't have
	 * @param text - a new note's
	 */
	private async asOther(path: string, size: number, text?: string): Promise<FileId[]> {
		if (size < SIZE_SAYS_FROM) return [];
		const isNote = text !== undefined;
		const open: FileId[] = [];
		// (What was written in those lately isn't in their records.)
		if (!isNote) for (const { fileId } of this.ports.openNotes()) if (bytesOf(await this.ports.openText(fileId)) === size) open.push(fileId);
		await this.known();
		if (!open.length && ![size, isNote ? size + BOM : size - BOM].some((is) => this.ports.tree.isAnySized(is, !isNote) || this.formerSizes.has(is))) return [];

		const held = isNote ? text : await this.ports.textOf(path);
		if (held === null) return [];
		const hash = isNote ? await this.ports.hashOf(path) : await textHash(held);
		const ids = new Set(this.ports.tree.holding(hash).map((rec) => rec.fileId));
		for (const { rec } of this.went.values()) if (holds(rec, hash)) ids.add(rec.fileId);
		for (const known of [this.former, this.earlier]) for (const [fileId, since] of known.get(hash) ?? []) if (this.ports.now() - since < WENT_MS) ids.add(fileId);
		for (const fileId of open) if ((await this.ports.openText(fileId)) === held) ids.add(fileId);
		return [...ids];
	}

	/** Files that a new one is a backup of by its name, in the same folder, there or not: with whatever is in it by now. (Also for a server that doesn't go by names.) */
	private besideIt(path: string): FileId[] {
		const folder = path.slice(0, path.lastIndexOf('/') + 1);
		return backedUp(nameOf(path)).names.flatMap((name) => {
			const [at, { tree }] = [folder + name, this.ports];
			const went = [...this.went.values()].flatMap(({ rec }) => (asItWent(rec).path === at ? [rec] : []));
			return [tree.get(at), tree.left(at), ...went].flatMap((rec) => (rec && !this.isOpen(rec.fileId) ? [rec.fileId] : []));
		});
	}

	/** Those of some files that are at their place, whatever is in them by now. */
	private async staying(ids: readonly FileId[]): Promise<FileId[]> {
		const recs = ids.flatMap((fileId) => this.ports.tree.byFile(fileId) ?? []);
		const gone = new Set(await this.withMissing([], recs));
		return recs.flatMap(({ fileId }) => (gone.has(fileId) ? [] : [fileId]));
	}

	/** Missing files of its name, but for those this device has told as deleted, by that name: which of them were closed the server has written down. */
	private async named(path: string): Promise<FileId[]> {
		const name = nameKey(path);
		const { tree } = this.ports;
		const isTold = ({ fileId, path }: TreeRecord) => nameKey(path) === name && !tree.byFile(fileId) && !tree.leftFile(fileId);
		const went = [...this.went.values()].flatMap(({ rec }) => (nameKey(asItWent(rec).path) === name && !isTold(rec) ? [rec] : []));
		const recs = tree.named(name).filter((rec) => !this.there.has(rec.path));
		// (Thousands of one name: which of them are at their place is only looked at of the closed ones.)
		if (went.length + recs.length > LIMITS.mayBeMost) {
			const unsure = [...went, ...recs].filter((rec) => !this.isOpen(rec.fileId));
			if (unsure.length > LIMITS.mayBeMost) await this.closedOf(unsure.map((rec) => rec.fileId));
		}
		const [wentToo, there] = [[...went, ...this.madeAt(path)], recs].map((some) => some.filter((rec) => !this.isOpen(rec.fileId)));
		return this.withMissing(wentToo.map((rec) => rec.fileId), there);
	}

	/** The files that were deleted where a new one was made, which has had another name since (`DeletedHere.next`): the server knows of its last one only. */
	private madeAt(path: string): TreeRecord[] {
		return [...[...this.went.values()].map(({ rec }) => rec), ...this.ports.tree.allLeft()].filter((rec) => rec.deletedHere?.next?.includes(path));
	}

	private async withMissing(went: readonly FileId[], recs: readonly TreeRecord[]): Promise<FileId[]> {
		const ids = new Set(went);
		for (const rec of recs) {
			if (ids.has(rec.fileId) || this.there.has(rec.path)) continue;
			if (await this.ports.isMissing(rec)) ids.add(rec.fileId);
			else this.there.add(rec.path);
		}
		return [...ids];
	}

	/** The files of a kind that went, or that something else is in the place of, but for one. */
	private leftOf(kind: string, but?: FileId): [FileId, Went][] {
		return [...this.went, ...this.told, ...this.written].filter(([fileId, { rec }]) => fileId !== but && extensionOf(rec.path) === kind);
	}

	/**
	 * @description Closed files that went whose text this one's is with changes made to it (`sure`), or may be, where there is too much to compare. Of what
	 *   has no text, those that had just this size as they went, written in since they were last synced.
	 */
	private async alike(path: string, size: number, text?: string, but?: FileId): Promise<{ sure: FileId[]; unsure: FileId[] }> {
		const files = this.leftOf(extensionOf(path), but);
		const none = { sure: [], unsure: [] };
		if (!this.ports.hasText(path)) {
			const sized = size < SIZE_SAYS_FROM ? [] : files.flatMap(([fileId, { edited }]) => (edited === size ? [fileId] : []));
			return sized.length ? { ...none, sure: await this.closedOf(sized) } : none;
		}
		const held = files.flatMap(([fileId, { text: was, unread }]) => (was !== undefined || unread ? [{ fileId, was }] : []));
		if (!held.length) return none;
		const closed = new Set(await this.closedOf(held.map(({ fileId }) => fileId)));
		const texts = held.filter(({ fileId }) => closed.has(fileId));
		const is = texts.length ? (text ?? (await this.ports.textOf(path))) : null;
		if (is === null) return { ...none, unsure: texts.map(({ fileId }) => fileId) };

		const said = saidIn(path, is);
		const alike = await this.compare(texts, (was) => was === undefined || alikeTexts(was, said));
		if (!alike) return { ...none, unsure: texts.map(({ fileId }) => fileId) };
		if (!alike.length) return none;
		const common = await this.commonIn(path);
		const unsure = alike.flatMap(({ fileId, was }) => (was === undefined ? [fileId] : []));
		return { sure: alike.flatMap(({ fileId, was }) => (was !== undefined && alikeTexts(withoutDates(was), withoutDates(said), common) ? [fileId] : [])), unsure };
	}

	/**
	 * Those of some texts that are as asked for, with a turn for Obsidian after so much of them (`TURN`).
	 * @returns null: it's too much to compare in one go
	 */
	private async compare<T extends { was?: string }>(texts: readonly T[], isIt: (was: string | undefined) => boolean): Promise<T[] | null> {
		const now = this.ports.now();
		if (now - this.compared.since > GO_MS) this.compared = { since: now, size: 0 };
		const size = this.compared.size + texts.reduce((sum, { was }) => sum + (was?.length ?? 0), 0);
		if (size > COMPARED_MOST) return null;
		this.compared.size = size;
		const found: T[] = [];
		let turn = 0;
		for (const file of texts) {
			if (isIt(file.was)) found.push(file);
			if ((turn += file.was?.length ?? 0) < TURN) continue;
			turn = 0;
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		return found;
	}

	/**
	 * What open files of its kind say, by pairs of words: those of its folder first, then templates, then the newest. Two files that share only
	 * that were made alike.
	 */
	private async commonIn(path: string): Promise<ReadonlySet<string>> {
		const now = this.ports.now();
		const [folder, kind] = [folderOf(path), extensionOf(path)];
		const key = `${folder}/${kind}`;
		if (this.common.key === key && now - this.common.since <= GO_MS) return this.common.pairs;
		const rank = (rec: TreeRecord) => (folderOf(rec.path) === folder ? 0 : /template/i.test(rec.path) ? 1 : 2);
		const files = this.ports.tree
			.all()
			.filter((rec) => extensionOf(rec.path) === kind && !rec.placeholder && !this.went.has(rec.fileId))
			.sort((a, b) => rank(a) - rank(b) || b.mtime - a.mtime)
			.slice(0, COMMON_MOST);
		const closed = new Set(await this.closedOf(files.map((rec) => rec.fileId)));
		const pairs = new Set<string>();
		let size = 0;
		for (const rec of files) {
			const text = closed.has(rec.fileId) || size > COMMON_TEXT ? undefined : await this.keptText(rec);
			if (!text) continue;
			size += text.length;
			for (const pair of neighbours(withoutDates(text))) pairs.add(pair);
		}
		this.common = { key, since: now, pairs };
		return pairs;
	}

	/**
	 * Missing files of its folder and kind, for one that a look at the whole vault found and that is like none: of what has no text to
	 * compare that is all that tells. But not those that are elsewhere by their name or by what they held, nor those that were told of as
	 * deleted: a new one that was told of too is another one.
	 */
	private besides(path: string): FileId[] {
		const [folder, kind] = [folderOf(path), extensionOf(path)];
		if (!this.fresh.paths.has(path) || MEDIA.test(kind)) return [];
		const isIt = ({ rec, text, unread, found }: Went) =>
			rec.kind === 'blob' && !rec.deletedHere && text === undefined && !unread && !found && folderOf(rec.path) === folder && extensionOf(rec.path) === kind && !this.fresh.names.has(nameKey(rec.path));
		return [...this.went.values()].flatMap((went) => (isIt(went) ? [went.rec.fileId] : []));
	}

	/** The server said lately that nobody is kept from it: then nothing follows from its name or its text. */
	private isOpen(fileId: FileId): boolean {
		return this.ports.now() - this.asked.since <= GO_MS && this.asked.closed.get(fileId) === false;
	}

	/**
	 * Of some files, all that may be closed to somebody, as far as that is known.
	 * @param mayAsk - whether the server may be asked for it: once in a while, if it doesn't answer
	 */
	private async mayBeClosed(ids: readonly FileId[], mayAsk: boolean): Promise<FileId[]> {
		try {
			if (mayAsk && this.ports.now() - this.unanswered > GO_MS) return await this.closedOf(ids);
		} catch {
			// RECOVER: no connection, say. An edit goes on without one, and only what may be another file waits for the server then (`over`).
			this.unanswered = this.ports.now();
		}
		return ids.filter((fileId) => !this.isOpen(fileId));
	}

	/** Those of some files that somebody is kept from, or was as they went. The server is asked about each once in a while. */
	async closedOf(ids: readonly FileId[]): Promise<FileId[]> {
		const now = this.ports.now();
		if (now - this.asked.since > GO_MS) this.asked = { since: now, closed: new Map() };
		const { closed } = this.asked;
		const ask = [...new Set(ids)].filter((fileId) => !closed.has(fileId));
		for (let i = 0; i < ask.length; i += LIMITS.closedMost) {
			const some = ask.slice(i, i + LIMITS.closedMost);
			const are = new Set(await orOlder(this.ports.api.closed(some), []));
			for (const fileId of some) closed.set(fileId, are.has(fileId));
		}
		return [...new Set(ids)].filter((fileId) => closed.get(fileId));
	}

	/**
	 * @description The missing files that held what is now in one that is there, or whose text it has with changes made to it. None: whatever is there is an
	 *   edit, and nobody needs to be asked.
	 * @param mayAsk - whether the server may be asked which of them are closed. Else those count that it didn't say of that they're open
	 */
	async elsewhere(rec: TreeRecord, is: Is, mayAsk = false): Promise<FileId[]> {
		if (this.ports.api.forAgent) return [];
		const same = await this.holding(is.hash, is.size, rec.fileId);
		if (same.length) return same;
		const other = await this.closedAsOther(rec, is, mayAsk);
		if (other.length) return other;
		const changed = await this.changedFrom(rec, is, mayAsk);
		return changed.length ? changed : this.backedUpIn(rec, mayAsk);
	}

	/** The closed files of the other kind that hold just what is in this one now, or did lately (`asOther`): a note, for its backup in whatever folder (`a.md.bak`). */
	private async closedAsOther(rec: TreeRecord, { size, text }: Is, mayAsk: boolean): Promise<FileId[]> {
		const others = (await this.asOther(this.ports.placeOf(rec), text === undefined ? size : bytesOf(text), text)).filter((fileId) => fileId !== rec.fileId);
		return others.length ? this.mayBeClosed(others, mayAsk) : [];
	}

	/**
	 * @description The closed files that a note is a backup of by its name (`a.old.md`). What is in it now is the next one's: what others have of it is what it
	 *   held as it was shared, and the server says what becomes of it (`over`). Of any other file it sees that itself, as that one goes up whole.
	 * → KEY: not what is typed in a note, nor what Oxidian writes in one that it keeps beside a PDF while that is open live: neither comes by here.
	 */
	private async backedUpIn(rec: TreeRecord, mayAsk: boolean): Promise<FileId[]> {
		if (rec.kind !== 'note' || (!mayAsk && isCompanion(rec.path))) return [];
		const beside = this.besideIt(rec.path).filter((fileId) => fileId !== rec.fileId);
		return beside.length ? this.mayBeClosed(beside, mayAsk) : [];
	}

	/**
	 * @description Missing files whose text is now in one that is there, with changes made to it: what that one held itself isn't. (Of what has no text, by
	 *   its size.)
	 * → KEY: only of those that may be closed to somebody (`mayBeClosed`), as nothing follows from any other.
	 * @returns all of these, where that is too much to compare
	 */
	private async changedFrom(rec: TreeRecord, { size, text }: Is, mayAsk: boolean): Promise<FileId[]> {
		await this.noteTold();
		const files = this.leftOf(extensionOf(rec.path), rec.fileId);
		if (!files.length) return [];
		if (!this.ports.hasText(rec.path)) return size < SIZE_SAYS_FROM ? [] : this.mayBeClosed(files.flatMap(([fileId, { edited }]) => (edited === size ? [fileId] : [])), mayAsk);
		const [now, own] = [text ?? (await this.ports.textOf(this.ports.placeOf(rec))), await this.keptText(rec)];
		if (now === null) return [];
		const said = saidIn(rec.path, now);
		// (Not by a short beginning alone: what is put over it may begin the same.)
		if (own !== undefined && mostlySame(own, said) && own.length * 2 >= said.length) return [];
		const held = files.flatMap(([fileId, { text: was }]) => (was === undefined ? [] : [{ fileId, was }]));
		const closed = new Set(await this.mayBeClosed(held.map(({ fileId }) => fileId), mayAsk));
		const texts = held.filter(({ fileId }) => closed.has(fileId));
		if (!texts.length) return [];
		// (Files made from one template are all like each other: it's the one that it's most like.)
		const [bare, least] = [withoutDates(said), own === undefined ? 0 : likeness(withoutDates(own), withoutDates(said))];
		const alike = await this.compare(texts, (was = '') => {
			const how = likeness(withoutDates(was), bare);
			return how >= 0.5 && how > least;
		});
		return (alike ?? texts).map(({ fileId }) => fileId);
	}

	/**
	 * @description Whether a file that is there holds now what another one held that is missing: it was put over this one. The server says
	 *   what becomes of it then.
	 * @param rec - the file that was there
	 * @param is - what is there now
	 */
	async over(rec: TreeRecord, is: Is): Promise<OverAnswer['over']> {
		if (this.ports.api.forAgent) return 'edit';
		const { hash, size } = is;
		const held = await this.holding(hash, size, rec.fileId);
		const others = held.length ? [] : await this.closedAsOther(rec, is, true);
		const mayBe = [...held, ...others].slice(0, LIMITS.mayBeMost);
		const isChanged = !mayBe.length && (await this.changedFrom(rec, is, true)).length > 0;
		const alike = isChanged ? (await this.alike(rec.path, size, is.text, rec.fileId)).sure.slice(0, LIMITS.mayBeMost) : mayBe;
		if (!alike.length && !(await this.backedUpIn(rec, true)).length) return 'edit';
		// (Or the file is gone there, which its own look finds.)
		const over = await orOlder(this.ports.api.over(rec.fileId, { hash, size, mayBe, alike }), 'edit');
		// (A program that writes such a backup over somebody else's file does so at each save: that would be one more copy beside it each time.)
		return over === 'beside' && others.length ? 'edit' : over;
	}
}

/** What the server answers, or `otherwise` from one that is from before the question. */
async function orOlder<T>(answer: Promise<T>, otherwise: T): Promise<T> {
	try {
		return await answer;
	} catch (e) {
		if (e instanceof SyncError && (e.code === 'not-found' || e.code === 'bad-request')) return otherwise;
		throw e;
	}
}

/** What a text says: of a canvas what is written on it, as its numbers and the names of its fields are in every other one too. */
function saidIn(path: string, text: string): string {
	if (extensionOf(path) !== 'canvas') return text;
	try {
		const { nodes = [], edges = [] } = JSON.parse(text) as { nodes?: Record<string, unknown>[]; edges?: Record<string, unknown>[] };
		return [...nodes, ...edges].flatMap(({ text, file, url, label }) => [text, file, url, label].filter((said) => typeof said === 'string')).join('\n');
	} catch {
		// RECOVER: it's no canvas that Obsidian could open. Its text says what there is.
		return text;
	}
}

/** Whether so much of a text (`KEPT_SHARE`) is still there in one piece, at its beginning and its end: a quick yes for an edit. */
function mostlySame(was: string, is: string): boolean {
	const most = Math.min(was.length, is.length);
	let [first, last] = [0, 0];
	while (first < most && was.charCodeAt(first) === is.charCodeAt(first)) first++;
	while (last < most - first && was.charCodeAt(was.length - 1 - last) === is.charCodeAt(is.length - 1 - last)) last++;
	return first + last >= was.length * KEPT_SHARE;
}

/** How large a text is on the disk; and what a mark of its byte order adds, which is no part of it. */
const bytesOf = (text: string): number => new TextEncoder().encode(text).length;
const BOM = 3;
/** The size a file was deleted with, when that says that it was written in since it was last synced. */
const editedSize = (rec: TreeRecord, was?: { size: number; mtime: number }): number | undefined =>
	was && !rec.placeholder && (was.size !== rec.size || was.mtime !== rec.mtime) ? was.size : undefined;
/** Whether a file held this, as this device last had it; a stand-in, as the server had it. */
const holds = (rec: TreeRecord, hash: string): boolean => (rec.placeholder?.hash || rec.hash) === hash;
const nameKey = (path: string): string => foldPath(nameOf(path));
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
