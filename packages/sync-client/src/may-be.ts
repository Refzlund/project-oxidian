import { extensionOf, foldPath } from '@oxidian/paths';
import { LIMITS, SyncError, type CommitOp, type FileId, type OverAnswer } from '@oxidian/protocol';
import type { Api } from './api';
import { textHash } from './context';
import { alikeTexts, nameOf, neighbours, withoutDates } from './missed-moves';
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
	/** Null: until the next look at the whole vault. */
	until: number | null;
}

/** What `MayBe` asks of its engine. */
export interface MayBePorts {
	store: LocalStore;
	tree: TreeStore;
	api: Api;
	/** Whether a known file isn't at its place on the disk. */
	isMissing(rec: TreeRecord): Promise<boolean>;
	/** The notes that are open live, or were as their files went. What was written in them since isn't in their records. */
	openNotes(): TreeRecord[];
	/** What one of them holds now. */
	openText(fileId: FileId): Promise<string>;
	/** Whether a file holds text, as a note or a table does. */
	hasText(path: string): boolean;
	/** What one on the disk holds; null: too much, or it can't be read. */
	textOf(path: string): Promise<string | null>;
	now(): number;
}

/** What goes along with a new file, in its operation. */
type Word = Pick<Extract<CommitOp, { op: 'put' }>, 'mayBe' | 'mayBeMore' | 'copyOf'>;

/**
 * Which files that are missing on this device a new one may be: the one thing the server can't know (left-closed.ts there, which decides
 * what follows). Every new content that goes up passes here, as a new file (`of`) or over one that is there (`over`).
 *
 * → KEY: asked of the disk at that moment, whatever told of the file, and in whatever order. A new one that is told of before the old one
 *   is deleted, by another program, is known again by that alone.
 * → KEY: only what is said of a closed file has anything follow. So where there is much to look at, the server is asked first which of it is
 *   closed (`closedOf`), and only that is looked at. What is still too much to say, or to compare, is said to be more: never none.
 * → NOTE: what surely is the same file was told as a move before, if a whole look at the vault came first (moved-unseen.ts).
 */
export class MayBe {
	private went = new Map<FileId, Went>();
	/** How much of texts `went` holds. */
	private read = 0;
	private compared = { since: 0, size: 0 };
	/** Which files are closed to somebody, as the server said. */
	private asked = { since: 0, closed: new Map<FileId, boolean>() };
	/** What open files have in common (`commonIn`), for the folder and the kind of file it was last asked for. */
	private common = { key: '', since: 0, pairs: new Set<string>() };
	/** The files that were at their place since something last changed on the disk: thousands of one name aren't asked for with each new one. */
	private readonly there = new Set<string>();
	/** The new files that a look at the whole vault found, and their names. */
	private fresh = { paths: new Set<string>(), names: new Set<string>() };

	constructor(private readonly ports: MayBePorts) {}

	/** Something changed on the disk: what was there may not be. */
	changed(): void {
		this.there.clear();
	}

	/**
	 * The files that are missing now, as a look at the whole vault found.
	 * @param fresh - the paths of the new ones it found
	 */
	async missing(recs: readonly TreeRecord[], fresh: readonly string[]): Promise<void> {
		const now = this.ports.now();
		this.changed();
		this.went = new Map([...this.went].filter(([, { until }]) => until !== null && until > now));
		this.read = [...this.went.values()].reduce((sum, { text }) => sum + (text?.length ?? 0), 0);
		this.fresh = { paths: new Set(fresh), names: new Set(fresh.map(nameKey)) };
		this.asked = { since: now, closed: new Map() };
		this.common.key = '';
		try {
			if (recs.length && fresh.length) await this.closedOf(recs.map((rec) => rec.fileId));
		} catch {
			// RECOVER: their texts are all read then, and it's asked again with the new file, which doesn't go up without the answer.
		}
		await this.note(recs, null);
	}

	/** Files that are missing as something is about to have their place, or as they are deleted: they count for a while from now on. */
	async more(recs: readonly TreeRecord[]): Promise<void> {
		await this.note(recs, this.ports.now() + WENT_MS);
	}

	private async note(recs: readonly TreeRecord[], until: number | null): Promise<void> {
		for (const rec of recs) {
			const had = this.went.get(rec.fileId);
			const file: Went = { ...had, rec, until: until ?? had?.until ?? null };
			this.went.set(rec.fileId, file);
			const wants = !rec.placeholder && file.text === undefined && this.ports.hasText(rec.path) && !this.isOpen(rec.fileId);
			if (!wants) continue;
			const text = this.read > TEXTS_MOST ? undefined : await this.keptText(rec);
			file.unread = text === undefined;
			file.text = text?.trim() ? text : undefined;
			this.read += file.text?.length ?? 0;
		}
	}

	/** What a file held as it was last synced; undefined: that isn't kept, as it's large. */
	private async keptText(rec: TreeRecord): Promise<string | undefined> {
		const text = await this.ports.store.get<string>(`${rec.kind === 'note' ? 'text' : 'base'}:${rec.fileId}`);
		return text === undefined ? undefined : saidIn(rec.path, text);
	}

	/** @param file - a new file's content: a note's by its text */
	async of(path: string, file: { hash: string; size: number } | { text: string }): Promise<Word> {
		if (this.ports.api.forAgent) return {};
		const text = 'text' in file ? file.text : undefined;
		const { hash, size } = 'text' in file ? { hash: await textHash(file.text), size: file.text.length } : file;
		if (!size) return { mayBe: [] };
		const same = await this.holding(hash, size);
		for (const fileId of same) {
			const went = this.went.get(fileId);
			if (went) went.found = true;
		}
		// (Of so many that hold the same, some say it for all.)
		if (same.length) return { mayBe: same.slice(0, LIMITS.mayBeMost) };

		const copies = size < SAYS_FROM ? [] : this.ports.tree.holding(hash).slice(0, COPIES_MOST);
		const word = copies.length ? { copyOf: copies.map((rec) => rec.fileId) } : {};
		const like = new Set([...(await this.named(path)), ...(await this.alike(path, text))]);
		const all = [...(like.size ? like : this.besides(path))];
		if (all.length <= LIMITS.mayBeMost) return { mayBe: all, ...word };
		const closed = await this.closedOf(all);
		return { mayBe: closed.slice(0, LIMITS.mayBeMost), ...(closed.length > LIMITS.mayBeMost ? { mayBeMore: true } : {}), ...word };
	}

	/** Missing files that held just this. */
	private async holding(hash: string, size: number, but?: FileId): Promise<FileId[]> {
		if (size < SAYS_FROM) return [];
		const went = [...this.went.values()].flatMap(({ rec }) => (holds(rec, hash) ? [rec.fileId] : []));
		const ids = new Set(await this.withMissing(went, this.ports.tree.holding(hash)));
		for (const fileId of await this.withMissing([], this.ports.openNotes())) if ((await textHash(await this.ports.openText(fileId))) === hash) ids.add(fileId);
		return [...ids].filter((fileId) => fileId !== but);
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

	/** Closed files that went whose text this one's is with changes made to it, or may be, where there is too much to compare. */
	private async alike(path: string, text?: string): Promise<FileId[]> {
		const kind = extensionOf(path);
		const held = [...this.went].flatMap(([fileId, { rec, text: was, unread }]) => ((was !== undefined || unread) && extensionOf(rec.path) === kind ? [{ fileId, was }] : []));
		if (!held.length) return [];
		const closed = new Set(await this.closedOf(held.map(({ fileId }) => fileId)));
		const texts = held.filter(({ fileId }) => closed.has(fileId));
		const is = texts.length ? (text ?? (await this.ports.textOf(path))) : null;
		if (is === null) return texts.map(({ fileId }) => fileId);

		const now = this.ports.now();
		if (now - this.compared.since > GO_MS) this.compared = { since: now, size: 0 };
		this.compared.size += texts.reduce((sum, { was }) => sum + (was?.length ?? 0), 0);
		if (this.compared.size > COMPARED_MOST) return texts.map(({ fileId }) => fileId);
		const said = saidIn(path, is);
		const alike: typeof texts = [];
		let turn = 0;
		for (const file of texts) {
			if (file.was === undefined || alikeTexts(file.was, said)) alike.push(file);
			if ((turn += file.was?.length ?? 0) < TURN) continue;
			turn = 0;
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		if (!alike.length) return [];
		const common = await this.commonIn(path);
		return alike.flatMap(({ fileId, was }) => (was === undefined || alikeTexts(withoutDates(was), withoutDates(said), common) ? [fileId] : []));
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

	/** Those of some files that somebody is kept from, or was as they went. The server is asked about each once in a while. */
	private async closedOf(ids: readonly FileId[]): Promise<FileId[]> {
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

	/** The missing files that held what is now in one that is there. None: whatever is there is an edit, and nobody needs to be asked. */
	async elsewhere(rec: TreeRecord, { hash, size }: { hash: string; size: number }): Promise<FileId[]> {
		return this.ports.api.forAgent ? [] : this.holding(hash, size, rec.fileId);
	}

	/**
	 * @description Whether a file that is there holds now what another one held that is missing: it was put over this one. The server says
	 *   what becomes of it then.
	 * @param rec - the file that was there
	 * @param is - what is there now
	 */
	async over(rec: TreeRecord, { hash, size }: { hash: string; size: number }): Promise<OverAnswer['over']> {
		const same = await this.elsewhere(rec, { hash, size });
		if (!same.length) return 'edit';
		// (Or the file is gone there, which its own look finds.)
		return orOlder(this.ports.api.over(rec.fileId, { hash, size, mayBe: same.slice(0, LIMITS.mayBeMost) }), 'edit');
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

/** Whether a file held this, as this device last had it; a stand-in, as the server had it. */
const holds = (rec: TreeRecord, hash: string): boolean => (rec.placeholder?.hash || rec.hash) === hash;
const nameKey = (path: string): string => foldPath(nameOf(path));
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
