/*
	──────────────────────────────
	          Commands
	──────────────────────────────
	From a command line to an answer. What a folder's work needs is asked of its background process when that runs, and done
	here, under the same lock, when it doesn't.
*/
import { realpath } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { fetchCommand, LIMITS, parse, VaultPathSchema, workspaceAddress } from '@oxidian/protocol';
import { numberOf, vaultPath, type Asked } from './args';
import { lastLines, runsAs, startBackground } from './background';
import { scriptAs } from './called';
import { cameBy, chatOf } from './chats';
import { call, holderOf, Lock, type Holder } from './control';
import { Failure, failureOf, usage } from './failure';
import { EXIT, type ClaimJson, type DoneJson, type FlushJson, type JoinJson, type KeepJson, type LaneJson, type ListJson, type LogJson, type StatusJson } from './index';
import { argsOf, join, targetOf } from './join';
import { endOf, givenHidden, Machine } from './machine';
import { serveMcp } from './mcp';
import { runtime } from './net';
import { currentState, findJoined, removeState, saveState, stateDir, type State } from './state';
import { claimText, doneText, flushText, joinText, keepText, laneText, listText, logText, statusText } from './text';

/** What a command runs in. */
export interface Context {
	version: string;
	/** The program's own file, to start the background process with. */
	script: string;
	/** Where the caller stands, its real path. */
	cwd: string;
}

/** A command's answer: as JSON, and as lines of text. Its exit code is `json.exit`, 0 without one. */
export interface Answer {
	json: object & { ok: boolean; exit?: number };
	text: string[];
}

/** How long a command waits for another one that has the folder open. */
const TURN_MS = 10 * 60_000;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The background process of a folder, started again when it should run and doesn't. Null: there is none. */
async function background(state: State, ctx: Context): Promise<Holder | null> {
	const holder = await holderOf(stateDir(state.id));
	if (holder?.kind === 'background') {
		if (holder.version === ctx.version) return holder;
		// Another version of the program was downloaded since: the folder goes on with that one.
		await stopBackground(state);
	} else if (holder) return null;
	if (!state.watch) return null;
	try {
		return await startBackground(state, ctx.script);
	} catch {
		// RECOVER: the command does the work itself, and says itself what is wrong with the workspace, the folder or the server.
		return null;
	}
}

/** Has a folder's background process do something, or does it here. */
async function ask<T>(state: State, ctx: Context, name: string, args: unknown): Promise<T> {
	const until = Date.now() + TURN_MS;
	let lost = 0;
	for (;;) {
		const holder = await background(state, ctx);
		if (holder) {
			try {
				return await call<T>(holder, name, args);
			} catch (e) {
				// Not begun: it was started a moment ago by another command, or is on its way out.
				const early = e instanceof Failure && ['starting', 'stopping'].includes(e.code);
				// It ended under this one, which may have been done or not: asked again when doing it twice changes nothing.
				const ended = e instanceof Failure && e.code === 'gone' && lost++ < 2;
				if (ended && !mayRepeat(name, args)) throw new Failure(EXIT.failed, 'unknown-outcome', 'The background process stopped before it said whether that was done.', 'Look with `oxidian lane list` and `oxidian lane diff` before you run it again.');
				if (!(early || ended) || Date.now() > until) throw e;
				await pause(200);
				continue;
			}
		}
		const lock = await Lock.take(stateDir(state.id), 'command', ctx.version);
		if (lock instanceof Lock) {
			try {
				return await alone<T>(state, ctx, name, args);
			} finally {
				await lock.release();
			}
		}
		if (Date.now() > until) throw new Failure(EXIT.failed, 'busy', 'Another oxidian command has had this folder open for 10 minutes.', 'Wait for it to end, or stop it.');
		await pause(200);
	}
}

/** Whether asking for something twice does no more than once. A lane opened, merged or discarded twice isn't what was meant. */
export const mayRepeat = (name: string, args: unknown): boolean => name !== 'lane' || ['list', 'diff'].includes((args as { do: string }).do);

/** Does something with nobody else at work in the folder, whose lock the caller holds. */
async function alone<T>(state: State, ctx: Context, name: string, args: unknown): Promise<T> {
	const machine = await Machine.open(state, { version: ctx.version });
	const done = machine.prepare(name, args);
	try {
		const syncs = !Machine.SERVER_ALONE.has(name);
		if (syncs) await machine.begin();
		const answer = (await machine.run(name, args)) as T;
		// Now rather than first: this may be what sent the last of theirs.
		if (syncs) await machine.leaveOutChats();
		return answer;
	} finally {
		done();
		await machine.end();
	}
}

async function stopBackground(state: State): Promise<void> {
	const dir = stateDir(state.id);
	const holder = await holderOf(dir);
	if (holder?.kind !== 'background') return;
	await call(holder, 'stop', null).catch((e: unknown) => {
		// Gone meanwhile, which is what was asked for.
		if (!(e instanceof Failure) || !['gone', 'starting'].includes(e.code)) throw e;
	});
	const until = Date.now() + 60_000;
	while ((await holderOf(dir))?.token === holder.token) {
		if (Date.now() > until) throw new Failure(EXIT.failed, 'busy', 'The background process doesn\'t stop.', `End process ${holder.pid}, then run the command again.`);
		await pause(50);
	}
}

/** Runs one command. @throws Failure */
export async function runCommand({ command, args, options }: Asked, ctx: Context): Promise<Answer> {
	if (command === 'join') return joinCommand(args, options, ctx);
	if (command === 'mcp') return mcpCommand(args[0], options);

	const state = await findJoined(typeof options.folder === 'string' ? options.folder : null, ctx.cwd, command === 'leave');
	const chat = chatOf(options);
	// These two ask nothing of the vault, and change nothing in it.
	if (command !== 'log' && command !== 'stop') await cameBy(state.id, chat);
	const pathOf = (typed: string) => vaultPath(typed, state.folder, ctx.cwd);
	const folderOf = (typed: string) => pathOf(typed) || fail('The whole vault can\'t be used here; name a folder in it.');
	const asked = <T>(name: string, about: unknown = null) => ask<T>(state, ctx, name, about);

	switch (command) {
		case 'ls': {
			const json = await asked<ListJson>('list', { path: args[0] === undefined ? '' : pathOf(args[0]), deep: !!options.deep, properties: !!options.properties });
			return { json, text: listText(json) };
		}
		case 'add':
		case 'drop': {
			const json = await asked<KeepJson>(command, { paths: [...new Set(args.map(pathOf))] });
			return { json, text: keepText(json) };
		}
		case 'status': {
			const json = await asked<StatusJson>('status');
			return { json, text: json.newer ? [...statusText(json), '', fetchCommand(state.server, runtime().bun ? 'bun' : 'node', scriptAs().replaceAll('"', ''))] : statusText(json) };
		}
		case 'flush': {
			const wait = numberOf(options, 'wait', 0, 86_400);
			const { allowDelete, allowNew } = flushNames(args, options, pathOf);
			const json = await asked<FlushJson>('flush', { allowDeletes: !!options['allow-deletes'], allowDelete, allowMoves: !!options['allow-moves'], allowNew, waitMs: wait === undefined ? undefined : wait * 1000 });
			return { json, text: flushText(json) };
		}
		case 'claim':
		case 'release': {
			const json = await asked<ClaimJson>(command, { folder: folderOf(args[0]) });
			return { json, text: claimText(json) };
		}
		case 'lane': {
			const json = await asked<LaneJson>('lane', { ...laneArgs(args, options, pathOf, folderOf), chat: chat?.id });
			return { json, text: laneText(json) };
		}
		case 'watch': {
			// Said before it's started, so that a command that finds it gone knows to start it again.
			await wantBackground(state, true);
			const holder = await holderOf(stateDir(state.id));
			if (holder?.kind !== 'background') await startBackground(state, ctx.script);
			return done(state, true);
		}
		case 'stop':
			await stopBackground(state);
			await wantBackground(state, false);
			return done(state, false);
		case 'leave':
			await asked('leave', { force: !!options.force }).catch((e: unknown) => {
				// A workspace that ended, or a folder that is gone, is left all the same: nothing more can be sent.
				// (Told by the background process it's a `Failure`; met here, the error itself.)
				const f = failureOf(e);
				if (!(f.exit === EXIT.signedOut || f.code === 'folder-gone' || (options.force && e instanceof Failure))) throw e;
			});
			await stopBackground(state);
			await removeState(state);
			return done(state, false);
		case 'log': {
			const json: LogJson = { ok: true, lines: await lastLines(stateDir(state.id), numberOf(options, 'lines', 1, 100_000) ?? 40) };
			return { json, text: logText(json) };
		}
		default:
			throw usage(`There is no command "${command}".`);
	}
}

/** Remembers whether a folder should sync in the background, over its state as it is now. */
async function wantBackground(state: State, watch: boolean): Promise<void> {
	await saveState({ ...((await currentState(state.id)) ?? state), watch });
}

function fail(message: string): never {
	throw usage(message);
}

function done(state: State, watching: boolean): Answer {
	const json: DoneJson = { ok: true, folder: state.folder, watching };
	return { json, text: doneText(json) };
}

/**
 * The files `flush` was told to let go, by what each was named for, as the vault names them. Files that follow an option belong to it.
 * → KEY: named, and never more than that. Where it isn't clear which of the two a file was named for, nothing is done. A name copied
 *   from `status` is a path in the vault, though typed beside the folder it can be read as one on the disk (`vaultPath`): `vault/a.md`,
 *   where the vault has a folder `vault` too. For a delete it's that file first, if it's missing here.
 */
export function flushNames(args: readonly string[], options: Asked['options'], pathOf: (typed: string) => string): { allowDelete: string[][]; allowNew: string[] } {
	const [toDelete, asNew] = ['allow-delete', 'allow-new'].map((name) => options[name] as string[] | undefined);
	if (toDelete && options['allow-deletes']) throw usage('--allow-deletes deletes all that is missing here, --allow-delete only what it names. Give one of the two.');
	if (args.length && !toDelete && !asNew) throw usage('`oxidian flush` takes no files: it sends everything.');
	if (args.length && toDelete && asNew) throw usage('With both --allow-delete and --allow-new, each file needs its own: --allow-delete <file> --allow-delete <file> --allow-new <file>.');
	const paths = (name: string, given: string[] | undefined) =>
		(given ? [...given, ...args] : []).map((typed) => {
			const path = pathOf(typed);
			if (path === '') throw usage(`--${name} names files, one by one.`);
			return { typed, path };
		});
	return {
		allowDelete: paths('allow-delete', toDelete).map(({ typed, path }) => (typed !== path && parse(VaultPathSchema, typed) !== null ? [typed, path] : [path])),
		allowNew: paths('allow-new', asNew).map(({ path }) => path)
	};
}

/** What a lane command asks of the machine, its paths as the vault names them. */
function laneArgs(args: string[], options: Asked['options'], pathOf: (typed: string) => string, folderOf: (typed: string) => string): Parameters<Machine['lane']>[0] {
	const [what, ...rest] = args;
	const text = (name: string) => (typeof options[name] === 'string' ? options[name] : undefined);
	const lane = text('lane');
	const goOn = !!options['go-on'];
	if (what === 'open') {
		const base = text('base');
		if (rest.length !== 1 || !base) throw usage('`oxidian lane open` needs a name and the folder it changes.', 'Usage: oxidian lane open <name> --base <folder>');
		const into = text('in');
		if (into !== undefined && !/^\.[^\\/]+$/.test(into)) throw usage(`--in takes the name of a hidden folder in the base, such as .scratch.`);
		return { do: what, args: rest, base: folderOf(base), goOn, in: into };
	}
	const keep: Record<string, 'lane' | 'base'> = {};
	for (const choice of (options.keep as string[] | undefined) ?? []) {
		const [, path, whose] = /^(.+)=(lane|base)$/.exec(choice) ?? fail(`--keep ${choice}: write --keep <file>=lane or --keep <file>=base.`);
		keep[pathOf(path)] = whose as 'lane' | 'base';
	}
	// A lane's name isn't a path: only the machine can tell the two apart, by the lanes there are.
	return { do: what, args: rest.map((a, i) => (i === 0 && !lane && !/[\\/]/.test(a) ? a : pathOf(a))), lane, keep: options.keep ? keep : undefined, goOn };
}

async function joinCommand(args: string[], options: Asked['options'], ctx: Context): Promise<Answer> {
	const typed = options.stdin ? await text(process.stdin) : null;
	const chat = chatOf(options);
	const { link, folder } = argsOf(args, typed, process.env);
	const target = targetOf(link, typed, process.env);
	const megabytes = numberOf(options, 'max-file', 1, 10_000);
	let watching = !options['no-watch'];
	const { state, again, runs } = await join(
		{
			target,
			folder: folder ?? (typeof options.folder === 'string' ? options.folder : 'vault'),
			name: typeof options.name === 'string' ? options.name : undefined,
			version: ctx.version,
			fileMax: megabytes === undefined ? undefined : Math.min(megabytes * 1024 * 1024, Number.MAX_SAFE_INTEGER),
			useExisting: !!options['use-existing'],
			chat
		},
		stopBackground,
		// (Where the state says that nothing is to run, one that does is gone soon, or no command would start it again once it's gone.)
		async (now) => watching && now.watch && runsAs(now, ctx.script, ctx.version)
	);
	await cameBy(state.id, chat);
	if (!runs) await wantBackground(state, watching);
	if (watching && !runs)
		try {
			await startBackground(state, ctx.script);
		} catch {
			// RECOVER: a machine that lets nothing run on between commands. Each of them then syncs by itself, and the answer
			// says so; starting it isn't tried again before every one.
			watching = false;
			await wantBackground(state, false);
		}
	const { self } = state;
	// The folders again from the sign-in just made; `hidden` ones aren't an agent's to know of.
	const json: JoinJson = { ok: true, folder: state.folder, workspace: self.name, person: self.personName, folders: self.folders, ...givenHidden(self), includePrivate: self.includePrivate, expires: endOf(self.expires), watching, again, chat: chat?.id ?? null };
	return { json, text: joinText(json) };
}

/** Serves MCP until its input ends; it answers nothing itself. */
async function mcpCommand(link: string | undefined, options: Asked['options']): Promise<Answer> {
	const env = process.env;
	const chat = chatOf(options);
	let target;
	if (link !== undefined || env.OXIDIAN_KEY?.includes('/agent/')) target = targetOf(link, null, env);
	else {
		const state = await findJoined(typeof options.folder === 'string' ? options.folder : null, await realpath(process.cwd()));
		target = { server: state.server, vault: state.vault, key: { agentId: state.agentId, secret: state.secret } };
	}
	process.stderr.write(`oxidian: serving ${workspaceAddress(target.server, target.vault)} over standard input and output.\n`);
	await serveMcp({ ...target, chat: chat?.id }, process.stdin, process.stdout, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(LIMITS.offlinePollMs * 12) }));
	return { json: { ok: true }, text: [] };
}
