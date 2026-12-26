import { realClock, SyncEngine, type Clock, type DeletedBy, type Ports, type SyncProgress } from '@oxidian/sync-client';
import { offline, online, World, type TestDevice } from './harness';

/** Another program's deletes are waited for so long (`ANOTHER_QUIET_MS`), and none for longer than this (`LONGEST_WAIT_MS`). */
const QUIET = 10_000;
const LONGEST = 600_000;

/**
 * Arthur's laptop, and his PC on which Obsidian tells of everything as the real one does: of what sync itself writes and deletes too, and of who deleted
 * a file. (On the other devices of these tests nothing tells of sync's own work.)
 */
export class TellingPc {
	world!: World;
	pc!: TestDevice;
	laptop!: TestDevice;
	/** What he was asked about, each time that the question was told. */
	asked: SyncProgress['missing'][] = [];
	/** Another program's quiet time, and the longest that any file waits: shorter than theirs. */
	quiet = 1_500;
	longest = LONGEST;
	/** How far the PC's clock is ahead. */
	ahead = 0;
	/** How many times as fast as a real one the PC's clock runs, once Obsidian is opened anew: with it all of its waits, each as long as in truth by that clock. */
	pace = 1;
	/** Nothing that the PC asks of the server gets there. */
	cut = false;
	private readonly by = new Map<string, DeletedBy>();
	/** What was made in Obsidian here, or got its name there: by him, a plugin or sync. All else is another program's. */
	private readonly made = new Set<string>();
	/** Whether Obsidian tells apart who makes a file. */
	knowsMakers = true;
	private fetch!: Ports['fetch'];

	async start(): Promise<void> {
		this.world = new World();
		this.laptop = await this.world.setup('Arthur');
		await online(this.laptop);
		this.pc = await this.world.join(await this.laptop.engine.api.invite('device'), 'Arthur', 'PC');
		this.fetch = (this.pc.engine as unknown as { ports: Ports }).ports.fetch;
		this.listen();
		await this.opened();
	}

	/** Obsidian tells of what sync does to a file within the call that does it. */
	private listen(): void {
		const { fs } = this.pc;
		const calls = fs as unknown as Record<string, (path: string, ...more: unknown[]) => Promise<unknown>>;
		for (const name of ['write', 'writeText', 'replaceText'] as const) {
			const write = calls[name].bind(fs);
			calls[name] = async (path, ...more) => {
				const had = fs.files.has(path);
				this.made.add(path);
				const wrote = await write(path, ...more);
				if (wrote !== false && wrote !== null) this.told(typeof wrote === 'string' ? wrote : path, had);
				return wrote;
			};
		}
		const remove = calls.remove.bind(fs);
		calls.remove = async (path, ...more) => {
			const had = fs.files.has(path);
			this.by.set(path, 'under way');
			const done = await remove(path, ...more);
			if (had) this.pc.engine.fileDeleted(path);
			this.by.set(path, 'here');
			return done;
		};
	}

	private told(path: string, had: boolean): void {
		this.by.delete(path);
		if (had) this.pc.engine.fileChanged(path);
		else this.pc.engine.fileCreated(path, this.pc.fs.files.get(path)?.bytes.length ?? 0);
	}

	/** Obsidian is closed on the PC, and opened again after `meanwhile`. */
	async opened(meanwhile: () => unknown = () => {}): Promise<void> {
		if (this.pc.online) await offline(this.pc);
		await meanwhile();
		this.asked = [];
		this.by.clear();
		this.made.clear();
		const { ports } = this.pc.engine as unknown as { ports: Ports };
		this.pc.engine = new SyncEngine({
			...ports,
			fetch: ((url: string, init?: RequestInit) => (this.cut ? Promise.reject(new TypeError('no network')) : this.fetch(url, init))) as Ports['fetch'],
			clock: this.clock(),
			deletedBy: (path) => this.by.get(path) ?? 'another',
			madeBy: (path) => (!this.knowsMakers ? null : this.made.has(path) ? 'here' : 'another')
		});
		this.pc.engine.on('paused', () => this.asked.push(this.pc.engine.progress.missing));
		await online(this.pc);
		await this.world.settle();
	}

	private clock(): Clock {
		const [began, { pace }] = [realClock.now(), this];
		return {
			now: () => began + (realClock.now() - began) * pace + this.ahead,
			after: (ms, fn) => realClock.after((ms === QUIET ? this.quiet : ms === LONGEST ? this.longest : ms) / pace, fn)
		};
	}

	/** Obsidian ends on the PC without a word, and is opened again: its store holds what was written until then. */
	async killed(meanwhile: () => unknown = () => {}): Promise<void> {
		const { data } = this.pc.store as unknown as { data: Map<string, unknown> };
		const was = structuredClone([...data]);
		const cut = this.cut;
		this.cut = true;
		await offline(this.pc);
		data.clear();
		for (const [key, value] of was) data.set(key, value);
		this.cut = cut;
		await this.opened(meanwhile);
	}

	/** Files are gone from the PC's disk, and Obsidian tells of each. */
	gone(paths: readonly string[], who: 'another' | 'here'): void {
		for (const path of paths) this.pc.fs.files.delete(path);
		for (const path of paths) {
			if (who === 'here') this.by.set(path, 'here');
			else this.by.delete(path);
			this.pc.engine.fileDeleted(path);
		}
	}

	/** A program makes a file on the PC, or writes it; or, in Obsidian, he or a plugin does. */
	make(path: string, text: string, isHere = false): void {
		const had = this.pc.fs.files.has(path);
		if (isHere) this.made.add(path);
		else this.made.delete(path);
		this.pc.fs.put(path, text);
		this.told(path, had);
	}

	/** A program wrote a file that was there, and Obsidian tells of it. */
	wrote(path: string): void {
		this.made.delete(path);
		this.told(path, true);
	}

	/** A person or a plugin gives a file another name in Obsidian. */
	renames(from: string, to: string): void {
		const { files } = this.pc.fs;
		files.set(to, files.get(from)!);
		files.delete(from);
		this.made.add(to);
		this.pc.engine.fileRenamed(from, to);
	}

	/** Another program gives a file on the PC another name, which Obsidian takes for a delete and a new file: it tells of this one first, or of neither. */
	moves(pairs: readonly (readonly [from: string, to: string])[], first: 'deleted' | 'made' | null = 'deleted'): void {
		const { files } = this.pc.fs;
		for (const [from, to] of pairs) {
			const file = files.get(from)!;
			files.delete(from);
			files.set(to, file);
		}
		for (const [from] of pairs) this.by.delete(from);
		const tells = [() => pairs.forEach(([from]) => this.pc.engine.fileDeleted(from)), () => pairs.forEach(([, to]) => this.told(to, false))];
		if (first) for (const tell of first === 'made' ? tells.reverse() : tells) tell();
	}

	/** Files that are on both devices and on the server. */
	async fill(files: Record<string, string>): Promise<void> {
		for (const [path, text] of Object.entries(files)) this.laptop.fs.put(path, text);
		await this.world.settle();
		await this.pc.engine.syncNow();
	}

	/** All that waits on the PC has had its time, and everybody has what came of it. */
	async waited(): Promise<void> {
		for (let i = 0; i < 2; i++) {
			await this.pc.engine.idle();
			await Bun.sleep(this.quiet + 300);
			await this.world.settle();
		}
	}

	get state() {
		return this.pc.engine.progress.state;
	}
}

/** Files whose names no other has, each with its own text. */
export const named = (folder: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${folder}/${folder.toLowerCase().replaceAll('/', ' ')} ${i}.${i % 3 ? 'md' : 'csv'}`);
/** (Each has a size of its own: many are written in one millisecond.) */
export const textOf = (path: string): string => `the text of ${path}, ${'.'.repeat([...path].reduce((n, letter) => (n * 31 + letter.charCodeAt(0)) % 9973, 7) % 1009)}\n`;
export const withTexts = (paths: readonly string[]): Record<string, string> => Object.fromEntries(paths.map((path) => [path, textOf(path)]));
export const has = (d: TestDevice, paths: readonly string[]): number => paths.filter((path) => d.fs.files.has(path)).length;

/** What the server has, by where it is: the ids of the files. */
export async function onServer(d: TestDevice, part = ''): Promise<Record<string, string>> {
	const { files } = await d.engine.api.snapshot();
	return Object.fromEntries(files.filter((f) => !f.deleted && f.path.startsWith(part)).map((f) => [f.path, f.fileId]));
}
