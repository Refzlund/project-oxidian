import type { LocalStore } from './ports';

/** Where the paths are kept, so a note made empty offline keeps its mark across a restart before it goes up. */
const KEY = 'made-empty';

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
 *   Side effects: each change is saved to the store, in order (`settled` waits for the last).
 */
export class MadeEmpty {
	private paths: string[] = [];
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
		if (!this.has(path)) return;
		this.paths = this.paths.filter((p) => p !== path);
		this.save();
	}

	/** A file renamed (`from` and `to` paths), or a folder (both ending in `/`): its marks move with it. */
	moved(from: string, to: string): void {
		const folder = from.endsWith('/');
		const next = this.paths.map((p) => (p === from ? to : folder && p.startsWith(from) ? to + p.slice(from.length) : p));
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
