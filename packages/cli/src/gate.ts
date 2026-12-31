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
import { agentNameProblem, agentPathProblem, BUILT_IN_IGNORES, chosenHidden, foldPath, IGNORE_FILE, ignoredBy, parseIgnore, remembered, secretsIn, type IgnoreRule } from '@oxidian/paths';
import { LIMITS } from '@oxidian/protocol';
import type { Outgoing, Stat } from '@oxidian/sync-client';
import { cannotHold } from './disk';

/** Folders tools fill with what they make, left out only beside one of a project's own files: `build` may be a folder of notes. */
const OUTPUT_FOLDERS = new Set(['build', 'dist', 'out', 'target', 'coverage', 'venv', 'env', 'vendor', 'obj', 'bin']);
const PROJECT_FILES = new Set(['package.json', 'Cargo.toml', 'pyproject.toml', 'requirements.txt', 'setup.py', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'go.mod', 'CMakeLists.txt', 'Makefile', 'composer.json', 'Gemfile']);

const NAMED_AFTER_PROJECT = (name: string): boolean => PROJECT_FILES.has(name) || /\.(csproj|fsproj|sln)$/.test(name);

/** Text looked at for logins: this much of a file at a time, each piece starting inside the last. */
const PIECE_OVERLAP = 4096;

/** Folders whose output folder is remembered, at most (`Gate.outputOf`). */
const OUTPUTS_MAX = 20_000;

/** What one set of rules says of a path (`remembered`). */
type Ignores = ReturnType<typeof remembered>;

const NONE: readonly string[] = [];
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export interface GateOptions {
	root: string;
	read: (path: string) => AsyncIterable<Uint8Array>;
	/** Every path this machine synced, whether or not it's on the disk now. */
	synced?: () => Iterable<string>;
	/** The text of a file as last synced, or null when it isn't known: a login it held already may stay in it. */
	lastSynced?: (path: string) => Promise<string | null>;
	now?: () => number;
	/** Largest file sent, in bytes. */
	fileMax?: number;
	platform?: NodeJS.Platform;
	/** What of a path is there already, whose names weren't chosen here: the workspace's folders, and the file itself (`agentPathProblem`). */
	known?: (path: string) => readonly string[];
	/** The hidden folders the workspace was given now (`AgentHidden.hidden`). */
	hidden?: () => readonly string[];
	quietMs?: number;
	everyMs?: number;
}

/** A path this machine leaves alone, and why, for `status`. */
export interface LeftOut {
	path: string;
	why: string;
}

export class Gate {
	/** What `.oxidianignore` says. */
	private ownRules: IgnoreRule[] = [];
	private ignoreText = '';
	/** What all rules say, the built-in ones before those; and what the `!` ones among them name. */
	private byRules = remembered(BUILT_IN_IGNORES);
	private byBack = remembered([]);
	/** What the rules inside each hidden folder this workspace was given say (`rulesFor`). */
	private readonly inHidden = new Map<string, Ignores>();
	/**
	 * Folders with a project's file in them, on the disk or synced, now or earlier in this run.
	 * → KEY: an output folder is known by its name and by this alone, never by being on the disk. A build cleaned away
	 *   (`rm -rf dist`) would otherwise look like files deleted from the vault, or come down again.
	 */
	private readonly projects = new Set<string>();
	/** The output folder each folder is in or is (`outputAround`), for the rules and projects there are now. */
	private readonly outputOf = new Map<string, string | null>();
	/** Output folders the last look at the disk met. */
	private outputs = new Set<string>();
	/** Vault files this computer can't hold, as they were met, and why. Tried again after a restart. */
	readonly unholdable = new Map<string, string>();
	/** Each file as last asked about: since when it is as it is, and whether it was let through like that. */
	private readonly seen = new Map<string, Stat & { since: number; sent: boolean }>();
	/** When a file's content was last let through. */
	private readonly sentAt = new Map<string, number>();
	/** What is wrong with a file's content, by the file as it was read (null: nothing). */
	private readonly read = new Map<string, Stat & { why: string | null }>();
	/** How many are waiting for files to go (`hurry`). */
	private hurried = 0;

	constructor(private readonly options: GateOptions) {}

	/**
	 * Somebody waits for what is here to go, as `flush` does: a file that changes all the time then goes as soon as it's quiet.
	 * @returns to be called once they don't wait any more. Others may still
	 */
	hurry(): () => void {
		this.hurried++;
		return () => void this.hurried--;
	}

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
		this.ownRules = parseIgnore(text);
		const rules = [...BUILT_IN_IGNORES, ...this.ownRules];
		this.byRules = remembered(rules);
		this.byBack = remembered(rules.filter((r) => r.negated).map((r) => ({ ...r, negated: false })));
		this.inHidden.clear();
		this.outputOf.clear();
		return true;
	}

	private hidden(): readonly string[] {
		return this.options.hidden?.() ?? NONE;
	}

	/**
	 * The rules a path is held to: all of them, but in a hidden folder its person gave this workspace, `.vscode` say, for the built-in
	 * ones that name that very folder, in whatever letter case it was given. (Those for what lies inside it stay: `node_modules` there is
	 * left out as anywhere.)
	 */
	private rulesFor(path: string): Ignores {
		const given = chosenHidden(path, this.hidden());
		if (given === null) return this.byRules;
		let rules = this.inHidden.get(given);
		if (!rules) {
			const names = foldPath(given).split('/').filter((part) => part.startsWith('.'));
			rules = remembered([...BUILT_IN_IGNORES.filter((rule) => !names.some((name) => ignoredBy([rule], name, true))), ...this.ownRules]);
			this.inHidden.set(given, rules);
		}
		return rules;
	}

	/**
	 * For a folder above a hidden one that was given by its place (`Site/.vscode` for `Site/.vscode/.x`), the rules of that one, or it
	 * would never be come to, and a new file in it never sent. What else is in there stays left out, each by its own path.
	 */
	private rulesAbove(folder: string): Ignores | null {
		const inside = foldPath(folder) + '/';
		const given = this.hidden().find((place) => foldPath(place).startsWith(inside));
		return given === undefined ? null : this.rulesFor(given);
	}

	/** Takes note of projects among files: on the disk, synced earlier, or about to be downloaded. */
	learnProjects(paths: Iterable<string>): void {
		const before = this.projects.size;
		for (const path of paths) if (NAMED_AFTER_PROJECT(nameOf(path))) this.projects.add(parentOf(path));
		if (this.projects.size !== before) this.outputOf.clear();
	}

	/** Takes note of what a look at the disk found: its files, the folders it walked, and those it left alone (`ignored`). */
	learn(files: readonly { path: string }[], folders: Iterable<string>, skipped: Iterable<string> = []): void {
		this.learnProjects(files.map((f) => f.path));
		this.learnProjects(this.options.synced?.() ?? []);
		this.outputs = new Set([...folders, ...skipped].filter((path) => this.isOutput(path)));
	}

	/** Whether a folder holds what a project's tools made. */
	private isOutput(folder: string): boolean {
		return OUTPUT_FOLDERS.has(nameOf(folder)) && this.projects.has(parentOf(folder)) && !this.takenBackIn(folder);
	}

	/** The output folder a path is in, or null. */
	private outputAround(path: string, folder: boolean): string | null {
		if (!this.projects.size) return null;
		const at = folder ? path : parentOf(path);
		if (at === '') return null;
		let found = this.outputOf.get(at);
		if (found === undefined) {
			found = this.isOutput(at) ? at : this.outputAround(at, false);
			if (this.outputOf.size >= OUTPUTS_MAX) this.outputOf.clear();
			this.outputOf.set(at, found);
		}
		return found;
	}

	/** Whether `.oxidianignore` names a folder with `!`, which an output folder heeds as any other built-in rule does. */
	private takenBackIn(folder: string): boolean {
		return this.byBack(folder, true) !== null;
	}

	/** `Ports.ignored`, and what the disk doesn't walk into (`folder`). */
	ignored = (path: string, folder = false): boolean => {
		const rules = (folder && this.rulesAbove(path)) || this.rulesFor(path);
		if (rules(path, folder)) return true;
		if (this.outputAround(path, folder) !== null) return true;
		if (this.unholdable.has(path)) return true;
		const problem = cannotHold(path, this.options.platform);
		if (problem && !path.startsWith('.')) this.unholdable.set(path, problem);
		return problem !== null;
	};

	/** Why `ignored` leaves a file of the vault alone. */
	whyIgnored(path: string): string {
		const output = this.outputAround(path, false);
		return output !== null ? outputWhy(output) : (this.unholdable.get(path) ?? `This machine leaves it alone: see ${IGNORE_FILE}.`);
	}

	/**
	 * What to say of a synced file that changed here in a folder that is left out by now, so the change goes nowhere; null when
	 * `.oxidianignore` leaves it out: whoever wrote that line knows it stays here.
	 */
	changeStays(path: string, repos: readonly string[]): string | null {
		if (ignoredBy(this.ownRules, path)) return null;
		const repo = repos.find((r) => path.startsWith(`${r}/`));
		const folder = repo ?? this.outputAround(path, false);
		const why = repo !== undefined ? `"${repo}" is a Git repository now, which isn't synced: put a copy somewhere else in this folder to send it` : folder !== null ? `"${folder}" is left out as build output: a line \`!/${folder}/\` in ${IGNORE_FILE} sends it` : 'its name is left out here';
		return `It is in the vault as it was before you changed it. ${why}. If it's meant to stay on this machine, add the line \`/${folder ?? path}\` to ${IGNORE_FILE}.`;
	}

	/** What was left out of the last look for a reason an agent might not expect. */
	leftOut(repos: readonly string[]): LeftOut[] {
		return [
			...repos.map((path) => ({ path, why: 'A Git repository: its own remote keeps it, not the vault.' })),
			...[...this.outputs].map((path) => ({ path, why: outputWhy(path) })),
			...[...this.unholdable].map(([path, why]) => ({ path, why }))
		];
	}

	// ── Going up ──

	/** `Ports.outgoing`. */
	outgoing = async (path: string, stat: Stat): Promise<Outgoing> => {
		const name = pathRefusal(path, this.options.known?.(path), this.hidden());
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
		const often = this.hurried > 0 || last === undefined ? 0 : last + (this.options.everyMs ?? LIMITS.agentFileEveryMs) - now;
		return Math.max(0, quiet, often);
	}

	/** Why a file's content must not go up, or null. Read once per content. */
	private async content(path: string, stat: Stat): Promise<string | null> {
		const known = this.read.get(path);
		if (known && known.size === stat.size && known.mtime === stat.mtime) return known.why;
		const found = await loginsIn(this.options.read(path));
		// What a person keeps in a note is theirs to keep: only a login that wasn't there before is stopped.
		const before = found.size ? await this.options.lastSynced?.(path) : null;
		const kind = [...found].find(([secret]) => !before?.includes(secret))?.[1];
		const why = !kind ? null : `It holds ${kind}. Take that out (and treat it as leaked if it went anywhere else), or list the file in ${IGNORE_FILE}.`;
		this.read.set(path, { size: stat.size, mtime: stat.mtime, why });
		return why;
	}

	/** Forgets files that are gone, so a long run doesn't keep every name there ever was. */
	forget(present: ReadonlySet<string>): void {
		for (const map of [this.seen, this.sentAt, this.read]) for (const path of map.keys()) if (!present.has(path)) map.delete(path);
	}
}

const outputWhy = (folder: string): string => `Build output of the project beside it. A line \`!/${folder}/\` in ${IGNORE_FILE} syncs it.`;
const megabytes = (bytes: number): string => `${Math.ceil(bytes / 1024 / 1024)} MB`;

/** Why a file can't go to the vault under its name, or null. `known` and `hidden`: see `GateOptions`. */
export function pathRefusal(path: string, known: readonly string[] = [], hidden: readonly string[] = []): string | null {
	switch (agentPathProblem(path, known, hidden)) {
		case null:
			return null;
		case 'secret':
			return `Its name says it holds a login, and those never go to the vault. Keep it outside this folder, or list it in ${IGNORE_FILE}.`;
		case 'hidden':
			return `Names that start with a dot never go to the vault${hidden.length ? `, only what is in a hidden folder you were given (${hidden.join(', ')})` : ''}. Rename it, keep it outside this folder, or list it in ${IGNORE_FILE}.`;
		case 'unsafe': {
			const parts = path.split('/');
			const part = parts.find((_, i) => agentPathProblem(parts.slice(0, i + 1).join('/'), known, hidden) === 'unsafe') ?? path;
			return `Not every computer of the vault can hold it: "${part}" ${agentNameProblem(part) ?? 'isn\'t a name'}. Rename it.`;
		}
	}
}

/** How a file's first bytes say it's UTF-16, which Windows PowerShell writes; it is full of zero bytes, yet text. */
const utf16 = (piece: Uint8Array): string | null => (piece[0] === 0xff && piece[1] === 0xfe ? 'utf-16le' : piece[0] === 0xfe && piece[1] === 0xff ? 'utf-16be' : null);

/** The logins a file's text holds, each with what it is; a file with a zero byte near its start isn't text. */
async function loginsIn(pieces: AsyncIterable<Uint8Array>): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	let decoder: TextDecoder | null = null;
	let tail = '';
	for await (const piece of pieces) {
		if (!decoder) {
			const wide = utf16(piece);
			if (!wide && piece.subarray(0, 8192).includes(0)) return found;
			decoder = new TextDecoder(wide ?? 'utf-8');
		}
		const text = tail + decoder.decode(piece, { stream: true });
		for (const { kind, secret } of secretsIn(text)) found.set(secret, kind);
		tail = text.slice(-PIECE_OVERLAP);
	}
	return found;
}
