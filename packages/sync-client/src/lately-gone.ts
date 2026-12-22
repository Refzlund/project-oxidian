/*
	──────────────────────────────
	     What went missing lately
	──────────────────────────────
	`sed -i … a.md && mv a.md b.txt` reaches an agent's machine as a file gone and a new one: another name, size and time. Told as
	that, the new one would be open to everyone in its folder, whoever the old one was closed to, and its history would start over.
	This keeps what went missing here for a while, with its text, and says of a new file which of those it may be, or hold a part of.

	→ KEY: where their texts say it's the same file, it's a move (`explain`). In any other case that leaves a doubt, a file that can't
	  be compared included, the new one stays here (`why`) until the doubt is gone or whoever works here says that it's meant
	  (`FlushOptions.allowNew`). A machine isn't told who may see a file, so any missing one may be closed to someone.
	→ KEY: the order doesn't decide: what went missing is remembered after its delete went up and over a restart, and a file made here
	  shortly before may be the missing one too (`sent`).
	→ NOTE: an agent's machine only. A copy made while the original is there, and stays, is a new file like any other. So is what was
	  put into a file that is in the vault already.
*/
import { within } from './device-modes';
import { holdsPartOf, likeness, Words } from './missed-moves';
import type { Entry, LocalStore, VaultFs } from './ports';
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
/** Most pairs of words looked at in `REMEMBERED_MS`: past it nothing is compared, and all of it is in doubt. */
const COMPARED_MAX = 20_000_000;
/** Whether a file is there is asked at most this often, however many new ones ask. */
const LOOKED_MS = 1_000;

/** Store keys: the missing files, and what is known of the new ones. */
const GONE = 'lately-gone';
const IN_DOUBT = 'new-in-doubt';

/** Formats that are no text. Of two different ones, neither is the other with an edit. */
const BYTES = /\.(png|jpe?g|gif|webp|avif|heic|bmp|ico|tiff?|mp[34]|m4[av]|wav|ogg|opus|flac|webm|mov|mkv|avi|woff2?|ttf|otf|pdf|zip|t?gz|7z|rar|tar|docx?|xlsx?|pptx?|od[tsp]|epub|sqlite|wasm)$/i;
const formatOf = (path: string): string | undefined => BYTES.exec(path)?.[1].toLowerCase().replace('jpeg', 'jpg');

interface Gone {
	fileId: string;
	path: string;
	size: number;
	hash: string;
	/** What was last synced of it; null: no text, or not known here. */
	text: string | null;
	/** Known to be no text. */
	bytes: boolean;
	/** When it was first missed. */
	at: number;
	/** When it was last known to be missing with its record still here. */
	left: number;
}

/** What a new file may be or hold a part of, by the ids of missing files. */
export interface Alike {
	/** The same text with an edit, and how much of it (`likeness`). */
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
	/** Whether a missing file is still waited for (its copies are held): it isn't forgotten then. */
	waits(fileId: string): boolean;
}

export class LatelyGone {
	private gone = new Map<string, Gone>();
	/** What new files may be, by path, until they go up. */
	private doubts = new Map<string, Doubt>();
	/** New files that went up from here lately, by path, and when. */
	private made = new Map<string, number>();
	private readonly told = new Set<TreeRecord>();
	private readonly words = new Map<string, Words>();
	private readonly looked = new Map<string, { at: number; missing: boolean }>();
	private readonly judged = new Map<string, { size: number; mtime: number; is: Alike }>();
	private compared = { since: 0, pairs: 0 };

	constructor(private readonly ports: GonePorts) {}

	async load(): Promise<void> {
		this.gone = new Map(((await this.ports.store.get<Gone[]>(GONE)) ?? []).map((g) => [g.fileId, g]));
		const known = await this.ports.store.get<{ doubts: [string, Doubt][]; made: [string, number][] }>(IN_DOUBT);
		this.doubts = new Map(known?.doubts);
		this.made = new Map(known?.made);
	}

	/** A synced file is told of as gone: a new one told of in the same breath is judged knowing that. */
	tell(rec: TreeRecord): void {
		this.looked.delete(rec.path);
		if (!this.gone.has(rec.fileId)) this.told.add(rec);
	}

	/** Remembers files that are missing here, with their texts, before their records go. */
	async missing(recs: Iterable<TreeRecord>): Promise<void> {
		let kept = [...this.gone.values()].reduce((n, g) => n + (g.text?.length ?? 0), 0);
		let asks = ASKED_MAX;
		let any = false;
		for (const { fileId, path, size, hash, kind, placeholder } of recs) {
			this.looked.set(path, { at: this.ports.now(), missing: true });
			if (this.gone.has(fileId) || placeholder) continue;
			let text = (await this.ports.store.get<string>(`${kind === 'note' ? 'text' : 'base'}:${fileId}`)) ?? null;
			let bytes = text === null && formatOf(path) !== undefined;
			// (An empty file has nothing to hold back.)
			if (text === '' || (text === null && size === 0 && kind === 'blob')) continue;
			if (text === null && !bytes && size <= TEXT_MAX && asks > 0) {
				asks--;
				text = await this.ports.textOf(fileId);
				if (text?.includes('\0')) [text, bytes] = [null, true];
			}
			if (text !== null && (text.length > TEXT_MAX || kept + text.length > TEXTS_MAX)) text = null;
			kept += text?.length ?? 0;
			this.gone.set(fileId, { fileId, path, size, hash, text, bytes, at: this.ports.now(), left: this.ports.now() });
			any = true;
		}
		if (!any) return;
		this.judged.clear();
		await this.saveGone();
	}

	/** What a file may be, or hold a part of, among those missing now. */
	async alike(file: Entry): Promise<Alike> {
		const is = await this.judge(file);
		// (Those it is like are looked for once more: one may have come back within the last moment.)
		const back = new Set<string>();
		for (const id of [...is.same.keys(), ...is.part, ...is.unknown]) {
			const rec = this.ports.tree.byFile(id);
			if (rec && (await this.ports.fs.stat(rec.path).catch(() => null))) back.add(id);
		}
		const missing = (id: string) => !back.has(id);
		return back.size ? { same: new Map([...is.same].filter(([id]) => missing(id))), part: is.part.filter(missing), unknown: is.unknown.filter(missing) } : is;
	}

	private async judge(file: Entry): Promise<Alike> {
		if (this.told.size) {
			const recs = [...this.told];
			this.told.clear();
			const gone: TreeRecord[] = [];
			for (const rec of recs) if (await this.isMissing(rec.path)) gone.push(rec);
			await this.missing(gone);
		}
		const gone = (await this.stillMissing()).filter((g) => g.fileId !== this.ports.tree.get(file.path)?.fileId);
		if (!gone.length) return NOTHING;
		const before = this.judged.get(file.path);
		if (before?.size === file.size && before.mtime === file.mtime) return before.is;

		const now = await this.read(file);
		const doubted = this.doubts.get(file.path)?.now ?? [];
		const same = new Map<string, number>();
		const part: string[] = [];
		const unknown: string[] = [];
		for (const g of gone) {
			if (g.text !== null && now instanceof Words) {
				const is = this.mayCompare(g) ? likeness(this.wordsOf(g), now) : 'part';
				if (typeof is === 'number') same.set(g.fileId, is);
				else if (is) part.push(g.fileId);
			} else if (g.size === file.size && now !== 'unread' && (await this.ports.hashOf(file.path)) === g.hash) same.set(g.fileId, 1);
			else if (!this.toldApart(g, file, now) && (this.ports.now() - g.at < REMEMBERED_MS || this.ports.waits(g.fileId) || doubted.includes(g.fileId))) unknown.push(g.fileId);
		}
		const is = { same, part, unknown };
		this.judged.set(file.path, { size: file.size, mtime: file.mtime, is });
		return is;
	}

	/** Whether what kind of file each is says that a new one isn't the missing one with an edit, though their contents can't be compared. */
	private toldApart(g: Gone, file: Entry, now: Words | 'bytes' | 'unread'): boolean {
		if (now === 'unread') return false;
		if (now !== 'bytes') return g.bytes;
		if (!g.bytes) return g.text !== null;
		const [was, is] = [formatOf(g.path), formatOf(file.path)];
		return was !== undefined && is !== undefined && was !== is;
	}

	/**
	 * @description Of files missing here, those that a new one is, whatever its name: their texts are the same with an edit, and each
	 *   is the other's best, as a guess could swap two files. A new file that holds a part of another missing one as well is neither.
	 * @param gone - the records of files missing here
	 * @param fresh - files no record knows
	 * @param movable - whether these two may be one: else it's in doubt
	 * @param tripped - whether the brake stops the deletes of this many: then only moves that are why there are so many count. Else
	 *   nothing happens to any of them unasked.
	 * @returns `pairs`: the moves, some to a file that went up already (`sent`); `doubts`: of the other new files, the missing ones
	 *   that each may be or hold a part of, by its text
	 */
	async explain(gone: readonly TreeRecord[], fresh: readonly Entry[], movable: (rec: TreeRecord, to: string) => boolean, tripped: (gone: readonly TreeRecord[]) => boolean): Promise<{ pairs: { rec: TreeRecord; to: string }[]; doubts: ReadonlyMap<string, readonly string[]> }> {
		await this.missing(gone);
		const recs = new Map(gone.map((rec) => [rec.fileId, rec]));
		const made = [...this.made].flatMap(([path, at]) => {
			const rec = this.ports.tree.get(path);
			return rec && !recs.has(rec.fileId) && this.ports.now() - at < BEFORE_MS ? [{ path, size: rec.size, mtime: rec.mtime }] : [];
		});
		const found = new Map<string, readonly string[]>();
		const alike: { rec: TreeRecord; to: string; share: number }[] = [];
		for (const file of gone.length ? [...fresh, ...made] : []) {
			const { same, part } = await this.alike(file);
			if (same.size || part.length) found.set(file.path, [...same.keys(), ...part]);
			for (const [fileId, share] of same) {
				const rec = recs.get(fileId);
				if (rec && movable(rec, file.path)) alike.push({ rec, to: file.path, share });
			}
		}

		type Pair = (typeof alike)[number];
		const best = (of: (pair: Pair) => unknown, pair: Pair) => alike.every((other) => other === pair || of(other) !== of(pair) || other.share < pair.share);
		let pairs = alike.filter((pair) => best(({ rec }) => rec, pair) && best(({ to }) => to, pair));
		// One that also holds a part of another, unless that one is somewhere else now, is in doubt: until none of the rest does.
		for (let before = -1; before !== pairs.length; ) {
			before = pairs.length;
			const elsewhere = new Set(pairs.map(({ rec }) => rec.fileId));
			const kept: Pair[] = [];
			for (const pair of pairs) if (!(await this.holdsMore(pair, found.get(pair.to)!.filter((id) => !elsewhere.has(id))))) kept.push(pair);
			pairs = kept;
		}
		if (tripped(gone) && tripped(gone.filter((rec) => !pairs.some((pair) => pair.rec === rec)))) pairs = [];
		const moved = new Set(pairs.map(({ rec }) => rec.fileId));

		const taken = new Set([...pairs.map(({ to }) => to), ...made.map(({ path }) => path)]);
		const doubts = new Map([...found].filter(([path]) => !taken.has(path)));
		// Kept, as those that moved are there again from now on: what this one holds of them was taken before that.
		for (const [path, ids] of doubts) await this.doubt(path, { now: this.doubts.get(path)?.now ?? [], always: [...new Set([...(this.doubts.get(path)?.always ?? []), ...ids.filter((id) => moved.has(id))])] });
		return { pairs, doubts };
	}

	/** Whether a file that is `rec` with an edit holds a part of one of these too that `rec` hadn't already. */
	private async holdsMore({ rec, to }: { rec: TreeRecord; to: string }, others: readonly string[]): Promise<boolean> {
		if (!others.length) return false;
		const [was, now] = [this.gone.get(rec.fileId), await this.read({ path: to, size: rec.size, mtime: 0 })];
		return others.some((id) => {
			const other = this.gone.get(id);
			return !other?.text || !was?.text || !(now instanceof Words) || holdsPartOf(this.wordsOf(other), now, this.wordsOf(was));
		});
	}

	/**
	 * @description Why a file that is about to go up as a new one may not yet, and what to do; null: nothing says that it isn't one.
	 *   Asked again each time, as it's written to, or as what was missing is back.
	 */
	async why(file: Entry): Promise<string | null> {
		const { same, part, unknown } = await this.alike(file);
		await this.doubt(file.path, { now: [...same.keys(), ...part, ...unknown], always: this.doubts.get(file.path)?.always ?? [] });
		const [first, ...more] = this.mayBe(file.path).flatMap((id) => this.gone.get(id) ?? []);
		if (!first) return null;
		const which = `"${first.path}"${more.length ? ` (or ${more.length} other${more.length > 1 ? 's' : ''})` : ''}`;
		if (this.ports.waits(first.fileId)) return `It may be ${which}, which was deleted in the vault or closed to this workspace, or hold a part of it. It's moved to .oxidian/unsaved once that can be done. Every pass tries again.`;
		// (Once its delete went up, or it moved, the missing one can't be put back like that.)
		const back = this.ports.tree.byFile(first.fileId)?.path === first.path ? ` If it is that file, move it back there, run \`oxidian flush\`, and then move it again without changing it in the same step.` : '';
		return `It may be ${which}, which went missing here, or hold a part of it, and not everyone who can see this folder may be allowed to read that.${back} If everyone may read it, run \`oxidian flush --allow-new\`.`;
	}

	/** Whether a new file is held by a doubt: the missing ones it may be. */
	mayBe(path: string): string[] {
		const doubt = this.doubts.get(path);
		return doubt ? [...new Set([...doubt.now, ...doubt.always])] : [];
	}

	/** The new files that may be this missing one, as last judged. */
	newOnes(fileId: string): string[] {
		return [...this.doubts.keys()].filter((path) => this.mayBe(path).includes(fileId));
	}

	/** A new file goes up from here now. (Only the last ones are kept: many at once are no file that was edited and moved.) */
	async sent(path: string): Promise<void> {
		this.doubts.delete(path);
		this.made.delete(path);
		for (const [other, at] of this.made) if (this.made.size >= MADE_MAX || this.ports.now() - at >= BEFORE_MS) this.made.delete(other);
		this.made.set(path, this.ports.now());
		await this.save();
	}

	/** A file or folder was moved here. */
	async moved(from: string, to: string): Promise<void> {
		const inside = [...this.doubts].filter(([path]) => within(path, from));
		for (const [path, doubt] of inside) {
			this.doubts.delete(path);
			this.doubts.set(to + path.slice(from.length), doubt);
		}
		if (inside.length) await this.save();
	}

	/** @description A scan has judged every new file: those that are gone again are forgotten, and what they may have been is as if gone just now. */
	async settle(onDisk: ReadonlySet<string>): Promise<void> {
		this.judged.clear();
		const over: string[] = [];
		for (const path of this.doubts.keys()) {
			// (One that can't be looked at may still be there: its folder is a link for a while, say.)
			if (!onDisk.has(path) && (await this.ports.fs.stat(path).then(() => true, () => false))) over.push(path);
		}
		for (const path of over) {
			for (const id of this.mayBe(path)) if (this.gone.has(id)) this.gone.get(id)!.left = this.ports.now();
			this.doubts.delete(path);
		}
		if (over.length) await this.save();
	}

	// ── Inside ──

	private async doubt(path: string, doubt: Doubt): Promise<void> {
		if (JSON.stringify(doubt) === JSON.stringify(this.doubts.get(path) ?? { now: [], always: [] })) return;
		if (doubt.now.length || doubt.always.length) this.doubts.set(path, doubt);
		else this.doubts.delete(path);
		await this.save();
	}

	private async stillMissing(): Promise<Gone[]> {
		const now = this.ports.now();
		const named = new Set([...this.doubts.keys()].flatMap((path) => this.mayBe(path)));
		const out: Gone[] = [];
		let dropped = false;
		for (const g of [...this.gone.values()]) {
			const rec = this.ports.tree.byFile(g.fileId);
			const missing = !rec || (await this.isMissing(rec.path));
			if ((rec && missing) || this.ports.waits(g.fileId)) g.left = now;
			const news = now - g.left < REMEMBERED_MS;
			if (missing && (news || named.has(g.fileId))) out.push(g);
			// Here again (put back, moved, or come down once more), or long gone. Not while a new file waits that may be it.
			else if (!named.has(g.fileId)) {
				this.gone.delete(g.fileId);
				this.words.delete(g.fileId);
				dropped = true;
			}
		}
		if (dropped) {
			this.judged.clear();
			await this.saveGone();
		}
		return out;
	}

	/** (One that can't be looked at counts as missing: that only holds more back.) */
	private async isMissing(path: string): Promise<boolean> {
		const known = this.looked.get(path);
		if (known && Math.abs(this.ports.now() - known.at) < LOOKED_MS) return known.missing;
		if (this.looked.size >= 10_000) this.looked.clear();
		const missing = !(await this.ports.fs.stat(path).catch(() => null));
		this.looked.set(path, { at: this.ports.now(), missing });
		return missing;
	}

	private wordsOf(g: Gone): Words {
		let words = this.words.get(g.fileId);
		if (!words) this.words.set(g.fileId, (words = new Words(g.text!)));
		return words;
	}

	private mayCompare(g: Gone): boolean {
		if (this.ports.now() - this.compared.since >= REMEMBERED_MS) this.compared = { since: this.ports.now(), pairs: 0 };
		this.compared.pairs += this.wordsOf(g).size;
		return this.compared.pairs <= COMPARED_MAX;
	}

	/** Its words; `bytes`: no text; `unread`: a text too long to compare, or it can't be read. */
	private async read(file: Entry): Promise<Words | 'bytes' | 'unread'> {
		try {
			if (file.size <= TEXT_MAX) {
				const text = await this.ports.fs.readText(file.path);
				return text.includes('\0') || (formatOf(file.path) && text.includes('\ufffd')) ? 'bytes' : new Words(text);
			}
			for await (const piece of this.ports.fs.read(file.path)) return piece.subarray(0, 8_000).includes(0) ? 'bytes' : 'unread';
			return 'unread';
		} catch {
			// RECOVER: it's in doubt. Its own look says that it can't be read.
			return 'unread';
		}
	}

	private saveGone(): Promise<void> {
		return this.ports.store.set(GONE, [...this.gone.values()]);
	}

	private save(): Promise<void> {
		return this.ports.store.set(IN_DOUBT, { doubts: [...this.doubts], made: [...this.made] });
	}
}
