import { conflictName, parseConflictName, pluginCodeDir } from '@oxidian/paths';
import { olderVersion, OXIDIAN_PLUGIN_ID, type FileMeta } from '@oxidian/protocol';
import type { Ctx } from './context';
import type { Entry, Stat } from './ports';
import type { TreeRecord } from './tree';

/*
	──────────────────────────────
	   Plugin code on the disk
	──────────────────────────────
	What sync may do to the files that make plugins run: each plugin's `main.js`, `manifest.json` and `styles.css`, and
	`community-plugins.json`, the list of plugins switched on. Any other file can be away for a moment while its new
	version comes down. These can't: Obsidian reads them only as it starts, and it may be closed at any moment.

	→ KEY: Oxidian can only mend a vault it runs in. Without its own manifest.json Obsidian doesn't list it, so a
	  phone closed at the wrong moment has no Oxidian ever after (2026-12-20: its code was moved aside as conflict
	  copies while the vault's version waited in staging). So these files are only ever replaced, never moved away
	  first, and Oxidian's own are never removed by sync at all.
	→ NOTE: the one time others are moved away is a device joining a vault that doesn't have them: nothing comes in
	  their place, and they are kept in `CONFIG_BACKUP` (`backUpConfig`).
*/

/** Where a file of this device's that gave way to the vault's version is kept. Never syncs. */
export const UNSAVED = '.oxidian/unsaved/';

/**
 * @description Store key: what Oxidian's updater wrote on this device (`Written` by path): see `OwnUpdates`. Kept, empty
 *   too, from the first start under that rule on, for as long as the build in place marks its updates.
 * → KEY: it is also how such a build is recognised: only its `main.js` holds this text. Renamed, every build that
 *   marks would pass for one that doesn't, and the reverse.
 */
export const MARKS_ITS_UPDATES = 'own-code-written';

/**
 * Store key: the person had a build put here, and whether it is newer than the vault's isn't found out yet (`OwnUpdates.settle`). Set before
 * its first file is written, so Obsidian closed at any moment leaves it.
 */
export const TO_COMPARE = 'own-code-to-compare';

/**
 * Store key: this store began under an Oxidian that marks its updates (`MARKS_ITS_UPDATES`). Without it, one from before that ran on this
 * device already, and the build that is here now came after that one.
 */
const BEGAN_MARKING = 'own-code-from-start';

/** Store key, by path: the copies `keepCopy` made of that file, oldest first (`Kept`). */
const KEPT = 'kept-copies:';
/** How many copies are kept of one file: a plugin's code can be megabytes, and the same clash can come at every update. */
export const COPIES_KEPT = 5;

/** A copy of a file that gave way. */
interface Kept {
	/** Where it is. */
	copy: string;
	/** Its content's hash. */
	hash: string;
}

/** What telling plugin files apart needs of the context. */
type ConfigScope = Pick<Ctx, 'configDir'>;

/** @description Oxidian's own plugin folder in this vault. */
export const ownCodeDir = (scope: ConfigScope): string => `${scope.configDir}/plugins/${OXIDIAN_PLUGIN_ID}`;

/** @description Whether `path` is one of Oxidian's own code files. */
export const isOwnCode = (scope: ConfigScope, path: string): boolean => pluginCodeDir(path, scope.configDir) === ownCodeDir(scope);

/** @description Whether `path` is the list of plugins Obsidian switches on as it starts. */
const isPluginList = (scope: ConfigScope, path: string): boolean => path === `${scope.configDir}/community-plugins.json`;

/** @description Whether plugins run from `path`: a plugin's code file, or the list of plugins switched on. */
export const runsPlugins = (scope: ConfigScope, path: string): boolean => pluginCodeDir(path, scope.configDir) !== null || isPluginList(scope, path);

/** @description Whether Oxidian itself wouldn't run without the file at `path`: its own code, or the list that switches it on. */
export const runsOxidian = (scope: ConfigScope, path: string): boolean => isOwnCode(scope, path) || isPluginList(scope, path);

/**
 * @description The plugin folder a conflict copy of plugin code lies in (`main (conflict Arthur 2026-12-20 1506).js`),
 *   or null for any other path. Oxidian made such copies up to 0.8.1; they are no part of any plugin, so they never sync.
 */
export function codeCopyDir(scope: ConfigScope, path: string): string | null {
	// (Asked of every file at every scan: most are answered here.)
	if (!path.startsWith(`${scope.configDir}/plugins/`)) return null;
	const copy = parseConflictName(path);
	return copy && pluginCodeDir(copy.original, scope.configDir);
}

/**
 * @description Keeps a copy of the file at `path` as it is now in `.oxidian/unsaved/`, leaving the file itself where it
 *   is. Each clash's copy has its own name, with the time in it, and the oldest goes once there are more than
 *   `COPIES_KEPT`; the same content is kept once. Of Oxidian's own code only the last is kept: nobody writes that by
 *   hand, and it is megabytes at every update.
 * @returns where the copy is
 */
export async function keepCopy(ctx: Ctx, path: string): Promise<string> {
	if (isOwnCode(ctx, path)) {
		await ctx.fs.write(UNSAVED + path, ctx.fs.read(path));
		return UNSAVED + path;
	}
	const { hash } = await ctx.transfers.hashFile(path);
	const kept: Kept[] = [];
	for (const one of (await ctx.store.get<Kept[]>(KEPT + path)) ?? []) if (await ctx.fs.stat(one.copy)) kept.push(one);
	const same = kept.find((one) => one.hash === hash);
	if (same) return same.copy;

	const now = ctx.clock.now();
	let copy = UNSAVED + conflictName(path, ctx.label, '', now);
	for (let i = 2; await ctx.fs.stat(copy); i++) copy = UNSAVED + conflictName(path, `${ctx.label} ${i}`, '', now);
	// Listed before it is written, and the oldest until it is gone: cut short anywhere, none is left that no list names.
	const all = [...kept, { copy, hash }];
	await ctx.store.set(KEPT + path, all);
	await ctx.fs.write(copy, ctx.fs.read(path));
	if (all.length > COPIES_KEPT) {
		for (const old of all.slice(0, -COPIES_KEPT)) await ctx.fs.remove(old.copy, false);
		await ctx.store.set(KEPT + path, all.slice(-COPIES_KEPT));
	}
	return copy;
}

/**
 * @description Moves the conflict copies of Oxidian's own code out of its plugin folder, to `.oxidian/unsaved/`: older
 *   builds left them there, at megabytes each. Other plugins' stay where they are. One that can't be moved is
 *   reported, and tried again at the next scan.
 * @param entries - the files on the disk, as a scan just listed them
 */
export async function clearOwnCopies(ctx: Ctx, entries: readonly Pick<Entry, 'path'>[]): Promise<void> {
	for (const { path } of entries) {
		if (codeCopyDir(ctx, path) !== ownCodeDir(ctx)) continue;
		const to = UNSAVED + path;
		try {
			if (await ctx.fs.stat(to)) await ctx.fs.remove(to, false);
			await ctx.fs.rename(path, to);
			// Synced as a file of its own by an older build: it isn't one any more, and its going is no delete.
			await ctx.tree.delete(path);
		} catch (e) {
			ctx.events.emit('error', { message: `Couldn't move an old copy of Oxidian's code out of its folder: ${e instanceof Error ? e.message : String(e)}`, path });
		}
	}
}

/**
 * @description Oxidian's own code as the server has it, by path. For when this device has no record of it (its first
 *   sync, or a store that lost it): the files' ids aren't known then, and offering a build to learn that the vault has
 *   another would send megabytes for nothing.
 * → NOTE: the server answers with its whole list of files, so it is asked once a pass (`Ctx.ownCodeThere`). What changes
 *   meanwhile comes through the log, and a commit over it is turned down with the file as it is.
 */
export function ownCodeOnServer(ctx: Ctx): Promise<Map<string, FileMeta>> {
	ctx.ownCodeThere ??= ctx.api.snapshot().then(
		({ files }) => new Map(files.filter((f) => !f.deleted && isOwnCode(ctx, f.path)).map((f) => [f.path, f])),
		(e: unknown) => {
			// PROPAGATE: and asked again by the next that needs it.
			ctx.ownCodeThere = null;
			throw e;
		}
	);
	return ctx.whileStarted(ctx.ownCodeThere);
}

/** The files that the plugin in `dir` can't start without. (Obsidian does without its styles.css.) */
export const neededToStart = (dir: string): string[] => [`${dir}/main.js`, `${dir}/manifest.json`];

/** @description A manifest's `version` field, or null when the text isn't JSON or has no string version. */
export function manifestVersion(text: string): string | null {
	try {
		const version = (JSON.parse(text) as { version?: unknown } | null)?.version;
		return typeof version === 'string' ? version : null;
	} catch {
		// RECOVER: an unreadable manifest has no version to name.
		return null;
	}
}

/** A file of Oxidian's own that its updater wrote here. */
interface Written {
	/** Its content's hash. */
	hash: string;
	/** The version this device had recorded then (null: none): once that moves on, the mark says nothing any more. */
	over: number | null;
}

/**
 * Which of this device's changes to Oxidian's own code may go to the vault, and so to every device.
 *
 * On a computer, all of them: that is how a build made there gets around, whatever version it says. On a phone only
 * what Oxidian's own updater wrote. The phone app also writes these files, when they went missing: a copy it kept, or
 * the latest release, either of which may be older than the vault's. Sent up as an edit, it would put every device
 * back; so there an unmarked change gives way to the vault's version instead (see `syncBlob`).
 *
 * → NOTE: told apart by who wrote it, never by its version: the owner's own builds carry old numbers on purpose. The
 *   one exception is `firstStart`, where nobody can tell who wrote it.
 * → NOTE: a phone closed between the updater's writes and the mark sends nothing, and gets the vault's version back;
 *   the updater then finds its release missing again, and installs it again.
 */
export class OwnUpdates {
	/** @param markedOnly - this device is a phone: only marked changes go up */
	constructor(
		private readonly ctx: Ctx,
		private readonly markedOnly: boolean
	) {}

	/**
	 * @description Runs `run`, and marks the files of Oxidian's own code it changed as its updater's. Nothing is marked when it throws.
	 * @param asked - the person asked for it: what it wrote is compared with the vault's build by the next `settle`
	 * @returns what `run` returned, and whether it changed any of them
	 */
	async during<T>(run: () => Promise<T>, asked: boolean): Promise<{ result: T; changed: boolean }> {
		const { store } = this.ctx;
		const owed = !asked || (await store.get<boolean>(TO_COMPARE));
		if (!owed) await store.set(TO_COMPARE, true);
		const changed: string[] = [];
		try {
			const before = await this.stats();
			const result = await run();
			for (const [path, now] of await this.stats()) {
				const was = before.get(path);
				if (was?.mtime !== now.mtime || was.size !== now.size) changed.push(path);
			}
			if (changed.length) await store.set(MARKS_ITS_UPDATES, { ...(await this.marks()), ...(await this.mark(changed)) });
			return { result, changed: changed.length > 0 };
		} finally {
			if (!owed && !changed.length) await store.delete(TO_COMPARE);
		}
	}

	/** To be called as the store is loaded. @param isNew - no engine has used it before */
	async begin(isNew: boolean): Promise<void> {
		if (isNew) await this.ctx.store.set(BEGAN_MARKING, true);
	}

	/**
	 * @description Decides whose the build is that is here: on a phone, when none before it marked its updates
	 *   (`firstStart`); and one that the person had put here (`overVaults`). To be called before anything is done about
	 *   Oxidian's own code; most times it is one look at the store, or two.
	 * @param letGo - lets go of the vault's build that was on its way here: the one that is here stays
	 * → KEY: done before it's written down that this is decided. Obsidian closed in between, what was staged would go in at the
	 *   next start, over the build that was to stay.
	 * @throws what asking the server throws, or reading this device's files: it's still to be decided then
	 */
	async settle(letGo: () => Promise<void>): Promise<void> {
		const { store } = this.ctx;
		if (this.markedOnly && (await this.marks()) === undefined) {
			const marks = await this.firstStart();
			if (Object.keys(marks).length) await letGo();
			await store.set(MARKS_ITS_UPDATES, marks);
		}
		if (!(await store.get<boolean>(TO_COMPARE))) return;
		if (await this.overVaults()) await letGo();
		await store.delete(TO_COMPARE);
	}

	/**
	 * @description The marks a phone starts under this rule with. The build it runs came without one: the updater of the
	 *   build before knew of no marks, or the phone app put it there. When its number is higher than the vault's build has,
	 *   it is taken for the updater's and goes to the vault; otherwise the vault's replaces it.
	 * → KEY: the updater's own comparison (`checkPlugin`). Given way to, a lower vault's build would only have its updater
	 *   install this one again, unmarked, at every check: a vault used from phones alone would never leave that build.
	 */
	private async firstStart(): Promise<Record<string, Written>> {
		const { ctx } = this;
		const changed = await this.changed();
		// A device that joins takes the vault's, as it does for all of its settings. Not where it has a record of the file:
		// the phone app fetched that one from the vault before the first sync, so its own updater changed it since. Nor where an
		// older Oxidian began that first sync: the build that is here now was put in its place, by that one's updater. Given way
		// to, the older one would come back, and fetch this one again (0.3.1 and 0.17.0 on an admin's phone, 2026-12-26).
		const joining = ctx.adoptConfig && !!(await ctx.store.get<boolean>(BEGAN_MARKING)) && [...changed.keys()].some((path) => !ctx.tree.get(path));
		return joining ? {} : this.asVaultsChange(changed);
	}

	/**
	 * @description The person had a build put here, and the vault's may be one that this device doesn't know of yet, or that is
	 *   held up on its way to it. When it is newer than the vault's, it counts as a change of that one from now on, not as a
	 *   clash with it: it stays, and an admin's goes to the vault. Without this, the vault's would be put back over it as soon
	 *   as sync comes to it.
	 * @returns whether it is the newer
	 * @throws what asking the server throws, or reading this device's files
	 */
	private async overVaults(): Promise<boolean> {
		// (What was asked for earlier in this pass may be older than the vault's build is by now.)
		this.ctx.ownCodeThere = null;
		const marks = await this.asVaultsChange(await this.changed());
		if (!Object.keys(marks).length) return false;
		await this.ctx.store.set(MARKS_ITS_UPDATES, { ...(await this.marks()), ...marks });
		return true;
	}

	/** Oxidian's code files here that aren't what this device last had of the vault's, with what they hold (their hash). */
	private async changed(): Promise<Map<string, string>> {
		const changed = new Map<string, string>();
		for (const path of (await this.stats()).keys()) {
			const { hash } = await this.ctx.transfers.hashFile(path);
			if (hash !== this.ctx.tree.get(path)?.hash) changed.set(path, hash);
		}
		return changed;
	}

	/**
	 * Records the files `changed` here (`changed()`) as a change of the version the vault has now, when the build here is the newer by
	 * number. Returns their marks: none when it isn't, or when that can't be told.
	 */
	private async asVaultsChange(changed: ReadonlyMap<string, string>): Promise<Record<string, Written>> {
		const { ctx } = this;
		if (!changed.size) return {};
		const manifest = `${ownCodeDir(ctx)}/manifest.json`;
		const vault = await ownCodeOnServer(ctx);
		const theirs = vault.get(manifest);
		if (!theirs || !(await ctx.fs.stat(manifest))) return {};
		const there = manifestVersion(await ctx.whileStarted(ctx.transfers.text(theirs)));
		const here = manifestVersion(await ctx.fs.readText(manifest));
		if (!here || !there || !olderVersion(there, here)) return {};

		// Recorded as a change of the vault's version, whichever this device had last: sent as one, it isn't a clash.
		for (const [path, hash] of changed) {
			const server = vault.get(path);
			const rec = ctx.tree.get(path);
			if (!server || server.hash === hash || (rec?.fileId === server.fileId && rec.version === server.version)) continue;
			if (rec && rec.fileId !== server.fileId) await ctx.tree.delete(path);
			await ctx.tree.set({ path, fileId: server.fileId, kind: 'blob', version: server.version, hash: server.hash, size: server.size, mtime: -1 });
		}
		return this.mark([...changed.keys()]);
	}

	/**
	 * @description Sync is about to put a build of Oxidian in place whose `main.js` is `main`. Once one that doesn't mark
	 *   its updates runs, nothing on this device does: the next build that does starts anew (`firstStart`).
	 * @returns to be called when it couldn't be put in place: nothing has changed then
	 */
	async placing(main: string): Promise<() => Promise<void>> {
		const { store } = this.ctx;
		const marks = await this.marks();
		if (main.includes(MARKS_ITS_UPDATES) || !marks) return async () => {};
		await store.delete(MARKS_ITS_UPDATES);
		return () => store.set(MARKS_ITS_UPDATES, marks);
	}

	/** The files at `paths`, as they are now, written over what this device has recorded of them. */
	private async mark(paths: string[]): Promise<Record<string, Written>> {
		const marks: Record<string, Written> = {};
		for (const path of paths) marks[path] = { hash: (await this.ctx.transfers.hashFile(path)).hash, over: this.ctx.tree.get(path)?.version ?? null };
		return marks;
	}

	/**
	 * @description Whether this device's different content (`hash`) of the code file at `path` may go to the vault.
	 * @param rec - what this device last synced there
	 * @param remote - the server's file; with neither, the vault has no Oxidian to put back, and any copy may go
	 */
	async mayGoUp(path: string, hash: string, rec: TreeRecord | undefined, remote: FileMeta | null): Promise<boolean> {
		if (!this.markedOnly || !isOwnCode(this.ctx, path) || (!rec && !remote)) return true;
		const mark = (await this.marks())?.[path];
		return mark?.hash === hash && mark.over === (rec?.version ?? null);
	}

	/** The marks, or none at all before the first start under this rule. */
	private marks(): Promise<Record<string, Written> | undefined> {
		return this.ctx.store.get<Record<string, Written>>(MARKS_ITS_UPDATES);
	}

	/** Oxidian's own code files on the disk now. */
	private async stats(): Promise<Map<string, Stat>> {
		const out = new Map<string, Stat>();
		for (const name of ['main.js', 'manifest.json', 'styles.css']) {
			const path = `${ownCodeDir(this.ctx)}/${name}`;
			const stat = await this.ctx.fs.stat(path);
			if (stat) out.set(path, stat);
		}
		return out;
	}
}

/**
 * @description Says that a plugin file of this device's gave way to the vault's, and where it is kept. Not said of
 *   Oxidian's own code: two builds of it meet whenever two devices update at once, nobody wrote either by hand, and
 *   'self-updated' already says what went in.
 */
export function tellReplaced(ctx: Ctx, path: string, copy: string): void {
	if (!isOwnCode(ctx, path)) ctx.events.emit('conflict', { path, copy });
}
