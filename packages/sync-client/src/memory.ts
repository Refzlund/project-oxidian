import { LANDING_TRIES, sameStat } from './landing';
import type { Entry, Landing, LocalStore, Stat, VaultFs } from './ports';

/**
 * An in-memory vault, for tests and for trying the engine without Obsidian. `caseInsensitive` behaves like
 * Windows and macOS: `Plan.md` and `plan.md` are the same file, and the name keeps the case it was made with.
 */
export class MemoryFs implements VaultFs {
	readonly files = new Map<string, { bytes: Uint8Array; mtime: number }>();
	readonly trash: string[] = [];
	private tick = 1;

	constructor(
		private readonly now: () => number = () => Date.now(),
		private readonly caseInsensitive = false
	) {}

	private stamp() {
		return Math.max(this.now(), this.tick++);
	}

	/** The stored name for a path, which on a case-insensitive vault may differ in case. */
	private key(path: string): string {
		if (!this.caseInsensitive || this.files.has(path)) return path;
		const lower = path.toLowerCase();
		for (const k of this.files.keys()) if (k.toLowerCase() === lower) return k;
		return path;
	}

	private get(path: string) {
		return this.files.get(this.key(path));
	}

	private set(path: string, bytes: Uint8Array): void {
		this.files.set(this.key(path), { bytes, mtime: this.stamp() });
	}

	async list(): Promise<Entry[]> {
		const repos = this.gitRepos();
		return [...this.files]
			.filter(([path]) => !repos.some((r) => path === r || path.startsWith(r + '/')) && !path.split('/').includes('node_modules'))
			.map(([path, f]) => ({ path, size: f.bytes.length, mtime: f.mtime }));
	}
	gitRepos(): string[] {
		const repos = new Set<string>();
		for (const path of this.files.keys()) {
			const i = path.split('/').indexOf('.git');
			if (i >= 0) repos.add(path.split('/').slice(0, i).join('/'));
		}
		return [...repos];
	}
	async isRepo(folder: string): Promise<boolean> {
		const git = `${folder}/.git`;
		return [...this.files.keys()].some((path) => path === git || path.startsWith(git + '/'));
	}
	async stat(path: string): Promise<Stat | null> {
		const f = this.get(path);
		return f ? { size: f.bytes.length, mtime: f.mtime } : null;
	}
	async *read(path: string): AsyncIterable<Uint8Array> {
		const f = this.get(path);
		if (!f) throw new Error(`no such file: ${path}`);
		for (let i = 0; i < f.bytes.length; i += 65536) yield f.bytes.subarray(i, i + 65536);
	}
	async readText(path: string): Promise<string> {
		const f = this.get(path);
		if (!f) throw new Error(`no such file: ${path}`);
		return new TextDecoder().decode(f.bytes);
	}
	async write(path: string, pieces: AsyncIterable<Uint8Array>, where?: () => Promise<Landing | null>): Promise<string | null> {
		const parts: Uint8Array[] = [];
		for await (const p of pieces) parts.push(p.slice());
		const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
		let o = 0;
		for (const p of parts) {
			bytes.set(p, o);
			o += p.length;
		}
		if (!where) {
			this.set(path, bytes);
			return path;
		}
		for (let i = 0; i < LANDING_TRIES; i++) {
			const to = await where();
			if (!to) return null;
			if (!sameStat(await this.stat(to.path), to.over)) continue;
			this.set(to.path, bytes);
			return to.path;
		}
		throw new Error(`${path} kept changing`);
	}
	async writeText(path: string, text: string): Promise<void> {
		this.set(path, new TextEncoder().encode(text));
	}
	async replaceText(path: string, expected: string | null, text: string): Promise<boolean> {
		const now = this.get(path) ? await this.readText(path) : null;
		if (now !== expected) return false;
		await this.writeText(path, text);
		return true;
	}
	async rename(from: string, to: string): Promise<void> {
		const key = this.key(from);
		const f = this.files.get(key);
		if (!f) throw new Error(`no such file: ${from}`);
		this.files.delete(key);
		this.files.set(this.key(to), f);
	}
	async remove(path: string, trash: boolean): Promise<void> {
		const key = this.key(path);
		if (this.files.delete(key) && trash) this.trash.push(key);
	}

	// Test helpers: what a user or another app would do to the vault.
	put(path: string, content: string | Uint8Array): void {
		this.set(path, typeof content === 'string' ? new TextEncoder().encode(content) : content);
	}
	text(path: string): string | undefined {
		const f = this.get(path);
		return f ? new TextDecoder().decode(f.bytes) : undefined;
	}
}

export class MemoryStore implements LocalStore {
	readonly data = new Map<string, unknown>();
	async get<T>(key: string): Promise<T | undefined> {
		return structuredClone(this.data.get(key)) as T | undefined;
	}
	async set(key: string, value: unknown): Promise<void> {
		this.data.set(key, structuredClone(value));
	}
	async delete(key: string): Promise<void> {
		this.data.delete(key);
	}
	async keys(prefix: string): Promise<string[]> {
		return [...this.data.keys()].filter((k) => k.startsWith(prefix));
	}
}
