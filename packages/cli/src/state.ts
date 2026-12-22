/*
	──────────────────────────────
	        A joined folder
	──────────────────────────────
	What a joined folder needs to be found and signed in again: `state.json`, which holds the workspace's key, in a folder of
	its own under the user's state folder, readable by that user only. In the synced folder itself is only
	`.oxidian/workspace.json`, which says which state is its, and nothing worth stealing.

	→ KEY: the state is looked for by its id under the user's own state folder alone, and must say it belongs to this very
	  folder. A folder that came with a `.oxidian/workspace.json` from somewhere else therefore can't make the program sign
	  in anywhere.
*/
import { mkdir, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomId, type AgentSelf } from '@oxidian/protocol';
import { OWN_FOLDER, replaceFile } from './disk';
import { Failure, usage } from './failure';
import { EXIT } from './index';

/** The file in a synced folder that says it's joined, inside the vault's own path rules. */
export const MARKER = `${OWN_FOLDER}/workspace.json`;
const STATE = 'state.json';

/** `state.json`. */
export interface State {
	v: 1;
	id: string;
	/** The synced folder, its real path. */
	folder: string;
	server: string;
	vault: string;
	agentId: string;
	/** The key's secret half. */
	secret: string;
	/** What this machine calls itself. */
	machine: string;
	/** The machine the server knows this folder as. */
	device: { personId: string; deviceId: string };
	/** The machine it was before the server dropped that one: its store is taken over, once. */
	adopt?: string;
	/** The workspace as the server last described it. */
	self: AgentSelf;
	/** The largest file sent, in bytes; absent: `LIMITS.agentFileMax`. */
	fileMax?: number;
	/** It should sync in the background: a command that finds that process gone starts it again. */
	watch: boolean;
}

/** `.oxidian/workspace.json`. */
interface Marker {
	id: string;
	/** Where its state was when it joined, for saying so when it can't be found. */
	state: string;
	server: string;
	vault: string;
	workspace: string;
}

type Env = Record<string, string | undefined>;

/** The user's own folder for what programs remember, by each system's custom; `XDG_STATE_HOME` anywhere it's set. */
export function stateRoot(env: Env = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
	if (env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME)) return join(env.XDG_STATE_HOME, 'oxidian');
	if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'oxidian');
	if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'oxidian');
	return join(home, '.local', 'state', 'oxidian');
}

export const stateDir = (id: string): string => join(stateRoot(), id);
const ID = /^[A-Za-z0-9_-]{16,32}$/;

/** Whether `path` is `folder` or inside it. */
export function inside(path: string, folder: string): boolean {
	const way = relative(folder, path);
	return way === '' || (way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way));
}

async function readJson<T>(at: string): Promise<T | null> {
	try {
		return JSON.parse(await readFile(at, 'utf8')) as T;
	} catch {
		// RECOVER: missing, unreadable or not JSON: not a joined folder's file, which the caller words.
		return null;
	}
}

/** Writes a file whole or not at all, readable by this user only. */
async function writeJson(at: string, value: unknown): Promise<void> {
	const temp = `${at}.${randomId(6)}.new`;
	const file = await open(temp, 'wx', 0o600);
	try {
		await file.writeFile(`${JSON.stringify(value, null, '\t')}\n`);
		await file.sync();
	} finally {
		await file.close();
	}
	await replaceFile(temp, at);
}

/** A joined folder's state as it is now; the background process changes it too. */
export const currentState = async (id: string): Promise<State | null> => {
	const state = await readJson<State>(join(stateDir(id), STATE));
	return state?.v === 1 && state.id === id ? state : null;
};

/** Saves a state, and marks its folder with it. */
export async function saveState(state: State): Promise<void> {
	const dir = stateDir(state.id);
	try {
		await mkdir(dir, { recursive: true, mode: 0o700 });
		await writeJson(join(dir, STATE), state);
	} catch (e) {
		throw new Failure(EXIT.failed, 'no-state', `What this program remembers can't be saved in ${dir}: ${e instanceof Error ? e.message : String(e)}.`, 'Set XDG_STATE_HOME to a folder this user may write to, outside the synced one, and run the command again.');
	}
	const marker: Marker = { id: state.id, state: dir, server: state.server, vault: state.vault, workspace: state.agentId };
	const at = join(state.folder, ...MARKER.split('/'));
	const now = await readJson<Marker>(at);
	if (now?.id === state.id) return;
	await mkdir(dirname(at), { recursive: true });
	await writeJson(at, marker);
}

/** Forgets a joined folder: the key, the store, and the mark in the folder. The folder's other files stay. */
export async function removeState(state: State): Promise<void> {
	// (Windows holds a process's folder until some moments after its end: the background process stood in it.)
	await rm(stateDir(state.id), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	await rm(join(state.folder, ...MARKER.split('/')), { force: true });
}

/** Every folder joined on this machine by this user. */
export async function joinedFolders(): Promise<State[]> {
	const ids = await readdir(stateRoot()).catch(() => [] as string[]);
	const states = await Promise.all(ids.filter((id) => ID.test(id)).map(currentState));
	return states.filter((s) => s !== null);
}

/**
 * @description The state of the folder at `folder` (its real path), or null when it isn't joined here.
 * @throws Failure when it's a copy of a joined folder: two folders on one memory would each undo the other
 */
export async function stateOf(folder: string): Promise<State | null> {
	const marker = await readJson<Marker>(join(folder, ...MARKER.split('/')));
	if (!marker || !ID.test(marker.id)) return null;
	const state = await currentState(marker.id);
	if (!state || state.folder === folder) return state;
	const other = await readJson<Marker>(join(state.folder, ...MARKER.split('/')));
	if (other?.id === state.id) throw new Failure(EXIT.notJoined, 'copied-folder', `${folder} is a copy of ${state.folder}, which is the joined one.`, `Work in ${state.folder}, or delete ${join(folder, ...MARKER.split('/'))} and run \`oxidian join\` here.`);
	// Moved: the folder it was in has it no more.
	const moved = { ...state, folder };
	await saveState(moved);
	return moved;
}

/**
 * @description The joined folder a command is about: the one asked for; else the one the caller is in; else the only one
 *   joined below where they are; else the only one on this machine. (The instruction an agent gets has it stand beside the
 *   folder, not in it.)
 * @param asked - `--folder`, or null
 * @throws Failure `not-joined`, or `usage` when there are several and it isn't clear which
 */
export async function findJoined(asked: string | null, cwd = process.cwd()): Promise<State> {
	if (asked !== null) {
		const folder = await realpath(resolve(cwd, asked)).catch(() => null);
		const state = folder && (await stateOf(folder));
		if (state) return state;
		throw notJoined(`${resolve(cwd, asked)} isn't joined to a workspace.`);
	}
	const here = await realpath(cwd);
	for (let at = here; ; at = dirname(at)) {
		const state = await stateOf(at);
		if (state) return state;
		if (dirname(at) === at) break;
	}
	const all = await joinedFolders();
	const present: State[] = [];
	for (const s of all) if ((await stat(s.folder).catch(() => null))?.isDirectory()) present.push(s);
	const below = present.filter((s) => inside(s.folder, here));
	const [found, ...more] = below.length ? below : present;
	if (!found) {
		if (all.length) throw notJoined(`The joined folder ${all[0].folder} isn't there any more.`);
		throw notJoined('No folder on this machine is joined to a workspace.');
	}
	if (more.length) throw usage(`Several folders are joined here: ${[found, ...more].map((s) => s.folder).join(', ')}.`, 'Say which with --folder <folder>, or run the command inside it.');
	return found;
}

const notJoined = (message: string): Failure => new Failure(EXIT.notJoined, 'not-joined', message, 'Run `oxidian join <link> <folder>` first, with the link the person you work for gave you.');

/** A new id for a joined folder's state. */
export const newStateId = (): string => randomId(15);
