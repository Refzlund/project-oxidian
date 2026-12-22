/*
	──────────────────────────────
	  One process at a time, and how to talk to it
	──────────────────────────────
	Whichever process has a joined folder open (the background one, or a command that runs alone) listens on this machine
	only, and says where in `process.json` in the state folder, with a secret of its own that callers must show. That file is
	also the lock: a process that is gone doesn't answer any more, so its lock is free, whatever process has its number now.

	One line of JSON each way: `{ token, call, args }`, answered by `{ ok: true, value }` or a failure.

	→ KEY: plain TCP, not HTTP. A proxy set for the machine would be sent these requests, and a page in a browser could make
	  them; neither can speak this. Anyone else on the machine lacks the secret, which only this user can read.
*/
import { timingSafeEqual } from 'node:crypto';
import { open, readFile, stat, unlink } from 'node:fs/promises';
import { createConnection, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { randomId } from '@oxidian/protocol';
import { Failure, failureOf } from './failure';
import { EXIT, type FailureJson } from './index';

const FILE = 'process.json';
/** Longest line taken: an answer (a list of a whole vault), and a call, read before it's known who makes it. */
const ANSWER_MAX = 256 * 1024 * 1024;
const CALL_MAX = 1024 * 1024;
/** How long a caller waits for a sign of life from the process that says it has the folder. */
const ALIVE_MS = 10_000;
/** A lock file with nothing in it yet is being written; one still empty after this was left by a killed process. */
const EMPTY_MS = 5_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | null)?.code ?? '';

/** Who has the folder open, as `process.json` says. */
export interface Holder {
	pid: number;
	port: number;
	token: string;
	/** `background`: it takes commands; `command`: a command of its own, soon done. */
	kind: 'background' | 'command';
	version: string;
}

type Handler = (call: string, args: unknown) => Promise<unknown>;

/** Reads one line from a socket. @throws when it closes first, or the line is too long */
function readLine(socket: Socket, max: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const pieces: Buffer[] = [];
		let size = 0;
		socket.on('data', (piece: Buffer) => {
			const end = piece.indexOf(10);
			pieces.push(end < 0 ? piece : piece.subarray(0, end));
			size += piece.length;
			if (end >= 0) resolve(Buffer.concat(pieces).toString('utf8'));
			else if (size > max) reject(new Error('the line is too long'));
		});
		socket.on('error', reject);
		socket.on('close', () => reject(new Error('the connection closed')));
	});
}

const sameSecret = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The state folder's lock, held by this process, and its line to other commands. */
export class Lock {
	private constructor(
		private readonly dir: string,
		readonly holder: Holder,
		private readonly server: Server,
		private readonly calls: { handler: Handler | null }
	) {}

	/**
	 * @description Takes the lock of a state folder.
	 * @returns it, or who has it
	 */
	static async take(dir: string, kind: Holder['kind'], version: string): Promise<Lock | Holder> {
		const calls: { handler: Handler | null } = { handler: null };
		const token = randomId(32);
		const server = createServer((socket) => void answer(socket, token, calls));
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolve);
		});
		// The process ends when its work does, not when nobody calls any more.
		server.unref();
		const holder: Holder = { pid: process.pid, port: (server.address() as AddressInfo).port, token, kind, version };
		try {
			for (;;) {
				if (await create(join(dir, FILE), JSON.stringify(holder))) return new Lock(dir, holder, server, calls);
				const other = await holderOf(dir);
				if (other) {
					server.close();
					return other;
				}
			}
		} catch (e) {
			server.close();
			throw e;
		}
	}

	/** Takes calls from now on. Until then callers are told it's starting. */
	serve(handler: Handler): void {
		this.calls.handler = handler;
	}

	async release(): Promise<void> {
		this.server.close();
		const text = await readFile(join(this.dir, FILE), 'utf8').catch(() => '');
		// Only its own: never one another process has taken since.
		if (text.includes(this.holder.token)) await unlink(join(this.dir, FILE)).catch(() => undefined);
	}
}

/**
 * @description Opens the lock file, past the moment in which Windows is removing the last one: until every process has let
 * go of it, opening that name says "not permitted" rather than "not there".
 * @param ms - how long that may last; a folder this user may really not use has to be told
 */
export async function pastRemoval<T>(work: () => Promise<T>, ms = EMPTY_MS, windows = process.platform === 'win32'): Promise<T> {
	for (const until = Date.now() + ms; ; await pause(50)) {
		try {
			return await work();
		} catch (e) {
			if (!windows || Date.now() >= until || !['EPERM', 'EBUSY'].includes(codeOf(e))) throw e;
		}
	}
}

/** Makes a file only this user can read, unless one is there. */
async function create(at: string, text: string): Promise<boolean> {
	let file;
	try {
		file = await pastRemoval(() => open(at, 'wx', 0o600));
	} catch (e) {
		if (codeOf(e) === 'EEXIST') return false;
		throw e;
	}
	try {
		await file.writeFile(text);
	} finally {
		await file.close();
	}
	return true;
}

/**
 * @description The process that has a state folder open, asked to be sure it lives. A lock whose process is gone is removed.
 * @returns null when there is none
 */
export async function holderOf(dir: string): Promise<Holder | null> {
	const at = join(dir, FILE);
	for (;;) {
		let text: string;
		try {
			text = await pastRemoval(() => readFile(at, 'utf8'));
		} catch (e) {
			if (codeOf(e) === 'ENOENT') return null;
			throw e;
		}
		const holder = parseHolder(text);
		if (!holder) {
			const s = await stat(at).catch(() => null);
			if (s && Date.now() - s.mtimeMs < EMPTY_MS) {
				await pause(50);
				continue;
			}
		} else if (await lives(holder)) return holder;
		await removeDead(at, text);
	}
}

function parseHolder(text: string): Holder | null {
	try {
		const h = JSON.parse(text) as Partial<Holder>;
		return typeof h.port === 'number' && typeof h.token === 'string' && typeof h.pid === 'number' ? (h as Holder) : null;
	} catch {
		// RECOVER: cut off, or still being written: the caller tells the two apart by its age.
		return null;
	}
}

/** Whether the holder answers. One that takes the connection and says nothing in time counts as alive when its process is. */
async function lives(holder: Holder): Promise<boolean> {
	try {
		await call(holder, 'ping', null, ALIVE_MS);
		return true;
	} catch (e) {
		if (e instanceof Failure && e.code === 'busy') return processExists(holder.pid);
		return false;
	}
}

function processExists(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return codeOf(e) === 'EPERM';
	}
}

/** Removes a dead process's lock, but only that one: two commands may find it at once, and one may have taken it since. */
async function removeDead(at: string, text: string): Promise<void> {
	const claim = `${at}.old`;
	if (!(await create(claim, ''))) {
		const s = await stat(claim).catch(() => null);
		if (s && Date.now() - s.mtimeMs > EMPTY_MS * 2) await unlink(claim).catch(() => undefined);
		return pause(50);
	}
	try {
		if ((await readFile(at, 'utf8').catch(() => null)) === text) await unlink(at);
	} finally {
		await unlink(claim).catch(() => undefined);
	}
}

/** One caller: its line, and the answer. Whatever isn't a call with the right secret is hung up on. */
async function answer(socket: Socket, token: string, calls: { handler: Handler | null }): Promise<void> {
	socket.setTimeout(ALIVE_MS, () => socket.destroy());
	try {
		const asked = JSON.parse(await readLine(socket, CALL_MAX)) as { token?: unknown; call?: unknown; args?: unknown };
		if (typeof asked.token !== 'string' || !sameSecret(asked.token, token) || typeof asked.call !== 'string') return void socket.destroy();
		socket.setTimeout(0);
		let reply: { ok: true; value: unknown } | FailureJson;
		if (asked.call === 'ping') reply = { ok: true, value: null };
		else
			try {
				if (!calls.handler) throw new Failure(EXIT.failed, 'starting', 'The background process is still starting.');
				reply = { ok: true, value: (await calls.handler(asked.call, asked.args)) ?? null };
			} catch (e) {
				reply = failureOf(e).json;
			}
		socket.end(`${JSON.stringify(reply)}\n`);
	} catch {
		// RECOVER: the caller went away, or never spoke this language: there is nobody to answer.
		socket.destroy();
	}
}

/**
 * @description Asks the process that has a folder open to do something.
 * @param ms - how long it may take to answer; none: as long as it takes
 * @throws Failure: the call's own; `busy` when it takes longer than `ms`; `gone` when the process isn't there (any more)
 */
export async function call<T>(holder: Holder, name: string, args: unknown, ms?: number): Promise<T> {
	const socket = createConnection({ host: '127.0.0.1', port: holder.port });
	let late = false;
	const timer = ms === undefined ? null : setTimeout(() => ((late = true), socket.destroy()), ms);
	try {
		const answered = readLine(socket, ANSWER_MAX);
		socket.write(`${JSON.stringify({ token: holder.token, call: name, args })}\n`);
		const reply = JSON.parse(await answered) as { ok: true; value: T } | FailureJson;
		if (reply.ok) return reply.value;
		throw Failure.from(reply);
	} catch (e) {
		if (e instanceof Failure) throw e;
		if (late) throw new Failure(EXIT.failed, 'busy', 'The background process didn\'t answer in time.');
		throw new Failure(EXIT.failed, 'gone', 'The background process stopped before it answered.', 'Run the command again; if it stops again, run `oxidian log`.');
	} finally {
		if (timer) clearTimeout(timer);
		socket.destroy();
	}
}
