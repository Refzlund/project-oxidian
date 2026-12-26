/*
	──────────────────────────────
	     What went missing lately
	──────────────────────────────
	`sed -i … a.md && mv a.md b.md` reaches an agent's machine as a file gone and a new one: another name, size and time. Told as
	that, its history would start over. And the new one would be open to everyone in its folder, whoever the old one was closed to.
	This keeps what went missing here for a while, with its text, and says of a new file which of those it is, or may be.

	→ KEY: where their texts say it's the same file, it's a move (`explain`), whatever the server says.
	→ KEY: where no file this workspace gets can open to anybody by being taken for a new one (`GonePorts.oneAudience`: the server says
	  so with every list of files), nothing more is done: a new file goes up at once, whatever it holds. Only what the vault has just
	  taken from this workspace still counts (`Gone.taken`): its text was given to it a moment ago, and isn't any more.
	→ KEY: where whatever is made here waits for its person to share it (`GonePorts.newWaits`), nothing stays here either: it's a new
	  file, or the missing one where it holds nothing of another.
	→ KEY: where the server says neither, a new file that may be a missing one, or hold a part of it, stays here (`why`), one that
	  can't be compared included, until the doubt is gone or whoever works here says by its path that it's meant
	  (`FlushOptions.allowNew`). Not when the server says of it that whoever would get it there has the missing one (`GonePorts.shows`).
	→ KEY: as long as a new file stays here for that, or hasn't gone up yet, the delete of what it may be waits with it
	  (`Explained.doubts`): the vault would have neither.
	→ KEY: a missing file still counts once something is at its path again (`Gone.here`): put back by this program, with others'
	  changes, or another text in its place. So does one that this program makes a copy of (`copied`).
	→ KEY: the order doesn't decide: what went missing is remembered after its delete went up and over a restart, and a file made here
	  shortly before may be the missing one too (`sent`).
	→ KEY: a file that comes down for the first time is written down before it's there (`comes`). Were the program killed before its
	  record is, it would be a new file at the next start, though its owner deleted it or took it away meanwhile.
	→ NOTE: an agent's machine only. A copy made while the original is there, and stays, is a new file like any other. So is what was
	  put into a file that is in the vault already.
*/
import { textHash } from './context';
import { within } from './device-modes';
import { KnownTexts } from './known-texts';
import { stillHolds } from './missed-moves';
import type { Entry, LocalStore, Stat, VaultFs } from './ports';
import type { TreeRecord, TreeStore } from './tree';

/** How long a file that went missing is remembered, once nothing here stands for it any more. */
const REMEMBERED_MS = 5 * 60_000;
/** How long before a file went missing a new one may have gone up that is that file. */
const BEFORE_MS = 2 * 60_000;
const MADE_MAX = 100;
/** The longest text that is compared, and the most kept of all missing files together. */
const TEXT_MAX = 512 * 1024;
const TEXTS_MAX = 4 * 1024 * 1024;
/** Most missing files whose text is asked of the server at once, where this machine keeps none (an exact folder's). */
const ASKED_MAX = 50;
/**
 * Whether the missing files are still missing is looked at this often at most, however many new ones ask. After a look that takes
 * long, as with thousands of them, not again for this many times as long.
 */
const LOOKED_MS = 1_000;
const LOOKED_TIMES = 20;
/** Of the missing files that a new one is like, so many are kept: one of a folder made from a single template is like all of them. */
const LIKE_MAX = 50;
/** So much of two texts is the same where one is surely the other with an edit. A new file from the same template has less, with some lines of its own. */
const NEARLY_ALL = 0.85;
/** A text of so many words is a short one. */
const SHORT_WORDS = 30;
const isLonger = (text: string | null | undefined, words: number) => (text ?? '').split(/\s+/).length > words;

/** Store keys, each with an id or a path after it: missing files, what stays in doubt of new ones, new ones sent, files on their way here. */
const GONE = 'lately-gone:';
const IN_DOUBT = 'new-in-doubt:';
const MADE = 'new-sent:';
const COMING = 'coming:';

/** Formats that are no text. Of two different ones, neither is the other with an edit. */
const BYTES = /\.(png|jpe?g|gif|webp|avif|heic|bmp|ico|tiff?|mp[34]|m4[av]|wav|ogg|opus|flac|webm|mov|mkv|avi|woff2?|ttf|otf|pdf|zip|t?gz|7z|rar|tar|docx?|xlsx?|pptx?|od[tsp]|epub|sqlite|wasm)$/i;
const formatOf = (path: string): string | undefined => BYTES.exec(path)?.[1].toLowerCase().replace('jpeg', 'jpg');

/** A file on its way here that has no record yet: what that will say. */
type Coming = Pick<TreeRecord, 'path' | 'fileId' | 'kind' | 'version' | 'hash' | 'size'>;

/** What was last synced of a file. */
interface Held {
	/** Null: no text, or it isn't known. */
	text: string | null;
	/** Known to be no text. */
	bytes: boolean;
}

interface Gone extends Held {
	fileId: string;
	path: string;
	size: number;
	hash: string;
	/** When it was first missed. */
	at: number;
	/** When it was last known to be missing with its record still here. */
	left: number;
	/** What an earlier version of it held, which was missing here too; null: not known. */
	was?: string | null;
	/** What was being written into it when the program ended: it may have held that by then; null: not known. */
	next?: string | null;
	/** Something is at its path all the same: this program put it `back`, or it's an`other` text now. */
	here?: 'back' | 'other';
	/** The vault doesn't give it to this workspace any more: it's deleted there, or closed to it. */
	taken?: true;
	/** The server didn't say `oneAudience` when it was last remembered: somebody may be kept from it, whatever is said once it's gone. */
	apart?: boolean;
}

/** What a new file may be or hold a part of, by the ids of missing files. */
export interface Alike {
	/** The same text with an edit, and how much of it (`KnownTexts.like`). */
	same: ReadonlyMap<string, number>;
	/** It may hold a part of these. */
	part: readonly string[];
	/** These it can't be compared with. */
	unknown: readonly string[];
}
const NOTHING: Alike = { same: new Map(), part: [], unknown: [] };

/** The missing files a new one may be: as it was judged last, and those it holds a part of whatever it's judged to be later. */
interface Doubt {
	now: string[];
	always: string[];
	/** This program made it, as a copy of this file, of which two texts clashed. */
	copyOf?: string;
}

/** What missing files and new ones have to do with each other (`LatelyGone.explain`). */
export interface Explained {
	/** The moves, some to a file that went up already (`LatelyGone.sent`). */
	pairs: { rec: TreeRecord; to: string }[];
	/** Of the other new files, the missing ones that each may be or hold a part of: their deletes wait until the vault has the new one. */
	doubts: ReadonlyMap<string, readonly string[]>;
	/** Likewise those that they can't be compared with, which says nothing against a move that something else tells (its name, say). */
	untold: ReadonlyMap<string, readonly string[]>;
	/** Those of `doubts` that went up already. */
	sentInDoubt: string[];
	/** Missing files that surely are one that went up already, which nothing is made of while so many are missing: their deletes wait for that. */
	braked: ReadonlySet<string>;
}

/** What it needs of the engine. */
export interface GonePorts {
	store: LocalStore;
	fs: Pick<VaultFs, 'stat' | 'read' | 'readText'>;
	tree: TreeStore;
	now(): number;
	hashOf(path: string): Promise<string>;
	/** The text the server has of a file; null: none, or it can't be had now. */
	textOf(fileId: string): Promise<string | null>;
	/** Whether the server says that no file this workspace gets can open to anybody by being taken for a new one. */
	oneAudience(): boolean;
	/** Whether the server says that it keeps from others what is made here, until its person shares it. */
	newWaits(): boolean;
	/** Of some missing files, those that somebody would get to see by a new one at this path: by the server's word now, all of them when it can't be asked. */
	shows(path: string, files: readonly { fileId: string; hash: string }[]): Promise<readonly string[]>;
	/** Whether a new file stays here whatever it may be: it's refused, say. */
	staysAnyway(file: Entry): Promise<boolean>;
	/** Whether the server tells of a change to that at once. */
	hears(): boolean;
	/** Whether a missing file is still waited for (its copies are held): it isn't forgotten then. */
	waits(fileId: string): boolean;
}

export class LatelyGone {
	private readonly gone = new Map<string, Gone>();
	/** Their texts, each by its file's id, what it `was` by that id with a `~`, and what came `next` by that with a `+`. */
	private texts = new KnownTexts();
	/** What new files may be, by path, until they go up. */
	private readonly doubts = new Map<string, Doubt>();
	/** New files that went up from here lately, by path, and when. */
	private readonly made = new Map<string, number>();
	private readonly told = new Set<TreeRecord>();
	/** Copies this program made of files here, and what each is a copy of: its record, or a path that has none. */
	private copies: { of: TreeRecord | string; copy: string }[] = [];
	/** What is being taken in of that: whoever asks meanwhile waits for it too. */
	private hearing: Promise<unknown> = Promise.resolve();
	/** Those that count as missing, as looked at last. */
	private listed: { at: number; good: number; gone: Map<string, Gone> } | null = null;
	private readonly judged = new Map<string, { size: number; mtime: number; is: Alike }>();
	private rested = 0;

	constructor(private readonly ports: GonePorts) {}

	/** Reads what is stored. The time the program was off doesn't count, as nothing was looked at. */
	async load(): Promise<void> {
		const { store } = this.ports;
		const now = this.ports.now();
		const missed: number[] = [];
		for (const key of await store.keys(GONE)) {
			const g = (await store.get<Gone>(key))!;
			missed.push(g.at);
			this.keep({ ...g, at: now, left: now });
		}
		for (const key of await store.keys(IN_DOUBT)) this.doubts.set(key.slice(IN_DOUBT.length), { now: [], ...(await store.get<Omit<Doubt, 'now'>>(key))! });
		for (const key of await store.keys(MADE)) {
			const at = (await store.get<number>(key))!;
			// (What went up as something was missing did so as late by that one's time.)
			this.made.set(key.slice(MADE.length), missed.some((then) => then - at < BEFORE_MS) ? now : at);
		}
		for (const key of await store.keys(COMING)) {
			await this.landed((await store.get<Coming & { text: string | null }>(key))!);
			await store.delete(key);
		}
	}

	// ── What comes for the first time ──

	/**
	 * A file is about to be put at its path here, and has no record until it is (`came`).
	 * @param text - a note's text
	 */
	comes(file: Coming, text: string | null = null): Promise<void> {
		return this.ports.store.set(COMING + file.path, { ...file, text });
	}

	/** The file at this path has its record. */
	came(path: string): Promise<void> {
		return this.ports.store.delete(COMING + path);
	}

	/**
	 * One that was on its way as the program ended. There as it came, it's that file. Whatever else is there, or nothing, whoever
	 * works here may have moved it or written to it since: it counts as missing. So does one that was here before and isn't now,
	 * which may be either version of it.
	 */
	private async landed({ text, ...file }: Coming & { text: string | null }): Promise<void> {
		const { store, fs, tree, hashOf } = this.ports;
		const known = tree.byFile(file.fileId);
		const at = await fs.stat(file.path).catch(() => null);
		if (known && !at && known.path === file.path && known.hash !== file.hash) await this.remember([known], { here: 'back', next: text });
		if (known || tree.get(file.path)) return;
		// (A time no file has: looked at by what it holds.)
		const rec: TreeRecord = { ...file, mtime: -1 };
		// RECOVER: one that can't be read now counts as missing, which only holds more back.
		const is = await (text === null ? hashOf(file.path) : fs.readText(file.path).then(textHash)).catch(() => null);
		if (is === file.hash && at) {
			if (text !== null) await store.set(`text:${file.fileId}`, text);
			return tree.set(rec);
		}
		await this.remember([rec], { here: 'back' }, text === null ? undefined : new Map([[rec, { text, bytes: false }]]));
	}

	// ── What goes missing ──

	/** A synced file is told of as gone or written to: a new one told of in the same breath is judged knowing that (`heard`). */
	tell(rec: TreeRecord): void {
		this.told.add(rec);
	}

	/** A change from elsewhere is about to be read into a file here: what whoever works here put in its place is known as that first. */
	look(rec: TreeRecord): Promise<void> {
		this.tell(rec);
		return this.heard();
	}

	/** This program kept a copy of a file beside it, as two texts of it clashed: whoever may not read the one may not read the other. */
	copied(path: string, copy: string): void {
		this.copies.push({ of: this.ports.tree.get(path) ?? path, copy });
	}

	/** Takes in what was told of: before any of it goes up, as what a file held is known until then. */
	async heard(): Promise<void> {
		const run = this.hearing.then(() => this.hear());
		// PROPAGATE: whoever asked is told. The next one starts afresh.
		this.hearing = run.catch(() => undefined);
		return run;
	}

	private async hear(): Promise<void> {
		for (const { of, copy } of this.copies.splice(0)) {
			if (typeof of === 'string') {
				await this.moved(of, copy);
				continue;
			}
			await this.comesBack([of]);
			await this.doubt(copy, { now: [], always: [of.fileId], copyOf: of.fileId });
		}
		if (!this.told.size) return;
		const recs = new Set([...this.told].map((rec) => this.ports.tree.byFile(rec.fileId) ?? rec));
		this.told.clear();
		const gone: TreeRecord[] = [];
		const other = new Map<TreeRecord, Held>();
		for (const rec of recs) {
			const stat = await this.ports.fs.stat(rec.path).catch(() => null);
			if (!stat) gone.push(rec);
			// (Only where that may hold something back, or it can't be told: it means reading every file that is written to.)
			else if (!this.ports.newWaits() && (!this.ports.oneAudience() || !this.ports.hears())) {
				const held = await this.holdsOther(rec, stat);
				if (held) other.set(rec, held);
			}
		}
		await this.remember(gone);
		await this.remember(other.keys(), { here: 'other' }, other);
	}

	/** Remembers files that are missing here, with their texts, before their records go. */
	missing(recs: Iterable<TreeRecord>): Promise<void> {
		return this.remember(recs);
	}

	/** This program may put these missing files back where they were, or forgets them so that they come down again. */
	comesBack(recs: Iterable<TreeRecord>): Promise<void> {
		return this.remember(recs, { here: 'back' });
	}

	/** The program ended while it wrote another version of a file here (`TreeRecord.swap`), and that one is missing: it may hold either. */
	async cutShort({ swap, ...rec }: TreeRecord): Promise<void> {
		if (swap && !(await this.ports.fs.stat(rec.path).catch(() => null))) await this.remember([rec], { here: 'back', next: rec.kind === 'note' ? swap.text : null });
	}

	/**
	 * The vault no longer gives a file to this workspace, whether it's here or missing.
	 * @param copiesToo - what was copied from it while it was here counts too: it's closed now, rather than deleted
	 */
	async taken(rec: TreeRecord, copiesToo: boolean): Promise<void> {
		const stat = copiesToo ? null : await this.ports.fs.stat(rec.path).catch(() => null);
		if (!stat || (await this.holdsOther(rec, stat))) await this.remember([rec], { taken: true });
	}

	// ── What new files are ──

	/**
	 * @description What a new file may be, or hold a part of, among those missing now.
	 * @param missing - the ids of files seen to be missing just now
	 */
	async alike(file: Entry, missing?: { has(fileId: string): boolean }): Promise<Alike> {
		const is = await this.judge(file);
		// (Those it is like are looked for once more: one may have come back within the last moment.)
		const back = new Set<string>();
		for (const id of [...is.same.keys(), ...is.part, ...is.unknown]) {
			const rec = missing?.has(id) || counts(this.gone.get(id)) ? undefined : this.ports.tree.byFile(id);
			if (rec && (await this.ports.fs.stat(rec.path).catch(() => null))) back.add(id);
		}
		if (!back.size) return is;
		const still = (id: string) => !back.has(id);
		return { same: new Map([...is.same].filter(([id]) => still(id))), part: is.part.filter(still), unknown: is.unknown.filter(still) };
	}

	private async judge(file: Entry): Promise<Alike> {
		await this.heard();
		const gone = await this.stillMissing();
		if (!gone.size) return NOTHING;
		const before = this.judged.get(file.path);
		if (before?.size === file.size && before.mtime === file.mtime) return before.is;

		const now = await this.read(file);
		const like = typeof now === 'object' ? this.texts.like(now.text) : new Map<string, number | 'part'>();
		const own = this.ports.tree.get(file.path)?.fileId;
		const doubted = this.doubts.get(file.path)?.now ?? [];
		let hash: Promise<string> | null = null;
		const same: [string, number][] = [];
		const part: string[] = [];
		const unknown: string[] = [];
		for (const g of gone.values()) {
			if (g.fileId === own) continue;
			if (g.text !== null && typeof now === 'object') {
				const [held, next, was] = ['', '+', '~'].map((which) => like.get(g.fileId + which));
				const shares = [held, next].filter((share) => typeof share === 'number');
				const is = shares.length ? Math.max(...shares) : (held ?? next);
				// More like what it was before others changed it: taken for it now, it would undo their change.
				if (typeof is === 'number' && !(typeof was === 'number' && was >= is)) same.push([g.fileId, is]);
				else if (is || was || g.was === null || g.next === null) part.push(g.fileId);
			} else if (g.size === file.size && now !== 'unread' && (await (hash ??= this.ports.hashOf(file.path))) === g.hash) same.push([g.fileId, 1]);
			else if (!toldApart(g, file, now) && (this.ports.now() - g.at < REMEMBERED_MS || this.ports.waits(g.fileId) || doubted.includes(g.fileId))) unknown.push(g.fileId);
		}
		same.sort(([, a], [, b]) => b - a);
		const is = { same: new Map(this.first(same, ([id]) => id)), part: this.first(part, (id) => id), unknown: this.first(unknown, (id) => id) };
		this.judged.set(file.path, { size: file.size, mtime: file.mtime, is });
		await this.rest();
		return is;
	}

	/**
	 * @description Of files missing here, those that a new one is, whatever its name: their texts are the same with an edit, and each
	 *   is the other's best, as a guess could swap two files. A new file that holds a part of another missing one as well is neither.
	 * @param gone - the records of files missing here
	 * @param fresh - files no record knows
	 * @param movable - whether these two may be one: else it's in doubt
	 * @param tripped - whether the brake stops the deletes of this many: then only moves that are why there are so many count. Else
	 *   nothing happens to any of them unasked.
	 */
	async explain(gone: readonly TreeRecord[], fresh: readonly Entry[], movable: (rec: TreeRecord, to: string) => boolean, tripped: (gone: readonly TreeRecord[]) => boolean): Promise<Explained> {
		await this.missing(gone);
		const recs = new Map(gone.map((rec) => [rec.fileId, rec]));
		const { newWaits } = this.ports;
		const made = [...this.made].flatMap(([path, at]) => {
			const rec = this.ports.tree.get(path);
			return rec && !recs.has(rec.fileId) && this.wentUpBefore(at) ? [{ path, size: rec.size, mtime: rec.mtime }] : [];
		});
		const found = new Map<string, readonly string[]>();
		const incomparable = new Map<string, readonly string[]>();
		const alike: { rec: TreeRecord; to: string; share: number }[] = [];
		for (const file of gone.length ? [...fresh, ...made] : []) {
			const { same, part, unknown } = await this.alike(file, recs);
			if (same.size || part.length) found.set(file.path, [...same.keys(), ...part]);
			if (unknown.length) incomparable.set(file.path, unknown);
			for (const [fileId, share] of same) {
				const rec = recs.get(fileId);
				// → KEY: a new one waits at the server, and opens by being taken for an open one: only where nearly all of it is that one's. Both may be found
				//   in one look. Of a short text one number changed is a lot already: one that is new in that look needn't have as much.
				const waits = newWaits() && (this.made.has(file.path) || isLonger(this.gone.get(fileId)?.text, SHORT_WORDS));
				if (rec && movable(rec, file.path) && !(waits && share < NEARLY_ALL)) alike.push({ rec, to: file.path, share });
			}
		}

		const [bestOfRec, bestOfPlace] = [best(alike, ({ rec }) => rec), best(alike, ({ to }) => to)];
		let pairs = alike.filter((pair) => bestOfRec.has(pair) && bestOfPlace.has(pair));
		// One that also holds a part of another, unless that one is somewhere else now, is in doubt: until none of the rest does.
		const beside = new Map<string, ReadonlySet<string>>();
		// (Taken for that one it wouldn't wait, whatever a new file does.)
		for (const { rec, to } of pairs) beside.set(to, await this.holdsBeside(rec, to, (newWaits() ? found.get(to)! : this.closed(found.get(to)!)).filter((id) => id !== rec.fileId)));
		for (let before = -1; before !== pairs.length; ) {
			before = pairs.length;
			const elsewhere = new Set(pairs.map(({ rec }) => rec.fileId));
			pairs = pairs.filter(({ to }) => [...beside.get(to)!].every((id) => elsewhere.has(id)));
		}
		const moved = new Set(pairs.map(({ rec }) => rec.fileId));
		const braked = new Set<string>();
		if (tripped(gone) && tripped(gone.filter((rec) => !moved.has(rec.fileId)))) {
			for (const { rec, to } of pairs) if (this.made.has(to)) braked.add(rec.fileId);
			pairs = [];
			moved.clear();
		}

		const paired = new Set(pairs.map(({ to }) => to));
		const doubts = new Map<string, readonly string[]>();
		for (const [path, ids] of found) {
			// (One that waits for its person shows nobody anything: if it isn't surely the missing one, it's left as it is.)
			const closed = paired.has(path) || (newWaits() && this.made.has(path)) ? [] : newWaits() ? ids : this.closed(ids);
			// (One that went up already is asked about before it's taken back.)
			const stays = closed.length && this.made.has(path) && !newWaits() ? await this.shown(path, closed) : closed;
			if (stays.length) doubts.set(path, stays);
		}
		// Kept, as those that moved are there again from now on: what this one holds of them was taken before that.
		for (const [path, ids] of doubts) {
			const before = this.doubts.get(path);
			await this.doubt(path, { ...before, now: before?.now ?? [], always: [...new Set([...(before?.always ?? []), ...ids.filter((id) => moved.has(id))])] });
		}
		// (Only one that is here for nothing else keeps a file from being deleted that it can't be compared with.)
		const untold = new Map<string, readonly string[]>();
		for (const file of fresh) {
			const ids = incomparable.get(file.path) ?? [];
			const closed = paired.has(file.path) ? [] : newWaits() ? ids : this.closed(ids);
			if (closed.length && !(await this.ports.staysAnyway(file))) untold.set(file.path, closed);
		}
		return { pairs, doubts, untold, braked, sentInDoubt: made.flatMap(({ path }) => (doubts.has(path) ? [path] : [])) };
	}

	/**
	 * Of the missing files that hold a new one back, those that somebody would get to see by it (`GonePorts.shows`). Never asked of one that
	 * the vault took from this workspace, or of which more than its last text may be in the new one: those hold it.
	 */
	private async shown(path: string, ids: readonly string[]): Promise<string[]> {
		const files = ids.flatMap((id) => {
			const g = this.gone.get(id);
			return g && !g.taken && g.was === undefined && g.next === undefined && !this.ports.waits(id) && this.doubts.get(path)?.copyOf !== id ? [{ fileId: id, hash: g.hash }] : [];
		});
		const shows = new Set(files.length ? await this.ports.shows(path, files) : []);
		const asked = new Set(files.map(({ fileId }) => fileId));
		return ids.filter((id) => !asked.has(id) || shows.has(id));
	}

	/** Of these missing files, those that a file which is `rec` with an edit holds a part of that `rec` hadn't already, or may. */
	private async holdsBeside(rec: TreeRecord, to: string, others: readonly string[]): Promise<ReadonlySet<string>> {
		if (!others.length) return new Set();
		const now = await this.read({ path: to, size: rec.size, mtime: 0 });
		const was = this.gone.get(rec.fileId)?.text;
		const like = typeof now === 'object' && was ? this.texts.like(now.text, was) : null;
		return new Set(others.filter((id) => !like || !this.gone.get(id)?.text || ['', '~', '+'].some((which) => like.has(id + which))));
	}

	/**
	 * @description Why a file that is about to go up as a new one may not yet, and what to do; null: nothing says that it isn't one.
	 *   Asked again each time, as it's written to, or as what was missing is back.
	 * → KEY: never that someone is kept from a file: that is for its owner to know.
	 */
	async why(file: Entry): Promise<string | null> {
		const { same, part, unknown } = await this.alike(file);
		const before = this.doubts.get(file.path);
		const [now, always] = [this.closed([...same.keys(), ...part, ...unknown]), this.closed(before?.always ?? [])];
		const shown = now.length + always.length ? new Set(await this.shown(file.path, [...new Set([...now, ...always])])) : new Set<string>();
		await this.doubt(file.path, { ...before, now: now.filter((id) => shown.has(id)), always: always.filter((id) => shown.has(id)) });
		const [first, ...more] = this.mayBe(file.path).flatMap((id) => this.gone.get(id) ?? []);
		if (!first) return null;

		const at = this.ports.tree.byFile(first.fileId)?.path;
		const which = `"${at ?? first.path}"${more.length ? ` (or ${more.length} other${more.length > 1 ? 's' : ''})` : ''}`;
		const asNew = `run \`oxidian flush --allow-new "${file.path}"\`.`;
		if (this.ports.waits(first.fileId)) return `It may be ${which}, which is no longer there for this workspace, or hold a part of it. It's moved to .oxidian/unsaved once that can be done. Every pass tries again.`;
		if (before?.copyOf === first.fileId && at !== undefined) return `It's a copy of ${which}, made here as two changes to that file clashed, so it isn't sent as a new file. Put what is missing there into that file, and delete this one. To send it as well, for everyone who can see its folder, ${asNew}`;

		const here = at !== undefined && !!(await this.ports.fs.stat(at).catch(() => null));
		// (Once its delete went up, or it moved, the missing one can't be put back like that.)
		const back = here
			? ' If it is that file, put what it holds into the one that is there, and delete this one.'
			: at === first.path
				? ' If it is that file, move it back there, run `oxidian flush`, and then move it again without changing it in the same step.'
				: '';
		const compared = same.size || part.length || before?.always.length;
		const may = compared ? `may be ${which}, which ${here ? 'was' : 'is'} missing here, or hold a part of it` : `can't be compared with ${which}, which ${here ? 'was' : 'is'} missing here, and may be that file`;
		const isNew = 'for everyone who can see its folder';
		// (Its delete waits, unless it went up before this one was here.)
		const settles =
			at !== undefined && !here
				? ` The vault keeps "${at}" until you settle it: \`oxidian flush --allow-new "${file.path}"\` sends this one as a new file, ${isNew}, and then deletes the other.`
				: ` If it is a new one, ${isNew}, ${asNew}`;
		return `It ${may}, so it isn't sent as a new file.${back}${settles}`;
	}

	/**
	 * Whether a file that went up at that time may be one that is missing: that one was missed soon after. It counts as long as that one is
	 * missed, as its delete may wait for whoever works here to allow it, and only then it's known to be a move.
	 */
	private wentUpBefore(at: number): boolean {
		return this.ports.now() - at < BEFORE_MS || [...this.gone.values()].some((g) => g.at - at < BEFORE_MS && !g.here && !!this.ports.tree.byFile(g.fileId));
	}

	/** The missing files a new one may be, for which it's held. */
	mayBe(path: string): string[] {
		const doubt = this.doubts.get(path);
		return doubt ? [...new Set([...doubt.now, ...doubt.always])] : [];
	}

	/** The new files that may be this missing one, as last judged. */
	newOnes(fileId: string): string[] {
		return [...this.doubts.keys()].filter((path) => this.mayBe(path).includes(fileId));
	}

	/**
	 * @description A new file goes up from here now.
	 * @param meant - whoever works here said that it's a new one: it isn't taken for a missing one later
	 */
	async sent(path: string, meant: boolean): Promise<void> {
		await this.settled(path);
		// (Only the last ones are kept: many at once are no file that was edited and moved.)
		for (const [other, at] of this.made)
			if (other === path || this.made.size >= MADE_MAX || !this.wentUpBefore(at)) {
				this.made.delete(other);
				await this.ports.store.delete(MADE + other);
			}
		if (meant) return;
		this.made.set(path, this.ports.now());
		await this.ports.store.set(MADE + path, this.ports.now());
	}

	/** Others changed this file. One that went up from here lately is theirs too now, and isn't taken for a missing one later. */
	async others(path: string): Promise<void> {
		if (this.made.delete(path)) await this.ports.store.delete(MADE + path);
	}

	/** Whoever works here says that a file is a new one: so it stays, also when it went up a moment ago. */
	meant(path: string): Promise<void> {
		return this.others(path);
	}

	/** A file or folder was moved here. */
	async moved(from: string, to: string): Promise<void> {
		for (const [path, doubt] of [...this.doubts].filter(([at]) => within(at, from))) {
			await this.settled(path);
			await this.doubt(to + path.slice(from.length), doubt);
		}
	}

	/** @description A scan has judged every new file: those that are gone again are forgotten, and what they may have been is as if gone just now. */
	async settle(onDisk: ReadonlySet<string>): Promise<void> {
		this.judged.clear();
		this.listed = null;
		for (const path of [...this.doubts.keys()]) {
			// (One that can't be looked at may still be there: its folder is a link for a while, say.)
			const over = !!this.ports.tree.get(path) || (!onDisk.has(path) && (await this.ports.fs.stat(path).then((stat) => !stat, () => false)));
			if (!over) continue;
			for (const id of this.mayBe(path)) if (this.gone.has(id)) this.gone.get(id)!.left = this.ports.now();
			await this.settled(path);
		}
	}

	// ── Inside ──

	/** Of these missing files, those that hold a new one back. */
	private closed(ids: readonly string[]): string[] {
		// (What is still to be put aside here isn't to come back to the vault as a new file.)
		if (this.ports.newWaits()) return ids.filter((id) => this.ports.waits(id));
		return this.ports.oneAudience() ? ids.filter((id) => this.holdsAnyway(id)) : [...ids];
	}

	/**
	 * Whether a missing file holds a new one back also when the server says `oneAudience`. That is said of what the workspace gets
	 * now, so not of one that the vault took from it, nor of one that had lost its record here before it was said.
	 */
	private holdsAnyway(id: string): boolean {
		const g = this.gone.get(id);
		return !!g?.taken || (!!g?.apart && !this.ports.tree.byFile(id));
	}

	/** `LIKE_MAX` of these at most, first those that hold a new file back whatever the server says. */
	private first<T>(all: readonly T[], idOf: (one: T) => string): T[] {
		if (all.length <= LIKE_MAX) return [...all];
		const anyway = new Set(all.filter((one) => this.holdsAnyway(idOf(one))));
		return [...anyway, ...all.filter((one) => !anyway.has(one))].slice(0, LIKE_MAX);
	}

	/**
	 * Remembers files as missing here.
	 * @param how - why they count though they may be there
	 * @param held - what they held, where that is known already
	 */
	private async remember(recs: Iterable<TreeRecord>, how: Pick<Gone, 'here' | 'taken' | 'next'> = {}, held?: ReadonlyMap<TreeRecord, Held>): Promise<void> {
		const apart = !this.ports.oneAudience();
		let kept = [...this.gone.values()].reduce((n, g) => n + (g.text?.length ?? 0) + (g.was?.length ?? 0) + (g.next?.length ?? 0), 0);
		const asks = { left: ASKED_MAX };
		const changed: Gone[] = [];
		let compared = false;
		for (const rec of recs) {
			if (rec.placeholder) continue;
			const { fileId, path, size, hash } = rec;
			const now = this.ports.now();
			const known = this.gone.get(fileId);
			if (known?.hash === hash && how.next === undefined) {
				known.left = now;
				const more = (how.here && !known.here) || (how.taken && !known.taken);
				if (more) Object.assign(known, how);
				if (more || known.apart !== apart) changed.push(Object.assign(known, { apart }));
				// (It may have been back when they were last looked at: new files were judged without it then.)
				if (this.listed && !this.listed.gone.has(fileId)) compared = true;
				this.listed?.gone.set(fileId, known);
				continue;
			}
			const before = held?.get(rec) ?? (await this.heldBy(rec, asks));
			let { text } = before;
			// (An empty file has nothing to hold back. What is put beside it may.)
			if (text === '' && !how.here) continue;
			if (text !== null && (text.length > TEXT_MAX || kept + text.length > TEXTS_MAX)) text = null;
			kept += text?.length ?? 0;

			const g: Gone = { fileId, path, size, hash, text, bytes: before.bytes, at: now, left: now, apart, ...how };
			// Missing before, with another text: a new file may hold that one.
			const was = !known || known.bytes || known.text === text ? known?.was : known.text === null || known.was === null ? null : `${known.text}\n${known.was ?? ''}`.slice(0, TEXT_MAX);
			if (was !== undefined) g.was = was;
			this.keep(g);
			changed.push(g);
			compared = true;
			await this.rest();
		}
		// (What new files are like doesn't change with why a missing one counts.)
		if (compared) this.judged.clear();
		for (const g of changed) this.listed?.gone.set(g.fileId, g);
		await Promise.all(changed.map((g) => this.ports.store.set(GONE + g.fileId, g)));
	}

	private keep(g: Gone): void {
		this.forget(g.fileId);
		this.gone.set(g.fileId, g);
		this.compareWith(g);
	}

	private compareWith(g: Gone): void {
		if (g.text !== null) this.texts.add(g.fileId, g.text);
		if (g.was) this.texts.add(`${g.fileId}~`, g.was);
		if (g.next) this.texts.add(`${g.fileId}+`, g.next);
	}

	private forget(fileId: string): void {
		this.gone.delete(fileId);
		this.listed?.gone.delete(fileId);
		for (const which of ['', '~', '+']) this.texts.drop(fileId + which);
	}

	/**
	 * What was last synced of a file.
	 * @param asks - how many times the server may still be asked for one that this machine keeps nothing of
	 */
	private async heldBy({ fileId, path, size, kind }: TreeRecord, asks: { left: number }): Promise<Held> {
		const text = await this.ports.store.get<string>(`${kind === 'note' ? 'text' : 'base'}:${fileId}`);
		if (text !== undefined) return { text, bytes: false };
		if (size === 0 && kind === 'blob') return { text: '', bytes: false };
		if (formatOf(path) !== undefined) return { text: null, bytes: true };
		const there = size <= TEXT_MAX && asks.left-- > 0 ? await this.ports.textOf(fileId) : null;
		return there?.includes('\0') ? { text: null, bytes: true } : { text: there, bytes: false };
	}

	/** What a synced file held, when less than half of that is in it now: the rest may be in a new file. Null otherwise. */
	private async holdsOther(rec: TreeRecord, stat: Stat): Promise<Held | null> {
		if (rec.placeholder || (stat.size === rec.size && stat.mtime === rec.mtime)) return null;
		const held = await this.heldBy(rec, { left: 1 });
		if (held.text === null) return held;
		const now = await this.read({ path: rec.path, ...stat });
		return typeof now === 'object' && stillHolds(held.text, now.text) ? null : held;
	}

	/** Takes note of what a new file may be. (What it's judged to be `now` isn't stored: it's judged anew after a restart.) */
	private async doubt(path: string, doubt: Doubt): Promise<void> {
		const before = this.doubts.get(path);
		if (!doubt.now.length && !doubt.always.length) return this.settled(path);
		this.doubts.set(path, doubt);
		const { always, copyOf } = doubt;
		if (always.join() === (before?.always ?? []).join()) return;
		if (always.length) await this.ports.store.set(IN_DOUBT + path, copyOf ? { always, copyOf } : { always });
		else await this.ports.store.delete(IN_DOUBT + path);
	}

	/** Nothing is in doubt of the file at a path any more. */
	private async settled(path: string): Promise<void> {
		const before = this.doubts.get(path);
		this.doubts.delete(path);
		if (before?.always.length) await this.ports.store.delete(IN_DOUBT + path);
	}

	/** Those that count as missing, of all remembered. The others are forgotten once nothing here may be one of them. */
	private async stillMissing(): Promise<ReadonlyMap<string, Gone>> {
		const now = this.ports.now();
		if (this.listed && Math.abs(now - this.listed.at) < this.listed.good) return this.listed.gone;
		const named = new Set([...this.doubts.keys()].flatMap((path) => this.mayBe(path)));
		const gone = new Map<string, Gone>();
		const over: string[] = [];
		for (const g of this.gone.values()) {
			const rec = this.ports.tree.byFile(g.fileId);
			// (One that can't be looked at counts as missing: that only holds more back.)
			const missing = !rec || !(await this.ports.fs.stat(rec.path).catch(() => null));
			// (Given to this workspace again. What waits as it may be this one still does.)
			if (!missing && g.taken) {
				delete g.taken;
				g.here ??= 'back';
			}
			if ((rec && missing) || this.ports.waits(g.fileId)) g.left = now;
			const news = Math.abs(now - g.left) < REMEMBERED_MS;
			if ((missing || counts(g)) && (news || named.has(g.fileId))) gone.set(g.fileId, g);
			// Here again (put back or moved), or long gone. Not while a new file waits that may be it.
			else if (!named.has(g.fileId)) over.push(g.fileId);
		}
		for (const fileId of over) this.forget(fileId);
		await Promise.all(over.map((fileId) => this.ports.store.delete(GONE + fileId)));
		if (over.length) this.judged.clear();
		if (this.texts.dropped > this.gone.size + 100) {
			this.texts = new KnownTexts();
			for (const g of this.gone.values()) this.compareWith(g);
		}
		// (With thousands missing a look takes longer than that itself, and each new file would start another.)
		const at = this.ports.now();
		this.listed = { at, good: Math.max(LOOKED_MS, LOOKED_TIMES * (at - now)), gone };
		return gone;
	}

	/** A new file's text; `bytes`: it's none; `unread`: too long to compare, or it can't be read. */
	private async read(file: Entry): Promise<Read> {
		try {
			if (file.size <= TEXT_MAX) {
				const text = await this.ports.fs.readText(file.path);
				return text.includes('\0') || (formatOf(file.path) && text.includes('\ufffd')) ? 'bytes' : { text };
			}
			for await (const piece of this.ports.fs.read(file.path)) return piece.subarray(0, 8_000).includes(0) ? 'bytes' : 'unread';
			return 'unread';
		} catch {
			// RECOVER: it's in doubt. Its own look says that it can't be read.
			return 'unread';
		}
	}

	/** Lets the rest of the program have its turn now and then, in long work that waits for nothing itself. */
	private async rest(): Promise<void> {
		if (Date.now() - this.rested < 50) return;
		await new Promise((done) => setTimeout(done));
		this.rested = Date.now();
	}
}

type Read = { text: string } | 'bytes' | 'unread';

/** Whether a missing file counts though something is at its path. */
const counts = (g: Gone | undefined): boolean => !!g?.here || !!g?.taken;

/** Whether what kind of file each is says that a new one isn't the missing one with an edit, though their contents can't be compared. */
function toldApart(g: Gone, file: Entry, now: Read): boolean {
	// (Of a picture written to where it is, only the same picture elsewhere is taken for what it was.)
	if (g.here === 'other' && g.bytes) return true;
	if (now === 'unread') return false;
	if (now !== 'bytes') return g.bytes;
	if (!g.bytes) return g.text !== null;
	const [was, is] = [formatOf(g.path), formatOf(file.path)];
	return was !== undefined && is !== undefined && was !== is;
}

/** Of these pairs, those that are better than every other one with the same `of`. */
function best<T extends { share: number }>(pairs: readonly T[], of: (pair: T) => unknown): ReadonlySet<T> {
	const top = new Map<unknown, { share: number; pair: T | null }>();
	for (const pair of pairs) {
		const share = top.get(of(pair))?.share ?? 0;
		if (pair.share >= share) top.set(of(pair), { share: pair.share, pair: pair.share === share ? null : pair });
	}
	return new Set([...top.values()].flatMap(({ pair }) => pair ?? []));
}
