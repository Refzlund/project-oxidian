/*
	Joining: from a link and a key to a folder that is signed in. Joining again in the same folder carries on where it was,
	with a new key too.

	→ KEY: a folder with files in it isn't joined without being told so: everything in a joined folder goes to the vault.
*/
import { mkdir, readdir, realpath } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, resolve } from 'node:path';
import { KEY_VARIABLE, LIMITS, parseWorkspaceKey, parseWorkspaceLink, SyncError, type AgentChatSaid, type WorkspaceKey, type WorkspaceTarget } from '@oxidian/protocol';
import { joinWorkspace } from '@oxidian/sync-client';
import { atWork, cameBy } from './chats';
import { OWN_FOLDER } from './disk';
import { ENDED, Failure, failureOf, offline, usage } from './failure';
import { EXIT } from './index';
import { Net, proxyHint } from './net';
import { currentState, hasOwnFolder, inside, joinedFolders, markFolder, newStateId, removeState, saveState, stateOf, stateRoot, type State } from './state';

const NEEDS_LINK = 'The link looks like https://<server>/agent/<vault>, with the key after # when it holds one. Copy it whole from what you were given, in double quotes.';

/** What was handed over, without what a shell put around it: `echo "x"` in cmd prints the quotes, and some add a byte order mark. */
const bare = (text: string): string =>
	text
		.replace(/^\uFEFF/, '')
		.trim()
		.replace(/^(["'])([^]*)\1$/, '$2')
		.trim();

/** A key as someone may hand it over: itself, or the link that holds it. */
const keyIn = (text: string): WorkspaceKey | null => parseWorkspaceKey(text) ?? parseWorkspaceLink(text)?.key ?? null;

/** Which of `join`'s arguments is the link and which the folder: one alone is the folder when the link came another way. */
export function argsOf(args: readonly string[], typed: string | null, env: Record<string, string | undefined>): { link?: string; folder?: string } {
	const [first, second] = args;
	const elsewhere = parseWorkspaceLink(bare(typed ?? env[KEY_VARIABLE] ?? ''));
	return second === undefined && first !== undefined && elsewhere && !first.includes('://') ? { folder: first } : { link: first, folder: second };
}

/**
 * @description The workspace a command line and its environment name.
 * @param link - the first argument, if there is one: a link, with or without its key
 * @param typed - what standard input held (`--stdin`), else null
 * @param env - `OXIDIAN_KEY` holds the key, or the whole link
 * @throws Failure `usage` saying what is missing. Nothing of what was given is repeated: it may hold the key
 */
export function targetOf(link: string | undefined, typed: string | null, env: Record<string, string | undefined>): WorkspaceTarget & { key: WorkspaceKey } {
	const elsewhere = bare(typed ?? env[KEY_VARIABLE] ?? '');
	const target = parseWorkspaceLink(link === undefined ? elsewhere : bare(link));
	if (!target) throw usage(link === undefined ? 'Joining needs the link you were given.' : 'That isn\'t a link to a vault for agents.', NEEDS_LINK);
	const key = target.key ?? keyIn(elsewhere);
	if (key) return { ...target, key };
	if (elsewhere) throw usage(typed === null ? `What ${KEY_VARIABLE} holds isn't a key to a vault.` : 'What standard input held isn\'t a key to a vault.', 'A key starts with oxw1. and is one line without spaces. Ask the person you work for for a new one if part of it is missing.');
	throw usage('The link holds no key.', `Give the key in the environment variable ${KEY_VARIABLE}, or through standard input with --stdin; never as an argument of its own.`);
}

/** What this machine calls itself: a name the server takes. */
const machineName = (asked: string | undefined): string => (asked ?? hostname()).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, LIMITS.nameMax) || 'machine';

/** The real path of the folder to join, made if needed. @throws Failure for one that mustn't be a synced folder */
async function folderToJoin(asked: string): Promise<string> {
	const wanted = resolve(asked);
	let folder: string;
	try {
		await mkdir(wanted, { recursive: true });
		folder = await realpath(wanted);
	} catch (e) {
		const f = failureOf(e);
		throw new Failure(f.exit, 'no-folder', `${wanted} can't be made: ${f.message}`, 'Name another folder: `oxidian join <link> <folder>`.');
	}
	const root = await realpath(stateRoot()).catch(() => stateRoot());
	// The state folder holds the key, and would be synced with the rest.
	if (inside(root, folder) || inside(folder, root) || folder === dirname(folder) || folder === (await realpath(homedir()).catch(() => ''))) throw usage(`${folder} can't be the synced folder: everything in it would go to the vault.`, 'Name a folder of its own: `oxidian join <link> vault`.');
	return folder;
}

/** Whether a folder holds anything but what an earlier join left. */
export const holdsFiles = async (folder: string): Promise<boolean> => (await readdir(folder)).some((name) => name !== OWN_FOLDER);

export interface JoinRequest {
	target: WorkspaceTarget & { key: WorkspaceKey };
	folder: string;
	name?: string;
	version: string;
	fileMax?: number;
	/** Files are in it already, and may go to the vault. */
	useExisting?: boolean;
	/** Which chat joins, when that is known. */
	chat: AgentChatSaid | null;
}

/**
 * @description Joins a workspace in a folder: signs in, and saves what the folder needs to sign in again.
 * @param before - told of the state of a folder that was joined before, once it's sure to be joined again: its background
 *   process must be stopped before the state changes
 * @param runsAs - whether the background process of a folder joined before works already just as one over this state would. It is
 *   then left alone, and the state as it is: it may be at work for a command, and to stop it is to wait until that is done
 * @returns the state, whether it carries on an earlier one, and whether its background process was left alone
 */
export async function join(req: JoinRequest, before: (state: State) => Promise<void>, runsAs: (state: State) => Promise<boolean>): Promise<{ state: State; again: boolean; runs?: true }> {
	const { target, version } = req;
	const folder = await folderToJoin(req.folder);
	const all = await joinedFolders();
	// The mark in the folder may be gone while the state is not (the folder was deleted and made again).
	const known = (await stateOf(folder)) ?? all.find((s) => s.folder === folder) ?? null;
	const same = known && known.server === target.server && known.vault === target.vault && known.agentId === target.key.agentId;
	if (known && !same) throw new Failure(EXIT.usage, 'joined-elsewhere', `${folder} is joined through another access ("${known.self.name}" on ${known.server}).`, `Run \`oxidian leave --folder "${folder}"\` first, or name another folder.`);
	for (const s of all) if (s.folder !== folder && (inside(folder, s.folder) || inside(s.folder, folder))) throw usage(`${folder} and the joined folder ${s.folder} are inside one another.`, 'Name a folder of its own.');
	const strange = (await hasOwnFolder(folder)) && !known;
	if (strange && !req.useExisting)
		throw usage(`${folder} has an .oxidian folder this machine knows nothing of: it was joined from another machine, or came with files from somewhere else.`, 'Name an empty or new folder. If this one is meant, add --use-existing: everything in it then goes to the vault.');
	if (!known && !req.useExisting && (await holdsFiles(folder))) throw usage(`${folder} has files in it already, and everything in a joined folder goes to the vault.`, 'Name an empty or new folder, or add --use-existing if they should.');

	const net = new Net();
	const machine = known?.machine && !req.name ? known.machine : machineName(req.name);
	// In a folder others work in too, all of them are named, as at every other sign-in there.
	if (known) await cameBy(known.id, req.chat);
	const chats = known ? await atWork(known.id) : { chats: req.chat ? [req.chat] : [], unnamed: !req.chat };
	let joined;
	try {
		joined = await joinWorkspace(net.fetch, target, { name: machine, build: version, machine: known?.device.deviceId, hidden: true, ...chats });
	} catch (e) {
		throw joinFailure(e, target, net);
	}
	const { session, device } = joined;
	const stateNow = async (): Promise<State> => {
		// As the background process left it, whose machine may have got another id meanwhile.
		const last = known && ((await currentState(known.id)) ?? known);
		const moved = last && last.device.deviceId !== device.deviceId;
		return {
			v: 1,
			id: last?.id ?? newStateId(),
			folder,
			server: target.server,
			vault: target.vault,
			agentId: target.key.agentId,
			secret: target.key.secret,
			machine,
			device: { personId: device.personId, deviceId: device.deviceId },
			adopt: moved ? (last.adopt ?? last.device.deviceId) : last?.adopt,
			// (Joined again as the same machine, it stays what it was.)
			joinedEmpty: !req.useExisting && (!known || (last?.joinedEmpty && !moved)) ? true : undefined,
			self: session.agent,
			fileMax: req.fileMax ?? last?.fileMax,
			watch: last?.watch ?? false
		};
	};
	if (known) {
		const asItIs = await stateNow();
		// (Without the folder's mark that process is about to end.)
		if ((await stateOf(folder))?.id === known.id && (await runsAs(asItIs))) return { state: asItIs, again: true, runs: true };
		await before(known);
	}
	const state = await stateNow();
	await saveState(state);
	const first = await markFolder(state);
	if (!first) return { state, again: !!known };
	// Another `join` was first in this folder, a moment ago: this one goes on with what that one made, and forgets its own.
	await removeState(state);
	const alike = first.server === state.server && first.vault === state.vault && first.agentId === state.agentId && first.secret === state.secret;
	return alike ? { state: first, again: true } : join(req, before, runsAs);
}

function joinFailure(e: unknown, target: WorkspaceTarget, net: Net): Failure {
	if (!(e instanceof SyncError)) return failureOf(e, target.server);
	switch (e.code) {
		case 'network': {
			const f = offline(target.server, net.down ?? undefined);
			return new Failure(f.exit, f.code, f.message, `${proxyHint() ?? 'This machine must be allowed to connect to that address: if its network is restricted, ask for it to be added.'} Then run the same command again.`);
		}
		case 'not-found':
			return new Failure(EXIT.failed, 'no-workspaces', `${target.server} has no vault "${target.vault}" for agents.`, 'Check the link, or ask the person you work for to update their Oxidian server.');
		case 'unauthorized':
			return new Failure(EXIT.signedOut, 'unauthorized', 'The server doesn\'t take this key: it was replaced, or part of it is missing.', 'Copy the link whole, in double quotes. If it\'s right, ask the person you work for for a new key.');
		case 'agent-ended':
			return new Failure(EXIT.signedOut, 'agent-ended', ENDED, 'Ask the person who gave it for a new one.');
		default:
			return failureOf(e, target.server);
	}
}
