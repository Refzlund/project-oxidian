/*
	──────────────────────────────
	     The background process
	──────────────────────────────
	Keeps one joined folder in step between commands, and does what the commands ask over its `Lock`. It's this same program,
	started again with `background <state id>`, apart from the shell that ran `join` and holding none of its streams (an
	agent's shell waits for those to close).

	→ KEY: it ends by itself when there is nothing left for it to do: the workspace ended, or the folder is gone. The next
	  command then finds nobody, and says so in its own words.
*/
import { appendFile, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { KEY_VARIABLE, LIMITS } from '@oxidian/protocol';
import { call, holderOf, Lock, type Holder } from './control';
import { FolderGone } from './disk';
import { Failure, failureOf } from './failure';
import { EXIT } from './index';
import { launch } from './launch';
import { nextLookIn } from './looks';
import { Machine } from './machine';
import { proxyPlan, RESTARTED, runtime } from './net';
import { stateDir, worksFrom, type State } from './state';
import { Strays } from './stray';

/** The word the program is started with to be the background process. */
export const BACKGROUND = 'background';
const LOG = 'log.txt';
const LOG_MAX = 1024 * 1024;
/** A whole pass this often, whatever was seen: for anything a look or the server's push missed. */
const PASS_MS = 5 * 60_000;
/** How long the background process may take to be ready to take commands. */
const READY_MS = 90_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ── Its log ──

/** Whatever has the shape of a workspace key, for the log: it never holds one, not even one an error repeated. */
const KEYS = /oxw1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

/** Writes lines to the state folder's log, one after another; the file begins anew when it's large, the last one kept. */
export function logTo(dir: string, secret: string): (line: string) => void {
	const at = join(dir, LOG);
	let turn: Promise<void> = Promise.resolve();
	return (line) => {
		const clean = line.replaceAll(secret, '…').replace(KEYS, '…').replace(/[\r\n]+/g, ' ');
		turn = turn
			.then(async () => {
				if (((await stat(at).catch(() => null))?.size ?? 0) > LOG_MAX) await rename(at, `${at}.1`);
				await appendFile(at, `${new Date().toISOString()} ${clean}\n`, { mode: 0o600 });
			})
			// RECOVER: a log that can't be written (a full disk) must not stop the syncing it's about.
			.catch(() => undefined);
	};
}

/** The last lines of the log, oldest first. */
export async function lastLines(dir: string, n: number): Promise<string[]> {
	const text = await readFile(join(dir, LOG), 'utf8').catch(() => '');
	return text.split('\n').filter(Boolean).slice(-n);
}

// ── Starting it ──

/**
 * @description Starts the background process of a joined folder, and waits until it takes commands.
 * @param script - the program's own file
 * @throws Failure when it isn't there in time, with the end of its log
 */
export async function startBackground(state: State, script: string): Promise<Holder> {
	const dir = stateDir(state.id);
	const env: NodeJS.ProcessEnv = { ...process.env, ...(proxyPlan(process.env, runtime()) === 'restart' ? { NODE_USE_ENV_PROXY: '1', [RESTARTED]: '1' } : {}) };
	// It reads the key from the state folder; what isn't in its environment can't be read there.
	delete env[KEY_VARIABLE];
	// Not in the synced folder: a process standing in it keeps Windows from removing it.
	const started = await launch({ exe: process.execPath, args: [...process.execArgv, script, BACKGROUND, state.id], cwd: dir, env });

	const until = Date.now() + READY_MS;
	let ended: string | null = null;
	while (Date.now() < until) {
		// (Asked before the lock is looked at: one that ended after that look had it, or never will.)
		ended = started.ended();
		const holder = await holderOf(dir);
		if (holder?.kind === 'background' && (await isReady(holder))) return holder;
		// (One started here ends at once when another command's was first: that one is waited for.)
		if (ended !== null && holder?.kind !== 'background') break;
		await pause(100);
	}
	const last = (await lastLines(dir, 3)).map((l) => l.slice(l.indexOf(' ') + 1));
	throw new Failure(EXIT.failed, 'no-background', `The background process didn't start: ${ended ?? 'it took too long'}.${last.length ? ` It last said: ${last.join(' / ')}` : ''}`, 'Every command works without it too: `oxidian flush` sends what changed. `oxidian watch` tries again.');
}

/**
 * @description Whether a folder's background process runs, and works from what one started now over `state` would (`worksFrom`): then it
 *   may as well go on.
 * @returns false where it says no, or doesn't say yes soon
 * @throws Failure `unreachable` when one lives where this process can't reach it
 */
export async function runsAs(state: State, script: string, version: string): Promise<boolean> {
	const holder = await holderOf(stateDir(state.id));
	if (holder?.kind !== 'background' || holder.version !== version) return false;
	try {
		return await call<boolean>(holder, 'runs-as', worksFrom(state, script), 10_000);
	} catch {
		// RECOVER: starting, stopping, or out of reach of the server: the caller starts another in its place.
		return false;
	}
}

async function isReady(holder: Holder): Promise<boolean> {
	try {
		await call(holder, 'ready', null, 10_000);
		return true;
	} catch {
		// RECOVER: still starting, or gone again: the caller looks on until its time is up.
		return false;
	}
}

// ── Being it ──

/** Runs the background process of a joined folder until it's told to stop, or has nothing left to do. */
export async function runBackground(state: State, version: string): Promise<void> {
	const dir = stateDir(state.id);
	const log = logTo(dir, state.secret);
	let lock = await Lock.take(dir, 'background', version);
	// A command at work by itself is soon done; another background process means this one isn't needed.
	for (const until = Date.now() + READY_MS; !(lock instanceof Lock) && lock.kind === 'command' && Date.now() < until; await pause(200)) lock = await Lock.take(dir, 'background', version);
	if (!(lock instanceof Lock)) return;

	let stopping!: () => void;
	const stopped = new Promise<void>((resolve) => (stopping = resolve));
	let ending = false;
	const end = (why: string) => {
		if (!ending) log(`stopping: ${why}`);
		ending = true;
		stopping();
	};
	lock.onLost = () => end('another process has the folder now');
	for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => end(signal));
	// What failed is unknown, so this process ends all the same, but in order: with the command at work answered, and this said.
	new Strays((e) => {
		log(`unexpected: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
		end('an unexpected error');
	});

	try {
		log(`started, version ${version}, on ${runtime().bun ? 'Bun' : `Node ${runtime().node}`}`);
		const machine = await Machine.open(state, { version, log }, true);
		machine.onSignedOut = (code) => end(code === 'agent-ended' ? 'the access ended' : 'its key no longer works');
		// The next command starts another, which opens what is on the disk.
		machine.onBroken = () => end('what it remembers can\'t be written');
		const at = new Work(machine, log, end);
		await machine.lookAround();
		await machine.begin();
		await machine.leaveOutChats();
		lock.serve(async (name, args) => {
			if (name === 'ready') return null;
			if (name === 'stop') return at.close(() => end('asked to'));
			if (name === 'runs-as') return at.runsAs(args as string);
			return at.run(name, args);
		});
		at.start();
		await stopped;
		await at.close(() => {});
		await machine.end();
	} catch (e) {
		log(`failed: ${failureOf(e).message}`);
		throw e;
	} finally {
		await lock.release();
	}
}

/** What the background process does over and over, and what commands ask in between. */
class Work {
	private timers = new Set<ReturnType<typeof setTimeout>>();
	private closed = false;
	/** Commands at work: the engine isn't made anew under them. */
	private busy = 0;
	private moved = false;
	private anew: Promise<void> | null = null;

	constructor(
		private readonly machine: Machine,
		private readonly log: (line: string) => void,
		private readonly end: (why: string) => void
	) {
		machine.onMoved = () => (this.moved = true);
	}

	async run(name: string, args: unknown): Promise<unknown> {
		if (this.closed) throw new Failure(EXIT.failed, 'stopping', 'The background process is stopping.', 'Run the command again.');
		await this.anew;
		this.busy++;
		try {
			// Whoever asks this has said who they are by now (`cameBy`).
			await this.machine.nameChats();
			return await this.machine.run(name, args);
		} finally {
			this.busy--;
		}
	}

	/**
	 * @description Whether this goes on, works from what `wanted` stands for (`worksFrom`), and has heard of all its rights. It changes nothing.
	 * @throws when the server is out of its reach: the caller has just reached it
	 */
	async runsAs(wanted: string): Promise<boolean> {
		if (worksFrom(this.machine.state, process.argv[1]) !== wanted) return false;
		const knows = await this.machine.knowsSelf();
		// (Asked now: `stop` may have come meanwhile.)
		return knows && !this.closed;
	}

	/** Runs `task`, and again after the time it answers, for as long as this works. */
	private every(first: number, name: string, task: () => Promise<number>): void {
		if (this.closed) return;
		const timer = setTimeout(async () => {
			this.timers.delete(timer);
			let next = PASS_MS;
			try {
				next = await task();
			} catch (e) {
				if (e instanceof FolderGone) return this.end(e.message);
				this.log(`${name}: ${e instanceof Error ? e.message : String(e)}`);
				next = 30_000;
			}
			this.every(next, name, task);
		}, first);
		this.timers.add(timer);
	}

	start(): void {
		this.every(1_000, 'looking at the folder', async () => {
			await this.startAnew();
			// (Those whose command ended before it asked for anything.)
			await this.machine.nameChats();
			return nextLookIn(await this.machine.lookAround());
		});
		this.every(PASS_MS, 'a pass', async () => {
			await this.machine.engine.syncNow();
			await this.machine.leaveOutChats();
			return PASS_MS;
		});
		this.every(LIMITS.claimRenewMs, 'renewing claims', async () => {
			await this.machine.renewClaims();
			return LIMITS.claimRenewMs;
		});
	}

	/** Once the server knows this machine by another id: makes the engine anew as that one, when no command is at work. */
	private async startAnew(): Promise<void> {
		if (!this.moved || this.busy) return;
		this.moved = false;
		this.log('the server knows this machine by a new id; starting anew over the same files');
		this.anew = this.machine.startAnew().finally(() => (this.anew = null));
		await this.anew;
	}

	/** Takes nothing more on, lets the commands at work finish, and then tells `after`. */
	async close(after: () => void): Promise<null> {
		this.closed = true;
		for (const timer of this.timers) clearTimeout(timer);
		while (this.busy) await pause(20);
		await this.anew;
		// The caller of `stop` gets its answer first.
		setTimeout(after, 50);
		return null;
	}
}
