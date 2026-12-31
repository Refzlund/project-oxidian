import type { Scope } from '@oxidian/protocol';
import { opensHiddenFolder } from './hidden-names';

export { backedUp, isBackupOf, isCompanion, stemOf } from './backup-names';
export { opensHiddenFolder } from './hidden-names';
export { agentNameProblem, agentPathProblem, chosenHidden, foldPath, foldPathWidely, hiddenChoiceProblem, hiddenFromAgents, isSecretFile, nameProblem, secretIn, secretsIn, type AgentPathProblem, type HiddenChoiceProblem } from './agent-path';
export { BUILT_IN_IGNORES, IGNORE_FILE, ignoredBy, parseIgnore, remembered, type IgnoreRule } from './ignore';

export type PathClass =
	| 'note'
	| 'text'
	| 'binary'
	| 'shared-plugin-code'
	| 'shared-config'
	| 'personal'
	| 'device'
	| 'device-local'
	| 'skipped';

export interface PathContext {
	/** Obsidian's config folder, usually `.obsidian`. */
	configDir: string;
	/** The user's own exclusions: a path equal to one, or inside one, is skipped. */
	exclusions?: readonly string[];
	/** Folders known to hold a `.git` (a folder, or a worktree's or submodule's file); the caller looks this up so this module stays pure. */
	gitRepos?: readonly string[];
	/** Files (or folders) that stay on each device: `deviceFilesOf` gives the built-in ones plus the person's own. */
	deviceFiles?: readonly string[];
}

const TEXT_EXTENSIONS = new Set([
	'txt', 'json', 'canvas', 'base', 'css', 'js', 'mjs', 'cjs', 'ts', 'yaml', 'yml', 'csv', 'tsv', 'xml', 'html',
	'htm', 'svg', 'toml', 'ini', 'sh', 'py', 'tex', 'bib', 'org', 'rst', 'log'
]);

const DEVICE_FILES = new Set(['workspace.json', 'workspace-mobile.json', 'workspaces.json']);
/**
 * Plugin files known to hold one device's state, inside the config folder: they'd fight between devices. As read
 * from each plugin's source:
 * - Remember cursor position keeps each note's cursor and scroll in `cursor-positions.json` in its folder;
 * - Recent Files keeps the list of recently opened files in its `data.json` (its few settings stay per device too).
 */
export const DEVICE_PLUGIN_FILES: readonly string[] = [
	'plugins/remember-cursor-position/cursor-positions.json',
	'plugins/recent-files-obsidian/data.json'
];
const PLUGIN_CODE = new Set(['main.js', 'manifest.json', 'styles.css']);

/** The files that stay on this device: the built-in plugin files, then the person's own list (blank lines dropped). */
export function deviceFilesOf(configDir: string, own: readonly string[] = []): string[] {
	return [...DEVICE_PLUGIN_FILES.map((f) => `${configDir}/${f}`), ...own.map((p) => p.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean)];
}

/** For a plugin's code file (`<config>/plugins/<id>/main.js`, `manifest.json`, `styles.css`), its folder; else null. */
export function pluginCodeDir(path: string, configDir: string): string | null {
	const parts = path.split('/');
	return parts.length === 4 && parts[0] === configDir && parts[1] === 'plugins' && PLUGIN_CODE.has(parts[3]) ? parts.slice(0, 3).join('/') : null;
}

function isPluginCode(path: string, configDir: string): boolean {
	const parts = path.split('/');
	return parts[0] === configDir && ((parts[1] === 'plugins' && parts.length === 4 && PLUGIN_CODE.has(parts[3])) || (parts.length === 2 && parts[1] === 'community-plugins.json'));
}

export function extensionOf(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');
	return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith('/') ? dir : dir + '/');

/** One answer for every question about a path. The device and the server both call this. */
export function classifyPath(path: string, ctx: PathContext): PathClass {
	const parts = path.split('/');
	if (parts[0] === '.oxidian') return 'device-local';
	// Another name of the settings folder, or of a `.git`: never synced, so nobody's file lands among anyone's plugins by it.
	if (opensHiddenFolder(path, ctx.configDir)) return 'skipped';
	if (parts.some((p) => p === '.git' || p === 'node_modules')) return 'skipped';
	if (ctx.gitRepos?.some((dir) => within(path, dir))) return 'skipped';
	if (ctx.exclusions?.some((dir) => within(path, dir))) return 'skipped';
	// Plugin code is never per device: every device runs the same plugins.
	if (ctx.deviceFiles?.some((dir) => within(path, dir)) && !isPluginCode(path, ctx.configDir)) return 'device';

	if (parts[0] === ctx.configDir) {
		const rest = parts.slice(1);
		if (rest.length === 1 && DEVICE_FILES.has(rest[0])) return 'device';
		if (rest.length === 1 && rest[0] === 'community-plugins.json') return 'shared-plugin-code';
		if (rest.length === 1 && rest[0] === 'types.json') return 'shared-config';
		if (rest[0] === 'plugins' && rest.length === 3 && PLUGIN_CODE.has(rest[2])) return 'shared-plugin-code';
		if (rest[0] === 'themes' || (rest[0] === 'snippets' && rest.length > 1)) return 'shared-config';
		return 'personal';
	}
	// The trash, and plugins' own hidden folders at the top of the vault (indexes, caches, embeddings built from
	// every note, private ones too), belong to one person.
	if (parts[0] === '.trash' || (parts[0].startsWith('.') && parts.length > 1)) return 'personal';

	const ext = extensionOf(path);
	if (ext === 'md') return 'note';
	if (TEXT_EXTENSIONS.has(ext)) return 'text';
	return 'binary';
}

/** Whether a path of this class goes to the server at all. */
export const syncs = (cls: PathClass): boolean => cls !== 'skipped' && cls !== 'device-local' && cls !== 'device';

/** Whether only admins may change it. */
export const adminOnly = (cls: PathClass): boolean => cls === 'shared-plugin-code' || cls === 'shared-config';

export const scopeOf = (cls: PathClass): Scope => (cls === 'personal' ? 'person' : 'vault');

/** Whether a path's content can be merged line by line. */
// Shared plugin code and config are never merged: a plugin's files are replaced together.
export const isText = (cls: PathClass, path: string): boolean =>
	cls === 'note' || cls === 'text' || (cls === 'personal' && TEXT_EXTENSIONS.has(extensionOf(path)));

export interface ConflictInfo {
	original: string;
	who: string;
	at: string;
}

const CONFLICT = / \(conflict ([^()]*?) (\d{4}-\d{2}-\d{2} \d{4})\)(\.[^./]+)?$/;

function stamp(at: number): string {
	const d = new Date(at);
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

/** `Notes/Plan.md` → `Notes/Plan (conflict Basia Phone 2026-12-09 1530).md`. */
export function conflictName(path: string, person: string, device: string, at: number): string {
	const slash = path.lastIndexOf('/');
	const dir = path.slice(0, slash + 1);
	const name = path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	const base = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : '';
	const who = `${person} ${device}`.replace(/[()/\\:*?"<>|]/g, '').trim();
	return `${dir}${base} (conflict ${who} ${stamp(at)})${ext}`;
}

export function parseConflictName(path: string): ConflictInfo | null {
	const m = CONFLICT.exec(path);
	if (!m) return null;
	return { original: path.slice(0, m.index) + (m[3] ?? ''), who: m[1], at: m[2] };
}
