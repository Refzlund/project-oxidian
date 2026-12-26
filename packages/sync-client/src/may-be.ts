import { backedUp, extensionOf, foldPath, isCompanion, stemOf } from '@oxidian/paths';
import { LIMITS, SyncError, type CommitOp, type FileId, type OverAnswer } from '@oxidian/protocol';
import type { Api } from './api';
import { textHash } from './context';
import { isCopy, madeFrom, mayBeCopy, saidBy, sharedBy, type Said } from './copied-text';
import { alikeTexts, likeness, nameOf, neighbours, stillHolds, withoutDates } from './missed-moves';
import type { LocalStore, MadeBy } from './ports';
import { asItWent, type TreeRecord, type TreeStore } from './tree';

/** So much of missing files' texts is held against new ones, and so much is compared in one go (`MayBe.alike`), in characters. */
const TEXTS_MOST = 4_000_000;
const COMPARED_MOST = 20_000_000;
/** What is compared within this time is one go: thousands of new notes at a start, but not those of a day. What the server said holds as long. */
const GO_MS = 60_000;
/** After so much of it Obsidian has its turn. */
const TURN = 200_000;
/** The same, in texts that a new one is held against. */
const COMPARED_TURN = 2_000;
/** So many open files are looked at for what files of a kind have in common, and so much of them, in characters. */
const COMMON_MOST = 50;
const COMMON_TEXT = 1_000_000;
/** Of so many folders and kinds that is kept. */
const COMMON_KEPT = 20;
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
/** So many closed files that were written lately have their texts held against a new one; where there are more, those that its name or its folder points to. */
const WRITTEN_MOST = 100;
/** What is told of within so long of a save came with it. */
const WITH_SAVE_MS = 3_000;
/** The times that a file was saved are kept once in so long, and so many of them. */
const SAVES_APART_MS = 1_000;
const SAVES_MOST = 100;
/** As much of a marked file in another one is all of it, but for a line. */
const WHOLE_SHARE = 0.9;
/** After the server gave no list of marks, it's asked for again after so long. */
const MARKS_AGAIN_MS = 10_000;
/** Store key: the files with a mark of their own (ids), as the server said last. */
const MARKS = 'marked-files';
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
	/** The time that the file had with that in it, by the disk; none where that isn't known. */
	mtime?: number;
}

/** What a file with a mark of its own is and says, on the disk and as it was last synced, until something is written in it. */
interface Marked {
	hash: string;
	at: string;
	stat: { size: number; mtime: number } | null;
	/** A new file is held against these; none, where it has no text. */
	texts: Said[];
	isCanvas: boolean;
}

interface MarkedFile {
	rec: TreeRecord;
	is: Marked;
}

/** What is in a file now. (Its text, where that was read already.) */
interface Is {
	hash: string;
	size: number;
	text?: string;
	/** Another program put just this there, and something may have been written in it since: the time that the file had by the disk then. */
	putAt?: number;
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
	/** The hash that it would have with a text in it. */
	hashOfText(text: string): Promise<string>;
	/** Null: nothing is there, or it can't be looked at. */
	statOf(path: string): Promise<{ size: number; mtime: number } | null>;
	/**
	 * Who made a new file, or wrote last in one that is known: this app, for the person, a plugin or sync, or another program. Null: that isn't known.
	 * @param mtime - when something was last written in a known one, by the disk
	 */
	madeBy(path: string, mtime?: number): MadeBy | null;
	/** The first bytes of a file on the disk, which say of most kinds what it is; null: it can't be read. */
	headOf(path: string): Promise<string | null>;
	now(): number;
}

/** What goes along with a new file, in its operation. */
type Word = Pick<Extract<CommitOp, { op: 'put' }>, 'mayBe' | 'alike' | 'stays' | 'mayBeMore' | 'copyOf'>;

/** A file on the disk that may be a copy: a new one, or one that is known and was written over. */
interface Copy extends Is {
	path: string;
	/** The known one. */
	over?: TreeRecord;
	/** What it says, once it was read for that. */
	said?: Said;
}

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
 * → KEY: so does an earlier version of a closed file that a program left under another name as it saved it, each time a new one, say. Nothing may have told
 *   that the file was gone for a moment, and what was in it may never have been synced (`versionOf`).
 * → KEY: and so does a copy that another program makes of a file with a mark of its own, whatever its name and its folder (`copyOfMarked`). What is copied in
 *   the app itself is a copy like any other.
 * → KEY: the same goes for both of these where the program writes one over a file that is there: others may have that one (`copiedOver`).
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
	/** What open files have in common (`commonIn`), by their folder and kind. */
	private readonly common = new Map<string, { since: number; pairs: ReadonlySet<string> }>();
	/** The files that were at their place since something last changed on the disk: thousands of one name aren't asked for with each new one. */
	private readonly there = new Set<string>();
	/** Those of them that hold what they did as they were last synced. */
	private readonly asSynced = new Set<string>();
	/** What is there of files that were written lately, as long as nothing changes on the disk. */
	private readonly thereNow = new Map<FileId, { mtime?: number; isSynced: boolean }>();
	/** The files whose delete was told of just now (`MayBePorts.told`). */
	private told = new Map<FileId, Went>();
	/** Closed files that a look at the whole vault found with something else in their place, with what they held as they were last synced. */
	private replacedUnseen = new Map<FileId, Went>();
	/** Files that held something until something else was put in their place, by the hash of that, and since when. */
	private readonly former = new Map<string, Map<FileId, number>>();
	/**
	 * What files held before their last edits, by its hash, for `asOther` alone: whatever is a copy of that as another kind of file is what a program made of
	 * it. (Among files of one kind a copy of what one was is a copy.) Kept in the store, as an edit may be all that is done before Obsidian ends.
	 */
	private readonly earlier = new Map<string, Map<FileId, number>>();
	/** The same by file, as the store has it; null as long as that wasn't read. */
	private edits: Promise<Map<FileId, Earlier[]>> | null = null;
	/** The files that something was written in lately, and when that was heard of: what is new may be an earlier version of one. */
	private readonly written = new Map<FileId, number>();
	/** Each time that was, or nearly (`SAVES_APART_MS`), and when new files were first told of: a version that a program keeps comes with the save. */
	private readonly saves = new Map<FileId, number[]>();
	private readonly toldNew = new Map<string, number>();
	/** How large files were with any of these in them, and those that went: see `asOther`. */
	private readonly formerSizes = new Set<number>();
	/** The contents (hashes) that new files were asked about, and when: one may be on its way, or wait to be shared, that holds what another one did. */
	private readonly asNew = new Map<string, number>();
	/** Of notes, what the server is still to be told of that, by the store's keys. What is there from before a start is read once (`owed`). */
	private readonly untold = new Map<string, Replaced>();
	private reading: Promise<void> | null = null;
	/** Telling it failed since the last look at the whole vault: it's tried again with the next one. */
	private isUnheard = false;
	/** The new files that a look at the whole vault found, and their names; when it was, and the look before it. */
	private fresh = { paths: new Set<string>(), names: new Set<string>(), at: -Infinity, before: -Infinity };

	constructor(private readonly ports: MayBePorts) {}

	/** The files with a mark of their own (ids), as the server said (null: never yet), and what those say. */
	private marks: { since: number; ids: readonly FileId[] | null; failed?: { at: number; error: SyncError } } = { since: -Infinity, ids: null };
	private readonly marked = new Map<FileId, Marked>();
	/** How often this device set one or took one off. */
	private markings = 0;
	/** The names that files here left by a rename, which of them, and when. */
	private readonly leftNames = new Map<string, { fileId: FileId; at: number }>();

	/** A file here got another name, by the person or a plugin: what comes at the one it had may be made from it. */
	renamed(rec: TreeRecord, from: string): void {
		const now = this.ports.now();
		for (const [path, { at }] of this.leftNames) if (now - at >= WENT_MS) this.leftNames.delete(path);
		this.leftNames.set(from, { fileId: rec.fileId, at: now });
	}

	/** Something may have been written in a known file. */
	writes(rec: TreeRecord): void {
		const [now, { fileId }] = [this.ports.now(), rec];
		this.thereNow.delete(fileId);
		this.written.delete(fileId);
		this.written.set(fileId, now);
		this.marked.delete(fileId);
		const saves = this.saves.get(fileId) ?? [];
		if (now - (saves.at(-1) ?? -Infinity) >= SAVES_APART_MS) this.saves.set(fileId, [...saves.slice(1 - SAVES_MOST), now]);
	}

	/** A new file was told of. @param from - the name it was told of by, if it has another one now */
	isNew(path: string, from = path): void {
		const now = this.ports.now();
		for (const [other, at] of this.toldNew) {
			if (now - at < WENT_MS) break;
			this.toldNew.delete(other);
		}
		if (from !== path || !this.toldNew.has(path)) this.toldNew.set(path, this.toldNew.get(from) ?? now);
	}

	/** This person marked something here, or took its mark off: the server is asked anew. */
	marksChanged(): void {
		this.marks.since = -Infinity;
		this.markings++;
	}

	/** Something changed on the disk: what was there may not be. */
	changed(): void {
		this.there.clear();
		this.asSynced.clear();
		this.thereNow.clear();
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
		for (const [fileId, at] of this.written) {
			if (now - at < WENT_MS) continue;
			this.written.delete(fileId);
			this.saves.delete(fileId);
		}
		this.marked.clear();
		for (const rec of changed) this.writes(rec);
		this.went = new Map([...this.went].filter(([, { until }]) => until !== null && until > now));
		this.read = [...this.went.values()].reduce((sum, { text }) => sum + (text?.length ?? 0), 0);
		this.fresh = { paths: new Set(fresh), names: new Set(fresh.map(nameKey)), at: now, before: this.fresh.at };
		this.asked = { since: now, closed: new Map() };
		this.common.clear();
		try {
			if (recs.length + mayHaveLeft.length && fresh.length) await this.closedOf([...recs, ...mayHaveLeft].map((rec) => rec.fileId));
		} catch {
			// RECOVER: their texts are all read then, and it's asked again with the new file, which doesn't go up without the answer.
		}
		await this.note(recs, null);
		for (const known of [this.former, this.earlier]) for (const [hash, files] of known) if ([...files.values()].every((since) => now - since > WENT_MS)) known.delete(hash);
		await this.forgetEdits(now);
		for (const [hash, since] of this.asNew) if (now - since > GO_MS) this.asNew.delete(hash);
		this.replacedUnseen = new Map();
		for (const rec of mayHaveLeft) {
			if (this.isOpen(rec.fileId) || this.read > TEXTS_MOST) continue;
			const text = await this.keptText(rec);
			this.read += text?.length ?? 0;
			if (text?.trim() && !(await this.stillHas(rec, await this.ports.textOf(this.ports.placeOf(rec)), text))) this.replacedUnseen.set(rec.fileId, { rec, text, until: null });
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

	/** Whether what a file held is in it still, by its texts. */
	isStillIn(path: string, before: string, now: string): boolean {
		const [was, is] = [saidIn(path, before), saidIn(path, now)];
		return mostlySame(was, is) || stillHolds(was, is, KEPT_SHARE);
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
		await this.edited(rec, [{ hash: rec.hash, size: rec.size, mtime: timeOf(rec) }]);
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
		await this.edited(rec, [...hashes].map((hash) => (hash === rec.hash ? { hash, size: rec.size, mtime: timeOf(rec) } : { hash, size: bytesOf(was) })));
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
	private async edited(rec: TreeRecord, held: readonly Omit<Earlier, 'at'>[]): Promise<void> {
		const [now, { fileId }] = [this.ports.now(), rec];
		this.writes(rec);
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
				for (const { hash, size, at } of held) {
					if (!this.earlier.get(hash)?.has(fileId)) this.isEarlier(fileId, hash, size, at);
					this.written.set(fileId, Math.max(at, this.written.get(fileId) ?? 0));
				}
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

	/** @param file - a new file's content: a note's by its text. `putAt`: as in `Is` */
	async of(path: string, file: ({ hash: string; size: number } | { text: string }) & { putAt?: number }): Promise<Word> {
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
		const versions = await this.copiesOf({ path, hash, size, text, putAt: file.putAt });
		const alike = [...new Set([...versions, ...other, ...(sure.length && !(await this.isBackAt(path, size, sure, text)) ? sure : [])])].slice(0, LIMITS.mayBeMost);
		const stays = await this.staying(versions);
		const how = { ...(alike.length ? { alike } : {}), ...(stays.length ? { stays: stays.slice(0, LIMITS.mayBeMost) } : {}), ...word };
		const like = new Set([...versions, ...other, ...(await this.named(path)), ...(isCompanion(path) ? [] : this.besideIt(path)), ...sure, ...unsure]);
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
		const ids = new Set<FileId>();
		for (const hash of isNote ? await this.wholeWith(path, held) : [await textHash(held)]) {
			for (const { fileId } of this.ports.tree.holding(hash)) ids.add(fileId);
			for (const { rec } of this.went.values()) if (holds(rec, hash)) ids.add(rec.fileId);
			for (const known of [this.former, this.earlier]) for (const [fileId, since] of known.get(hash) ?? []) if (this.ports.now() - since < WENT_MS) ids.add(fileId);
		}
		for (const fileId of open) if ((await this.ports.openText(fileId)) === held) ids.add(fileId);
		return [...ids];
	}

	/**
	 * The hashes that a file kept whole may have with a text in it: with the mark that it may start with, and without, as the text doesn't say.
	 * → KEY: of the text that is asked about, never of what is on the disk: something may have been written there since it was asked (`Ctx.inQuestion`).
	 */
	private async wholeWith(path: string, text: string): Promise<string[]> {
		const hashes = [await this.ports.hashOfText(text), await this.ports.hashOfText(`\uFEFF${text}`)];
		// (What is no text on the disk isn't the same any more once it was read as one.)
		return text.includes('\uFFFD') ? [...hashes, await this.ports.hashOf(path)] : hashes;
	}

	/** The files that one on the disk is a copy of, or an earlier version, and that others aren't to see for it (`copyOfMarked`, `versionOf`). */
	private async copiesOf(file: Copy, mayAsk = true): Promise<FileId[]> {
		const copied = await this.copyOfMarked(file, mayAsk);
		return copied.length ? copied : this.versionOf(file, mayAsk);
	}

	/**
	 * @description The same for a known file that another program wrote over: whoever has it is to have nothing of those. The file goes on without them then, as
	 *   the new one that it is (`putOver`).
	 * → KEY: not what is written in it in this app, by the person or a plugin, whatever that is. (Put there before that, it's still another program's: `putAt`.)
	 */
	private async copiedOver(rec: TreeRecord, is: Is, mayAsk: boolean): Promise<FileId[]> {
		const path = this.ports.placeOf(rec);
		const isAnothers = is.putAt !== undefined || this.ports.madeBy(path, (await this.ports.statOf(path))?.mtime ?? 0) === 'another';
		return isAnothers ? this.copiesOf({ ...is, path, over: rec }, mayAsk) : [];
	}

	/**
	 * @description The closed files that a new one is an earlier version of: a program that saves may give the old file another name, a new one each time, and
	 *   write the new one where it was. It's one with just what the file held once, and the time it had with that. Or, as not every version was synced, with
	 *   most of the text that it has now or was last synced with (`isUnsynced` for what has no text).
	 * → KEY: only of a file that was written lately, or isn't as it was last synced. And what isn't older than that file is no earlier version of it: a new
	 *   note made from the same template, say.
	 * → KEY: what holds what the file did, but has a time of its own, is a copy like any other. So is what was made in this app.
	 * → KEY: of a known file that was written over, the server is asked only which of those are closed that it's found to be one of: most of what programs write
	 *   are edits of files that nobody is kept from.
	 */
	private async versionOf(file: Copy, mayAsk: boolean): Promise<FileId[]> {
		const { path, hash, size, over, putAt } = file;
		if (!over && putAt === undefined && this.ports.madeBy(path) === 'here') return [];
		const edits = await this.known();
		const now = this.ports.now();
		const lately = [...this.written].flatMap(([fileId, at]) => (now - at < WENT_MS && fileId !== over?.fileId && !this.isOpen(fileId) ? [fileId] : []));
		const closedOnes = (ids: FileId[]) => (over && ids.length ? this.mayBeClosed(ids, mayAsk) : ids);
		const stat = lately.length && size >= SIZE_SAYS_FROM ? await this.ports.statOf(path) : null;
		if (!stat) return [];
		const is = { size: stat.size, mtime: putAt ?? stat.mtime };

		const isNear = (rec: TreeRecord) => folderOf(rec.path) === folderOf(path) || hasNameOf(nameKey(path), stemOf(nameKey(rec.path)));
		const recs = (over ? lately : await this.closedOf(lately)).flatMap((fileId) => this.ports.tree.byFile(fileId) ?? []);
		// (A program may write thousands: then those that held just this, and some that it's near.)
		const some = recs.length <= WRITTEN_MOST ? recs : [...recs.filter((rec) => holds(rec, hash) || this.earlier.get(hash)?.has(rec.fileId)), ...recs.filter(isNear).slice(0, WRITTEN_MOST)];
		const files: { rec: TreeRecord; held: Earlier[] }[] = [];
		for (const rec of new Set(some)) {
			const { fileId } = rec;
			if (rec.placeholder) continue;
			const there = await this.isThere(rec);
			// (As it was last synced, and nothing before that is known: it was put back.)
			const { isSynced } = there;
			const held = [...(isSynced ? [] : [{ hash: rec.hash, size: rec.size, mtime: timeOf(rec), at: now }]), ...(edits.get(fileId) ?? []).filter(({ hash, at }) => now - at < WENT_MS && !(isSynced && hash === rec.hash))];
			// (Of one that is gone for a moment, there is only when it was last heard of.)
			if (held.length && is.mtime < (there.mtime ?? this.written.get(fileId) ?? now)) files.push({ rec, held });
		}
		const left = files.filter(({ held }) => held.some((was) => was.hash === hash && (was.mtime === undefined || was.mtime === is.mtime)));
		if (left.length) return closedOnes(left.map(({ rec }) => rec.fileId));
		// (Another file's content, or a copy of what one held.)
		if (!files.length || this.ports.tree.holding(hash).length || this.earlier.has(hash)) return [];
		const found: FileId[] = [];
		for (const { rec, held } of files) if (!this.ports.hasText(rec.path) && (await this.isUnsynced(file, is, rec, held))) found.push(rec.fileId);
		return closedOnes([...found, ...(await this.likeThese(file, await this.markedAre(files.map(({ rec }) => rec))))]);
	}

	/** What is at the place of a file by now: asked for with each new file, of all that were written lately. */
	private async isThere(rec: TreeRecord): Promise<{ mtime?: number; isSynced: boolean }> {
		const known = this.thereNow.get(rec.fileId);
		if (known) return known;
		const stat = await this.ports.statOf(this.ports.placeOf(rec));
		const is = { mtime: stat?.mtime, isSynced: !!stat && (await this.ports.isAsSynced(rec)) };
		this.thereNow.set(rec.fileId, is);
		return is;
	}

	/**
	 * Whether a file without a text is a version of another one that was never synced: it begins with the same bytes, and its time is between those that the
	 * other one had before and has now. All files of a kind begin alike, though, and a folder may have many of them.
	 * → KEY: so a new one has the other's name in its own, or came with a save of it. And one that was there has the name, and held just what the other one did:
	 *   two that were made empty did that too.
	 */
	private async isUnsynced({ path, over }: Copy, is: { size: number; mtime: number }, rec: TreeRecord, held: readonly Earlier[]): Promise<boolean> {
		if (is.size < SIZE_SAYS_FROM || is.mtime < Math.min(...held.map(({ mtime }) => mtime ?? 0))) return false;
		const isNamed = hasNameOf(nameKey(path), stemOf(nameKey(rec.path)));
		const isOne = over ? isNamed && (over.hash === rec.hash || held.some(({ hash }) => hash === over.hash)) : isNamed || this.cameWithSave(path, rec);
		return isOne && this.isSameKind(path, this.ports.placeOf(rec));
	}

	/** Whether a new file was told of within seconds of a save of another one; or, where nothing told of it, the look that found it in the same folder found that one saved. */
	private cameWithSave(path: string, of: TreeRecord): boolean {
		const [told, saves] = [this.toldNew.get(path), this.saves.get(of.fileId) ?? []];
		if (told !== undefined) return saves.some((at) => Math.abs(at - told) <= WITH_SAVE_MS);
		return this.fresh.paths.has(path) && folderOf(path) === folderOf(of.path) && saves.some((at) => at > this.fresh.before);
	}

	/**
	 * @description The files with a mark of their own that one on the disk is a copy of, made by another program: it holds what one does, or did within the hour,
	 *   or most of its text. And the one that had this very name until it got another one here, whoever made this one: a plugin may rename a file, and write the
	 *   next one where it was.
	 * → KEY: by what is in it alone. Neither that a program made it, nor its name or its folder, says that it's a copy.
	 * → KEY: only of files that are marked themselves. Out of a folder that is, a copy is a way to share it.
	 */
	private async copyOfMarked(file: Copy, mayAsk: boolean): Promise<FileId[]> {
		const { path, hash, over, putAt, text } = file;
		const left = over ? undefined : this.leftNames.get(path);
		const was = left && this.ports.now() - left.at < WENT_MS ? await this.closedOf([left.fileId]) : [];
		const marked = over || putAt !== undefined || this.ports.madeBy(path) === 'another' ? await this.withMark(hash, mayAsk) : [];
		// (Nobody sees one that is marked itself.)
		if (over && marked.includes(over.fileId)) return [];
		const recs = [...new Set([...was, ...marked])].flatMap((fileId) => this.ports.tree.byFile(fileId) ?? []);
		if (!recs.length) return [];

		const all = await this.markedAre(recs);
		// (A program may empty a file for a moment, or leave a title. Whatever else holds just that says nothing.)
		const same = over && file.size < SIZE_SAYS_FROM ? [] : await this.holdingNow(all, path, hash, text);
		if (same.length) return same;
		// (Without a text its name says it, where it's the same kind of file: but not of one that this person or a plugin puts there.)
		const found: FileId[] = [];
		if (this.ports.madeBy(path) !== 'here') for (const rec of recs) if (was.includes(rec.fileId) && !rec.placeholder && !this.ports.hasText(rec.path) && (await this.isSameKind(path, this.ports.placeOf(rec)))) found.push(rec.fileId);
		return [...found, ...(await this.likeThese(file, all))];
	}

	/** Whether two files on the disk begin with the same bytes. */
	private async isSameKind(path: string, other: string): Promise<boolean> {
		const first = await this.ports.headOf(path);
		return !!first && first === (await this.ports.headOf(other));
	}

	/**
	 * @description Those of some files that have most of a file's text, or the other way round (`isCopy`). Not what open files of its kind and folder say, nor
	 *   what several of these were made from (`madeFrom`).
	 * → KEY: where it was written over one that others have, what that held says nothing either. And it's one of these only where most of it is new and they say
	 *   more of it than that did, or all of one is in it: two files may share much, and something new be written in both.
	 * → KEY: so where nobody knows here what that held, as of a workbook or a long text, it's none by what it says: only by being just the same (`holdingNow`).
	 */
	private async likeThese(file: Copy, files: readonly MarkedFile[]): Promise<FileId[]> {
		const { path, over } = file;
		const inText = files.filter(({ is, rec }) => is.texts.length && !rec.placeholder);
		const own = over && inText.length ? await this.keptText(over) : undefined;
		if (over && own === undefined) return [];
		if (inText.length) file.text ??= (await this.ports.textOf(path)) ?? undefined;
		const now = file.text;
		if (!inText.length || now === undefined) return [];
		// (A canvas says something else than its file does.)
		const [plain, drawn] = [(file.said ??= saidBy(now)), inText.some(({ is }) => is.isCanvas) ? saidBy(saidIn('.canvas', now)) : null];
		const like: { fileId: FileId; was: Said; is: Said }[] = [];
		const others: Said[] = [];
		let turn = 0;
		for (const {
			rec,
			is: { texts, isCanvas }
		} of inText) {
			const is = drawn && isCanvas ? drawn : plain;
			others.push(texts[0]);
			// (At a glance first: a program may make thousands of files.)
			for (const was of texts) {
				if (mayBeCopy(was, is)) like.push({ fileId: rec.fileId, was, is });
				if (++turn < COMPARED_TURN) continue;
				turn = 0;
				await new Promise((resolve) => setTimeout(resolve, 0));
			}
		}
		if (!like.length) return [];
		const had = own === undefined ? null : saidBy(own);
		const open = await this.commonIn(path);
		const known = new Map([plain, ...(drawn ? [drawn] : [])].map((is) => [is, new Set([...open, ...madeFrom(is, others), ...(had?.parts ?? [])])]));
		const isIt = ({ was, is }: (typeof like)[number]) => isCopy(was, is, known.get(is)) && (!had || saysMore(was, is, had));
		return [...new Set(like.filter(isIt).map(({ fileId }) => fileId))];
	}

	/** Those of some files that hold just what a new one does: as they were last synced, within the hour, or on the disk by now. @param text - the new one's, if it has one */
	private async holdingNow(files: readonly MarkedFile[], path: string, hash: string, text?: string): Promise<FileId[]> {
		const edits = await this.known();
		const now = this.ports.now();
		const sizes = text === undefined ? [(await this.ports.statOf(path))?.size] : [bytesOf(text), bytesOf(text) + BOM];
		let its: string[] | null = null;
		const isThere = async ({ rec, is: { stat } }: MarkedFile) => {
			if (!stat || rec.placeholder || !sizes.includes(stat.size)) return false;
			its ??= text === undefined ? [await this.ports.hashOf(path)] : await this.wholeWith(path, text);
			return its.includes(await this.ports.hashOf(this.ports.placeOf(rec)));
		};
		const same: FileId[] = [];
		for (const file of files) {
			const { fileId } = file.rec;
			const isHeld = holds(file.rec, hash) || edits.get(fileId)?.some((was) => was.hash === hash && now - was.at < WENT_MS);
			if (isHeld || (await isThere(file))) same.push(fileId);
		}
		return same;
	}

	/** What each of some files says now, and what it was last synced with: read once, until something is written in it. */
	private async markedAre(recs: readonly TreeRecord[]): Promise<MarkedFile[]> {
		const files: MarkedFile[] = [];
		for (const rec of recs) {
			const at = this.ports.placeOf(rec);
			const known = this.marked.get(rec.fileId);
			// (There may be hundreds, and thousands of new files: nothing is waited for that is known.)
			files.push({ rec, is: known?.at === at && known.hash === rec.hash ? known : await this.markedIs(rec, at) });
		}
		return files;
	}

	private async markedIs(rec: TreeRecord, at: string): Promise<Marked> {
		const stat = await this.ports.statOf(at);
		const held = this.ports.hasText(rec.path) ? [stat ? await this.ports.textOf(at) : null, await this.keptText(rec)] : [];
		const texts = [...new Set(held.flatMap((text) => (text?.trim() ? [saidIn(rec.path, text)] : [])))].map(saidBy);
		const is: Marked = { hash: rec.hash, at, stat, texts, isCanvas: extensionOf(rec.path) === 'canvas' };
		this.marked.set(rec.fileId, is);
		return is;
	}

	/**
	 * @description The files with a mark of their own. The server is asked once in a while, and only as another program makes files or writes them.
	 * → KEY: without a connection a new file waits for it anyway, and so it does where it was never answered yet. Where that one answer fails alone later on,
	 *   nothing is held up for it: those count that had a mark by
	 *   the last answer, and closed files that were written lately or hold just the same. A copy of one of those waits to be shared then, as its person is told.
	 * @param hash - what the file holds that this is asked for
	 * @param mayAsk - else the last answer is enough, however old: an edit doesn't wait for one
	 */
	private async withMark(hash: string, mayAsk: boolean): Promise<readonly FileId[]> {
		const now = this.ports.now();
		// RECOVER: a store that can't be read says nothing, and the server is asked.
		this.marks.ids ??= (await this.ports.store.get<FileId[]>(MARKS).catch(() => undefined)) ?? null;
		if (now - this.marks.since <= GO_MS || (!mayAsk && (this.marks.ids || now - this.unanswered <= GO_MS))) return this.marks.ids ?? [];
		const changes = this.markings;
		const { failed } = this.marks;
		if (failed && now - failed.at < MARKS_AGAIN_MS) {
			if (mayAsk && !this.marks.ids) throw failed.error;
			return this.insteadOfMarks(hash, mayAsk);
		}
		try {
			const settings = await orOlder(this.ports.api.pathSettings(), []);
			const ids = settings.flatMap(({ kind, target, level }) => (kind === 'file' && level === 'hidden' ? [target] : []));
			// RECOVER: a store that is full doesn't take them. They're known here as long as Obsidian is open.
			if (ids.join() !== this.marks.ids?.join()) await this.ports.store.set(MARKS, ids).catch(() => undefined);
			// (Marked while the server was answering: it may not have said that yet.)
			this.marks = { since: changes === this.markings ? now : -Infinity, ids };
		} catch (e) {
			const isPageAlone = e instanceof SyncError && (e.code === 'server-error' || e.code === 'rate-limited' || e.code === 'forbidden');
			if (isPageAlone) this.marks.failed = { at: now, error: e };
			if (mayAsk && !(isPageAlone && this.marks.ids)) throw e;
			// RECOVER: see above. It's asked again soon.
			if (!isPageAlone) this.unanswered = now;
			return this.insteadOfMarks(hash, mayAsk);
		}
		return this.marks.ids!;
	}

	/** Where the server doesn't say which files are marked: those that were, and closed ones that were written lately or hold just this. */
	private async insteadOfMarks(hash: string, mayAsk: boolean): Promise<readonly FileId[]> {
		const known = this.marks.ids ?? [];
		if (!mayAsk) return known;
		const same = this.ports.tree.holding(hash).slice(0, COPIES_MOST);
		return [...known, ...(await this.closedOf([...this.written.keys(), ...same.map(({ fileId }) => fileId)].filter((fileId) => !known.includes(fileId))))];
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
		return [...this.went, ...this.told, ...this.replacedUnseen].filter(([fileId, { rec }]) => fileId !== but && extensionOf(rec.path) === kind);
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
		const known = this.common.get(key);
		if (known && now - known.since <= GO_MS) return known.pairs;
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
			for (const pair of [...neighbours(withoutDates(text)), ...saidBy(text).parts]) pairs.add(pair);
		}
		this.common.delete(key);
		this.common.set(key, { since: now, pairs });
		for (const [oldest] of this.common) if (this.common.size > COMMON_KEPT) this.common.delete(oldest);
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
		if (changed.length) return changed;
		const backed = await this.backedUpIn(rec, mayAsk);
		return backed.length ? backed : this.copiedOver(rec, is, mayAsk);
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
	 * @description Whether a file that is there holds now what another one held that is missing: it was put over this one. Or a copy of one that others aren't to
	 *   see it for (`copiedOver`). The server says what becomes of it then.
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
		const [moved, copied] = [isChanged ? (await this.alike(rec.path, size, is.text, rec.fileId)).sure : mayBe, await this.copiedOver(rec, is, true)];
		const alike = [...new Set([...copied, ...moved])].slice(0, LIMITS.mayBeMost);
		// (What others have of it is no more what files here have in common.)
		if (copied.length) this.common.clear();
		if (!alike.length && !(await this.backedUpIn(rec, true)).length) return 'edit';
		// (Or the file is gone there, which its own look finds.)
		const over = await orOlder(this.ports.api.over(rec.fileId, { hash, size, mayBe, alike }), 'edit');
		// (A program that writes such a backup over somebody else's file does so at each save: that would be one more copy beside it each time. The server takes
		// none under a backup's name.)
		return over === 'beside' && others.length && this.besideIt(rec.path).length ? 'edit' : over;
	}

	/** Whether one of some files holds just what is at a path, on the disk by now. */
	async holdsJust(ids: readonly FileId[], path: string): Promise<boolean> {
		const is = await this.ports.statOf(path);
		for (const rec of ids.flatMap((fileId) => this.ports.tree.byFile(fileId) ?? [])) {
			const at = this.ports.placeOf(rec);
			if (is && !rec.placeholder && (await this.ports.statOf(at))?.size === is.size && (await this.ports.hashOf(at)) === (await this.ports.hashOf(path))) return true;
		}
		return false;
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

/**
 * Whether a file says more of what is in another one now than that one itself did, where most of that is new; or all of it is in there.
 * → KEY: a marked one may have all that a shared one has, as a year has its months. What a program adds to both is an edit of each.
 */
function saysMore(was: Said, is: Said, had: Said): boolean {
	const before = sharedBy(is.parts, had.parts);
	return (before * 2 < is.parts.size && sharedBy(is.parts, was.parts) > before) || sharedBy(was.parts, is.parts) >= was.parts.size * WHOLE_SHARE;
}

/** Whether a file's name has another one's in it (without its ending): a short one only as a word of its own. */
function hasNameOf(name: string, stem: string): boolean {
	const own = stemOf(name);
	return stem.length > 3 ? own.includes(stem) : own.split(/[^\p{L}\p{N}]+/u).includes(stem);
}

/** The time a file had on the disk as it was last synced; undefined: that isn't known. */
const timeOf = ({ mtime }: TreeRecord): number | undefined => (mtime > 0 ? mtime : undefined);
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
