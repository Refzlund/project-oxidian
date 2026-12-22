import { ofAWrite } from './cut-short';
import type { MadeEmpty } from './made-empty';
import { codeCopyDir, type OwnUpdates } from './plugin-code';
import type { PluginStaging } from './plugin-staging';
import { sha256 } from '@oxidian/content';
import { classifyPath, conflictName, parseConflictName, syncs, type PathClass } from '@oxidian/paths';
import { LIMITS, utf8, type FileMeta } from '@oxidian/protocol';
import type { Api } from './api';
import type { Emitter } from './events';
import type { NoteDocs } from './live-notes';
import type { NoteMerges } from './note-merges';
import type { WriteHow } from './note-sync';
import type { Progress } from './progress';
import type { Clock, LocalStore, VaultFs } from './ports';
import type { Transfers } from './transfers';
import type { TreeStore } from './tree';

/** What the blob and note executors share. */
export interface Ctx {
	api: Api;
	fs: VaultFs;
	store: LocalStore;
	tree: TreeStore;
	transfers: Transfers;
	notes: NoteDocs;
	events: Emitter;
	progress: Progress;
	clock: Clock;
	label: string;
	configDir: string;
	exclusions: string[];
	/** The person's own per-device files (see `PathContext.deviceFiles`). */
	deviceFiles: string[];
	/** Git repositories in the vault, from the last scan. */
	gitRepos: string[];
	/** Conflict copies made in this pass: past the cap, the pass stops making more. */
	conflicts: number;
	/** Conflict copies this device made in the last day, by original path (kept across restarts). */
	conflictLog: { path: string; at: number }[];
	/** Files the person allowed one more copy of past the day's or the vault's cap (after being asked). */
	conflictAllowed: Set<string>;
	saveConflictLog(): Promise<void>;
	/** Paths the server refused (only an admin may change them), with the content refused, so they aren't retried. */
	refused: Map<string, string>;
	/** Oxidian's own code files that stay as this device has them, by path: what was looked at then (see `keepsOwnBuild`). */
	keptOwn: Map<string, string>;
	/** File ids of notes an editor holds (by id, so a rename keeps the hold): the engine never writes them. */
	held: Set<string>;
	/**
	 * Notes an editor let go of, by id, whose file hasn't been written since: how to (see `WriteHow`). Whatever looks at
	 * the note first writes it so, not only the write queued as it was let go: the file may hold an older save of the
	 * editor's own, which would be read in as a change to the text from before it opened.
	 */
	letGo: Map<string, () => WriteHow>;
	/** Queues another look at a path, after the current step. */
	again(path: string): void;
	/**
	 * Whether a move made in the vault away from `path` (of the file itself, or of a folder it's in) is queued and
	 * hasn't started. A file missing there then isn't deleted: the move decides, once it runs.
	 */
	movingFrom(path: string): boolean;
	/**
	 * A device that joined an existing vault (the switch from YAOS, a copied vault), until its first complete pass:
	 * the vault's settings win. Its own differing ones, and its own plugins and themes the vault doesn't have, are
	 * moved to `CONFIG_BACKUP` (never synced) rather than made into conflict copies or sent to everyone.
	 */
	adoptConfig: boolean;
	/** The settings files on disk when the device joined: only these are ever moved aside (a later one syncs). */
	adoptPaths: Set<string>;
	/** The settings files moved to the backup during that pass. */
	configAdopted: string[];
	/** Where a plugin's new code files wait until all of them are here (see `PluginStaging`). */
	staging?: PluginStaging;
	/** Which of this device's changes to Oxidian's own code may go to the vault. */
	ownUpdates?: OwnUpdates;
	/** Oxidian's own code as the server had it when this pass first asked (see `ownCodeOnServer`). */
	ownCodeThere?: Promise<Map<string, FileMeta>> | null;
	/** How a note no editor holds is merged when it changed on the disk and in its document at once. */
	merges: NoteMerges;
	/** New notes Obsidian made empty, until their first upload (it says so: see `MadeEmpty`). */
	madeEmpty: MadeEmpty;
}

export const CONFIG_BACKUP = '.oxidian/config-backup/';

/** What deciding a path's class needs of the context: the settings folder, exclusions, git repositories, per-device files. */
export type PathScope = Pick<Ctx, 'configDir' | 'exclusions' | 'gitRepos' | 'deviceFiles'>;

export const classify = (ctx: PathScope, path: string): PathClass =>
	// → NOTE: only here, not in `classifyPath`, which the server asks too: a server that turned such copies down would
	//   have devices on an older Oxidian offer them again at every pass.
	ofAWrite(path) || codeCopyDir(ctx, path) !== null
		? 'device-local'
		: classifyPath(path, { configDir: ctx.configDir, exclusions: ctx.exclusions, gitRepos: ctx.gitRepos, deviceFiles: ctx.deviceFiles });

/**
 * Whether sync sends `path` to the server at all, by the same rule its passes use: a file in a git repository
 * (as of the last scan), a per-device file or an excluded one never leaves this device.
 */
export const willSync = (ctx: PathScope, path: string): boolean => syncs(classify(ctx, path));

export const textHash = (text: string) => sha256(utf8.encode(text));

/**
 * A conflict copy would go past a cap: the file waits (it isn't synced, and nothing is lost on this device) until
 * the next pass, or until the person allows more copies. Caps so a bug or a loop can't flood the vault: YAOS once
 * made 3,800 conflict copies.
 */
export class ConflictCapError extends Error {
	constructor(
		readonly kind: 'pass' | 'file' | 'vault',
		readonly path: string
	) {
		super(
			kind === 'pass'
				? `Too many conflicts in one pass; ${path} waits for the next.`
				: kind === 'file'
					? `${path} has clashed ${LIMITS.conflictsPerFileDay} times today; it waits until you allow more conflict copies (Oxidian settings), so a loop can't fill the vault.`
					: `The vault already holds ${LIMITS.conflictsInVault} conflict copies; ${path} waits until you tidy them or allow more (Oxidian settings).`
		);
	}
}

const DAY_MS = 86_400_000;

/** Conflict copies in the vault now, made by any device. */
export function conflictCopies(ctx: Ctx): number {
	let n = 0;
	for (const rec of ctx.tree.all()) if (parseConflictName(rec.path)) n++;
	return n;
}

/**
 * Whether `path` may have another conflict copy now, asked before work a refusal would waste (a large download).
 * Throws `ConflictCapError` past a cap, unless the person allowed one more.
 */
export function mayConflict(ctx: Ctx, path: string): void {
	if (ctx.conflicts >= LIMITS.conflictsPerPass) throw new ConflictCapError('pass', path);
	const over = overCap(ctx, path);
	if (over && !ctx.conflictAllowed.has(path)) throw new ConflictCapError(over, path);
}

/** The cap another conflict copy of `path` would go past, or null. */
function overCap(ctx: Ctx, path: string): 'file' | 'vault' | null {
	const now = ctx.clock.now();
	ctx.conflictLog = ctx.conflictLog.filter((c) => now - c.at < DAY_MS);
	if (ctx.conflictLog.filter((c) => c.path === path).length >= LIMITS.conflictsPerFileDay) return 'file';
	return conflictCopies(ctx) >= LIMITS.conflictsInVault ? 'vault' : null;
}

/**
 * A free name for a conflict copy of `path`, counted towards the caps. Throws `ConflictCapError` past one.
 * @param whose - whose version the copy holds, as its name says: this device's, unless given
 */
export async function conflictPath(ctx: Ctx, path: string, whose = ctx.label): Promise<string> {
	mayConflict(ctx, path);
	if (overCap(ctx, path)) ctx.conflictAllowed.delete(path);
	const now = ctx.clock.now();
	ctx.conflicts++;
	ctx.conflictLog.push({ path, at: now });
	await ctx.saveConflictLog();
	let name = conflictName(path, whose, '', now);
	for (let i = 2; (await ctx.fs.stat(name)) || ctx.tree.get(name); i++) {
		name = conflictName(path, `${whose} ${i}`, '', now);
	}
	return name;
}

/**
 * @description Has the file at `path` looked at again after this step, by its content: it changed while the step was at it,
 *   so nothing was written over it.
 * → KEY: its record may now be behind the server, and the log is read past that change: it must never pass as synced
 *   (`unchanged`, `sameAsSynced`), even if this look is lost (the app closed) and the disk is put back to the recorded
 *   time and bytes (a backup restore). A time no file has makes the next look read it and ask the server.
 */
export async function lookAgain(ctx: Ctx, path: string): Promise<void> {
	const rec = ctx.tree.get(path);
	if (rec) await ctx.tree.set({ ...rec, mtime: -1 });
	ctx.again(path);
}

/** Another free name, for a file whose path someone else's hidden file already holds. */
export async function freePath(ctx: Ctx, path: string): Promise<string> {
	const dot = path.lastIndexOf('.');
	const slash = path.lastIndexOf('/');
	const [base, ext] = dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ''];
	for (let i = 2; ; i++) {
		const name = `${base} ${i}${ext}`;
		if (!(await ctx.fs.stat(name)) && !ctx.tree.get(name)) return name;
	}
}

/** Text files keep their last agreed text, so the next clash can be merged line by line. */
export const BASE_TEXT_MAX = 1024 * 1024;
