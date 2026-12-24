import type { FileId } from '@oxidian/protocol';
import type { LocalStore } from './ports';

/** Where the paths are kept, so a note made empty offline keeps its mark across a restart before it goes up. */
const KEY = 'made-empty';
/** Before a path: which file the one there was, that was deleted elsewhere while it was written in here (`MadeEmpty.stays`). */
const WAS = 'was:';
/** In place of that file: one that is closed to this person by now (`MadeEmpty.closed`). No file's id is empty. */
const CLOSED = '';

/**
 * More than this many unsent marks (notes made empty and never sent: excluded, or deleted unseen) drops the oldest,
 * so the list can't grow without end.
 */
const MAX = 500;

/**
 * @description The vault's new notes that Obsidian made EMPTY (its "New note"), by path, until their first upload.
 *   The server holds a note made empty from others while it's typed (its owner's typing hold); judged from the
 *   first upload's text alone, a note typed into before this device read it would take the one-second hold
 *   instead, and its typed name and first words could leave before `Private: true` is added. So the mark travels
 *   with that upload (`madeEmpty` on the note op) whatever the note holds by then. It follows the note's renames
 *   (typing a new note's name renames it), and is forgotten once the note is on the server or deleted.
 *   Kept with them, for just as long: which file one was that comes back as a new one (`stays`).
 *   Side effects: each change is saved to the store, in order (`settled` waits for the last).
 */
export class MadeEmpty {
	private paths: string[] = [];
	private readonly was = new Map<string, FileId>();
	private saving: Promise<void> = Promise.resolve();

	/** `report`: hears a failed save (the marks in memory still count for this session). */
	constructor(
		private readonly store: LocalStore,
		private readonly report: (error: unknown) => void
	) {}

	/** Reads the marks saved last time (keeping any made since the engine started, while it loaded). */
	async load(): Promise<void> {
		const saved = (await this.store.get<string[]>(KEY)) ?? [];
		this.paths = [...new Set([...saved, ...this.paths])].slice(-MAX);
		for (const key of await this.store.keys(WAS)) {
			const fileId = await this.store.get<FileId>(key);
			if (fileId !== undefined && !this.was.has(key.slice(WAS.length))) this.was.set(key.slice(WAS.length), fileId);
		}
	}

	/**
	 * @description The file at `path` was deleted elsewhere, and stays with what was written in it here: it goes up as a new one, which says
	 *   which it was (`CommitOp.was`), so that it opens to nobody that one was closed to.
	 * → KEY: to be waited for before its record goes. Were Obsidian to end in between, it would be any new file at the next start.
	 */
	async stays(path: string, fileId: FileId): Promise<void> {
		this.setWas(path, fileId);
		await this.saving;
	}

	/**
	 * The file at `path` is one that was closed to this person, under another name: it isn't theirs to send (`mayComeBack`). To be waited for,
	 * as `stays`.
	 */
	async closed(path: string): Promise<void> {
		this.setWas(path, CLOSED);
		await this.saving;
	}

	/** Whether the file at `path` is one that was deleted elsewhere (`stays`) and isn't sent yet, or was closed (`closed`). */
	isBack(path: string): boolean {
		return this.was.has(path);
	}

	isClosed(path: string): boolean {
		return this.was.get(path) === CLOSED;
	}

	/** What a new file at `path` says of itself. */
	word(path: string): { was?: FileId } {
		const was = this.was.get(path);
		return was ? { was } : {};
	}

	/** What the file at `path` holds goes to another name (a conflict copy), or may: it is the same there. */
	copied(path: string, to: string): void {
		const was = this.was.get(path);
		if (was !== undefined) this.setWas(to, was);
	}

	private setWas(path: string, fileId: FileId | null): void {
		if (fileId === null ? !this.was.delete(path) : this.was.get(path) === fileId) return;
		if (fileId !== null) this.was.set(path, fileId);
		this.saving = this.saving.then(() => (fileId === null ? this.store.delete(WAS + path) : this.store.set(WAS + path, fileId))).catch(this.report);
	}

	has(path: string): boolean {
		return this.paths.includes(path);
	}

	/** Marks `path` as made empty (the oldest mark goes past `MAX`). */
	add(path: string): void {
		if (this.has(path)) return;
		this.paths.push(path);
		if (this.paths.length > MAX) this.paths.shift();
		this.save();
	}

	/** The note's first upload was taken, or it was deleted: no mark any more. */
	forget(path: string): void {
		this.setWas(path, null);
		if (!this.has(path)) return;
		this.paths = this.paths.filter((p) => p !== path);
		this.save();
	}

	/** A file renamed (`from` and `to` paths), or a folder (both ending in `/`): its marks move with it. */
	moved(from: string, to: string): void {
		const folder = from.endsWith('/');
		const now = (p: string) => (p === from ? to : folder && p.startsWith(from) ? to + p.slice(from.length) : p);
		for (const [path, fileId] of [...this.was]) {
			if (now(path) === path) continue;
			this.setWas(path, null);
			this.setWas(now(path), fileId);
		}
		const next = this.paths.map(now);
		if (next.every((p, i) => p === this.paths[i])) return;
		this.paths = next;
		this.save();
	}

	/** Resolves once every change so far is saved. */
	settled(): Promise<void> {
		return this.saving;
	}

	private save(): void {
		const paths = [...this.paths];
		// → GOTCHA: chained, so an older list never lands after a newer one; a failure is reported and the chain goes
		//   on, or every later save would be skipped.
		this.saving = this.saving.then(() => this.store.set(KEY, paths)).catch(this.report);
	}
}
