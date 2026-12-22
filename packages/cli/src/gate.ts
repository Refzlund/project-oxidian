/*
	──────────────────────────────
	   What goes up, and when
	──────────────────────────────
	Agents leave half-written files, build output and now and then a login lying in a folder. `Gate` decides, for each file
	about to be sent, whether it goes, waits, or never goes as it is (`Ports.outgoing`), and which paths this machine leaves
	alone altogether (`Ports.ignored`). Whatever is refused is told to the agent with what to do about it: a file that
	silently stays behind is lost when the machine goes.
*/
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentNameProblem, agentPathProblem, BUILT_IN_IGNORES, IGNORE_FILE, ignoredBy, parseIgnore, secretIn, type IgnoreRule } from '@oxidian/paths';
import { LIMITS } from '@oxidian/protocol';
import type { Outgoing, Stat } from '@oxidian/sync-client';
import { cannotHold } from './disk';

/** Folders tools fill with what they make, left out only beside one of a project's own files: `build` may be a folder of notes. */
const OUTPUT_FOLDERS = new Set(['build', 'dist', 'out', 'target', 'coverage', 'venv', 'env', 'vendor', 'obj', 'bin']);
const PROJECT_FILES = new Set(['package.json', 'Cargo.toml', 'pyproject.toml', 'requirements.txt', 'setup.py', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'go.mod', 'CMakeLists.txt', 'Makefile', 'composer.json', 'Gemfile']);

const NAMED_AFTER_PROJECT = (name: string): boolean => PROJECT_FILES.has(name) || /\.(csproj|fsproj|sln)$/.test(name);

/** Text looked at for logins: this much of a file at a time, each piece starting inside the last. */
const PIECE_OVERLAP = 4096;

export interface GateOptions {
	root: string;
	read: (path: string) => AsyncIterable<Uint8Array>;
	now?: () => number;
	/** Largest file sent, in bytes. */
	fileMax?: number;
	platform?: NodeJS.Platform;
	/** What of a path is there already, whose names weren't chosen here: the workspace's folders, and the file itself (`agentPathProblem`). */
	known?: (path: string) => readonly string[];
	quietMs?: number;
	everyMs?: number;
}

/** A path this machine leaves alone, and why, for `status`. */
export interface LeftOut {
	path: string;
	why: string;
}

export class Gate {
	private rules: IgnoreRule[] = [...BUILT_IN_IGNORES];
	private ignoreText = '';
	/** Output folders found beside a project's files in the last look at the disk. */
	private outputs = new Set<string>();
	/** Vault files this computer can't hold, as they were met, and why. Tried again after a restart. */
	readonly unholdable = new Map<string, string>();
	/** Each file as last asked about: since when it is as it is, and whether it was let through like that. */
	private readonly seen = new Map<string, Stat & { since: number; sent: boolean }>();
	/** When a file's content was last let through. */
	private readonly sentAt = new Map<string, number>();
	/** What is wrong with a file's content, by the file as it was read (null: nothing). */
	private readonly read = new Map<string, Stat & { why: string | null }>();
	/** `flush` is waiting: a file that changes all the time then goes as soon as it's quiet. */
	hurry = false;

	constructor(private readonly options: GateOptions) {}

	private now(): number {
		return (this.options.now ?? Date.now)();
	}

	// ── Left alone ──

	/** Reads `.oxidianignore` again. Returns whether it changed. */
	async refresh(): Promise<boolean> {
		let text = '';
		try {
			text = await readFile(join(this.options.root, IGNORE_FILE), 'utf8');
		} catch (e) {
			// Any other reason must stop the pass: what it should leave alone would go up.
			if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
		}
		if (text === this.ignoreText) return false;
		this.ignoreText = text;
		this.rules = [...BUILT_IN_IGNORES, ...parseIgnore(text)];
		return true;
	}

	/** Takes note of the project files and folders the last look at the disk found. */
	learn(files: readonly { path: string }[], folders: Iterable<string>): void {
		const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
		const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
		const projects = new Set(files.filter((f) => NAMED_AFTER_PROJECT(nameOf(f.path))).map((f) => parentOf(f.path)));
		// Those known already aren't walked into any more, but stay while their project does.
		const kept = [...this.outputs].filter((path) => projects.has(parentOf(path)));
		const found = projects.size ? [...folders].filter((path) => OUTPUT_FOLDERS.has(nameOf(path)) && projects.has(parentOf(path)) && !this.takenBackIn(path)) : [];
		this.outputs = new Set([...kept.filter((path) => !this.takenBackIn(path)), ...found]);
	}

	/** Whether `.oxidianignore` names a folder with `!`, which an output folder heeds as any other built-in rule does. */
	private takenBackIn(folder: string): boolean {
		const back = this.rules.filter((r) => r.negated).map((r) => ({ ...r, negated: false }));
		return ignoredBy(back, folder, true) !== null;
	}

	/** `Ports.ignored`, and what the disk doesn't walk into (`folder`). */
	ignored = (path: string, folder = false): boolean => {
		if (ignoredBy(this.rules, path, folder)) return true;
		if (this.outputs.size) for (let at = path.length; at > 0; at = path.lastIndexOf('/', at - 1)) if (this.outputs.has(path.slice(0, at))) return true;
		if (this.unholdable.has(path)) return true;
		const problem = cannotHold(path, this.options.platform);
		if (problem && !path.startsWith('.')) this.unholdable.set(path, problem);
		return problem !== null;
	};

	/** What was left out of the last look for a reason an agent might not expect. */
	leftOut(repos: readonly string[]): LeftOut[] {
		return [
			...repos.map((path) => ({ path, why: 'A Git repository: its own remote keeps it, not the vault.' })),
			...[...this.outputs].map((path) => ({ path, why: `Build output of the project beside it. A line \`!/${path}/\` in ${IGNORE_FILE} syncs it.` })),
			...[...this.unholdable].map(([path, why]) => ({ path, why }))
		];
	}

	// ── Going up ──

	/** `Ports.outgoing`. */
	outgoing = async (path: string, stat: Stat): Promise<Outgoing> => {
		const name = pathRefusal(path, this.options.known?.(path));
		if (name) return { refuse: name };
		const max = this.options.fileMax ?? LIMITS.agentFileMax;
		if (stat.size > max) return { refuse: `It is ${megabytes(stat.size)}, over the ${megabytes(max)} this machine sends. Keep it somewhere else, or join again with --max-file <MB>.` };

		// The engine asks again by itself, until it goes.
		if (this.waitFor(path, stat) > 0) return 'wait';
		const why = await this.content(path, stat);
		if (why) return { refuse: why };
		const seen = this.seen.get(path)!;
		if (!seen.sent) {
			seen.sent = true;
			this.sentAt.set(path, this.now());
		}
		return 'send';
	};

	/** How long a file waits yet: until nothing wrote to it for a while, and not again too soon after it last went. */
	private waitFor(path: string, stat: Stat): number {
		const now = this.now();
		let seen = this.seen.get(path);
		if (!seen || seen.size !== stat.size || seen.mtime !== stat.mtime) {
			// Its own time says how long it has been quiet, unless it's in the future (a clock put right, an unpacked file).
			seen = { ...stat, since: stat.mtime <= now ? stat.mtime : now, sent: false };
			this.seen.set(path, seen);
		}
		// Let through as it is already: asked again by another way of sending the same thing.
		if (seen.sent) return 0;
		const quiet = seen.since + (this.options.quietMs ?? LIMITS.agentQuietMs) - now;
		const last = this.sentAt.get(path);
		const often = this.hurry || last === undefined ? 0 : last + (this.options.everyMs ?? LIMITS.agentFileEveryMs) - now;
		return Math.max(0, quiet, often);
	}

	/** Why a file's content must not go up, or null. Read once per content. */
	private async content(path: string, stat: Stat): Promise<string | null> {
		const known = this.read.get(path);
		if (known && known.size === stat.size && known.mtime === stat.mtime) return known.why;
		const kind = await loginIn(this.options.read(path));
		const why = kind && `It holds ${kind}. Take that out (and treat it as leaked if it went anywhere else), or list the file in ${IGNORE_FILE}.`;
		this.read.set(path, { size: stat.size, mtime: stat.mtime, why });
		return why;
	}

	/** Forgets files that are gone, so a long run doesn't keep every name there ever was. */
	forget(present: ReadonlySet<string>): void {
		for (const map of [this.seen, this.sentAt, this.read]) for (const path of map.keys()) if (!present.has(path)) map.delete(path);
	}
}

const megabytes = (bytes: number): string => `${Math.ceil(bytes / 1024 / 1024)} MB`;

/** Why a file can't go to the vault under its name, or null. `known`: see `GateOptions`. */
export function pathRefusal(path: string, known: readonly string[] = []): string | null {
	switch (agentPathProblem(path, known)) {
		case null:
			return null;
		case 'secret':
			return `Its name says it holds a login, and those never go to the vault. Keep it outside this folder, or list it in ${IGNORE_FILE}.`;
		case 'hidden':
			return `Names that start with a dot never go to the vault. Rename it, keep it outside this folder, or list it in ${IGNORE_FILE}.`;
		case 'unsafe': {
			const parts = path.split('/');
			const part = parts.find((_, i) => agentPathProblem(parts.slice(0, i + 1).join('/'), known) === 'unsafe') ?? path;
			return `Not every computer of the vault can hold it: "${part}" ${agentNameProblem(part) ?? 'isn\'t a name'}. Rename it.`;
		}
	}
}

/** What login a file's text holds, or null; a file with a zero byte near its start isn't text. */
async function loginIn(pieces: AsyncIterable<Uint8Array>): Promise<string | null> {
	const decoder = new TextDecoder();
	let tail = '';
	let first = true;
	for await (const piece of pieces) {
		if (first && piece.subarray(0, 8192).includes(0)) return null;
		first = false;
		const text = tail + decoder.decode(piece, { stream: true });
		const kind = secretIn(text);
		if (kind) return kind;
		tail = text.slice(-PIECE_OVERLAP);
	}
	return null;
}
