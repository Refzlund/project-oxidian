import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, sep } from 'node:path';
import { buildProgram, type BuiltProgram } from '@oxidian/cli/build';
import { PROGRAM_FILE, workspaceAddress, workspaceLink } from '@oxidian/protocol';
import type { MadeAgent } from './agent-harness';
import type { World } from './harness';

/*
	The built `oxidian` program, run as an agent runs it: a process of its own, under Node or Bun, in a folder of its own with a
	state folder of its own. Nothing of it is imported by the tests.
*/

export type Runtime = 'node' | 'bun';

/**
 * What runs the program where a test doesn't say: Bun, as the instruction names it. With `OXIDIAN_PROGRAM_RUNTIME=node` every
 * test of the program runs it under Node instead.
 */
export const USUAL: Runtime = process.env.OXIDIAN_PROGRAM_RUNTIME === 'node' ? 'node' : 'bun';

/** What agents' programs tell the commands they run of their chat: whoever runs the tests may be in one. */
const NO_CHAT = Object.fromEntries(['CLAUDE_CODE_REMOTE_SESSION_ID', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'COPILOT_AGENT_SESSION_ID', 'OPENCODE_SESSION_ID'].map((name) => [name, undefined]));

/** Whether the program can hold a live socket there: Node has them from 22 on. Without, it asks over HTTP now and then. */
export const hasSockets = (runtime: Runtime): boolean => runtime === 'bun' || Number(new TextDecoder().decode(Bun.spawnSync(['node', '-p', 'process.versions.node.split(".")[0]']).stdout)) >= 22;

/** What one run of the program came to. */
export interface Ran {
	code: number;
	out: string;
	err: string;
	/** Its answer, when it was run with `--json`. */
	json: any;
}

let code: Promise<BuiltProgram> | null = null;
/** The program, built once per test process: for a server to hand out (`World`'s `program`). */
export const builtProgram = (): Promise<BuiltProgram> => (code ??= buildProgram());

let built: Promise<string> | null = null;
/** Its file, for the machines that already have it. */
const program = (): Promise<string> =>
	(built ??= (async () => {
		const at = join(await realpath(await mkdtemp(join(tmpdir(), 'oxidian-built-'))), PROGRAM_FILE);
		await writeFile(at, (await builtProgram()).code);
		return at;
	})());

/** A machine an agent works on: a folder it stands in, and a state folder. */
export class Box {
	private constructor(
		readonly dir: string,
		readonly runtime: Runtime,
		private readonly script: string
	) {}

	static async make(runtime: Runtime = USUAL): Promise<Box> {
		const dir = await realpath(await mkdtemp(join(tmpdir(), 'oxidian-box-')));
		await mkdir(join(dir, 'work'));
		return new Box(dir, runtime, await program());
	}

	/** A machine with nothing on it, not even the program: `shell` runs what fetches it, and the rest runs what came. */
	static async bare(runtime: Runtime): Promise<Box> {
		const dir = await realpath(await mkdtemp(join(tmpdir(), 'oxidian-box-')));
		await mkdir(join(dir, 'work'));
		return new Box(dir, runtime, join(dir, 'work', PROGRAM_FILE));
	}

	get work(): string {
		return join(this.dir, 'work');
	}
	get state(): string {
		return join(this.dir, 'state');
	}
	/** Where a vault path is on this machine's disk. */
	at(path: string): string {
		return join(this.work, 'vault', ...path.split('/'));
	}

	/** How the program calls itself to someone who started it from outside its folder, as `run` does. */
	get called(): string {
		return `${this.runtime} ${this.script.replaceAll('\\', '/')}`;
	}

	/** Runs lines as someone pastes them into a shell, from a file of its own kind, where the machine's work is done. */
	async paste(shell: 'sh' | 'powershell' | 'pwsh' | 'cmd', lines: string[]): Promise<Ran> {
		const file = join(this.dir, `lines.${{ sh: 'sh', powershell: 'ps1', pwsh: 'ps1', cmd: 'cmd' }[shell]}`);
		await writeFile(file, `${shell === 'cmd' ? '@echo off\r\n' : ''}${lines.join(shell === 'sh' ? '\n' : '\r\n')}\n`);
		const how = { sh: ['sh', file], powershell: ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], pwsh: ['pwsh', '-NoProfile', '-File', file], cmd: ['cmd', '/d', '/c', file] }[shell];
		return this.spawn(how);
	}

	/** Runs the program and waits for it to end. */
	async run(args: string[], options: { env?: Record<string, string>; stdin?: string; cwd?: string; exe?: string } = {}): Promise<Ran> {
		const ran = await this.spawn([options.exe ?? (this.runtime === 'bun' ? process.execPath : 'node'), this.script, ...args], options);
		return { ...ran, json: args.includes('--json') ? parsed(ran.out) : null };
	}

	/** Runs lines of shell as they stand, where an agent would paste them; under Node with its word in place of `bun`. */
	async shell(lines: string, env: Record<string, string> = {}): Promise<Ran> {
		const path = [dirname(process.execPath), process.env.PATH].join(delimiter);
		return this.spawn(['sh', '-ec', this.runtime === 'node' ? lines.replace(/\bbun (?=-e |oxidian\.mjs )/g, 'node ') : lines], { env: { PATH: path, ...env } });
	}

	private async spawn(command: string[], options: { env?: Record<string, string>; stdin?: string; cwd?: string } = {}): Promise<Ran> {
		const env: Record<string, string | undefined> = { ...process.env, XDG_STATE_HOME: this.state, LOCALAPPDATA: this.state, HTTP_PROXY: undefined, http_proxy: undefined, HTTPS_PROXY: undefined, https_proxy: undefined, OXIDIAN_KEY: undefined, ...NO_CHAT, ...options.env };
		const child = Bun.spawn(command, {
			cwd: options.cwd ?? this.work,
			env,
			stdin: options.stdin === undefined ? 'ignore' : new Blob([options.stdin]),
			stdout: 'pipe',
			stderr: 'pipe',
			windowsHide: true
		});
		const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
		return { code, out, err, json: null };
	}

	/** `run` with `--json`, for its answer. */
	async ask(...args: string[]): Promise<Ran> {
		return this.run([...args, '--json']);
	}

	async put(path: string, content: string | Uint8Array): Promise<void> {
		await mkdir(dirname(this.at(path)), { recursive: true });
		await writeFile(this.at(path), content);
	}
	/** A file's text; undefined when it isn't there. */
	text(path: string): Promise<string | undefined> {
		return readFile(this.at(path), 'utf8').catch(() => undefined);
	}
	/** Every file under a folder of this machine, by path from it. (Bun's own `recursive` follows links on some systems.) */
	async files(under: string): Promise<string[]> {
		const out: string[] = [];
		const walk = async (dir: string): Promise<void> => {
			for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
				if (e.isDirectory()) await walk(join(dir, e.name));
				else if (e.isFile()) out.push(relative(under, join(dir, e.name)).split(sep).join('/'));
			}
		};
		await walk(under);
		return out.sort();
	}
	/** The files of the vault on this machine, less the program's own. */
	async vault(): Promise<string[]> {
		return (await this.files(this.at('.'))).filter((p) => !p.startsWith('.oxidian/'));
	}

	/** The process that has the folder open, as it wrote itself down; null when none has. */
	async holder(): Promise<{ pid: number; kind: string } | null> {
		const at = (await this.files(this.state)).find((p) => p.endsWith('/process.json'));
		// (Gone since it was listed: that process has just ended.)
		const text = at && (await readFile(join(this.state, at), 'utf8').catch(() => null));
		return text ? JSON.parse(text) : null;
	}
	/** The background processes of this program that run now, whatever `process.json` says (one box at a time: they share it). */
	async running(): Promise<number[]> {
		const list = process.platform === 'win32' ? ['powershell', '-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'] : ['ps', '-eo', 'pid,args'];
		const text = await new Response(Bun.spawn(list, { stdout: 'pipe', windowsHide: true }).stdout).text();
		const built = dirname(this.script).split(sep).at(-1)!;
		return text.split('\n').filter((line) => line.includes(built) && /oxidian\.mjs"? "?background\b/.test(line)).map((line) => Number.parseInt(line, 10));
	}

	/** Ends that process as a machine that goes away does. */
	async kill(): Promise<void> {
		const holder = await this.holder();
		if (!holder) throw new Error('nothing runs');
		process.kill(holder.pid, 'SIGKILL');
		for (let i = 0; i < 500 && alive(holder.pid); i++) await Bun.sleep(10);
	}

	/** Ends what still runs, and removes everything. */
	async destroy(): Promise<void> {
		const holder = await this.holder().catch(() => null);
		if (holder && alive(holder.pid)) await this.kill();
		// Windows frees a killed process's folders some time later, and stops at the first that is still held.
		for (let tries = 1; ; tries++) {
			try {
				return await rm(this.dir, { recursive: true, force: true });
			} catch (e) {
				if (process.platform !== 'win32' || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
				if (tries === 60) return;
				await Bun.sleep(250);
			}
		}
	}
}

function alive(pid: number): boolean {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}

function parsed(text: string): any {
	try {
		return JSON.parse(text);
	} catch {
		throw new Error(`not JSON: ${text.slice(0, 500)}`);
	}
}

/** The link its person would hand over, to this server or to one that stands in front of it. */
export const linkTo = (world: World, made: MadeAgent, server = world.server.url): string => workspaceLink({ server, vault: world.vault, key: made.key });
export const addressOf = (world: World, server = world.server.url): string => workspaceAddress(server, world.vault);

/** A proxy, as a machine's `HTTP_PROXY` names one: what it was asked for, by `CONNECT` and with a whole address. */
export async function proxy(): Promise<{ url: string; asked: string[]; stop(): Promise<void> }> {
	const asked: string[] = [];
	const open = new Set<Socket>();
	const server = createServer(async (request, response) => {
		asked.push(`${request.method} ${request.url}`);
		const body: Buffer[] = [];
		for await (const piece of request) body.push(piece as Buffer);
		const headers = new Headers(Object.entries(request.headers).filter(([k]) => !/^(host|connection|proxy-|content-length)/.test(k)) as [string, string][]);
		const res = await fetch(request.url!, { method: request.method, headers, body: body.length ? Buffer.concat(body) : undefined });
		response.writeHead(res.status, { 'content-type': res.headers.get('content-type') ?? '' }).end(Buffer.from(await res.arrayBuffer()));
	});
	server.on('connect', (request, near: Socket) => {
		asked.push(`CONNECT ${request.url}`);
		const [host, port] = request.url!.split(':');
		const far = connect(Number(port), host, () => {
			near.write('HTTP/1.1 200 Connection established\r\n\r\n');
			near.pipe(far).pipe(near);
		});
		for (const [one, other] of [[near, far], [far, near]]) {
			open.add(one);
			one.on('error', () => other.destroy());
			one.on('close', () => (open.delete(one), other.destroy()));
		}
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		asked,
		async stop() {
			for (const s of open) s.destroy();
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		}
	};
}

/** The program's own text, for a server to hand out. */
export const programText = async (): Promise<string> => readFile(await program(), 'utf8');

/** A server that passes everything on to `to`, and may look at, hold, answer itself (`ask`) or change what passes. Sockets don't get through it. */
export function inFront(to: string, act: { program?: string; ask?: (path: string, body: string) => Promise<Response | void> | Response | void; answer?: (path: string, text: string) => string } = {}): { url: string; paths: string[]; stop(): Promise<void> } {
	const paths: string[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		idleTimeout: 0,
		async fetch(request) {
			const url = new URL(request.url);
			const path = url.pathname + url.search;
			paths.push(path);
			if (request.headers.get('upgrade')) return new Response('no sockets here', { status: 400 });
			if (act.program !== undefined && path === '/agent/oxidian.mjs') return new Response(act.program);
			const sent = request.method === 'GET' ? undefined : await request.arrayBuffer();
			const own = await act.ask?.(path, new TextDecoder().decode(sent));
			if (own) return own;
			const headers = new Headers(request.headers);
			headers.delete('host');
			// Asked for as it is, so that it can be read here.
			headers.set('accept-encoding', 'identity');
			const res = await fetch(to + path, { method: request.method, headers, body: sent });
			const type = res.headers.get('content-type') ?? '';
			const body = act.answer && type.includes('json') ? act.answer(path, await res.text()) : await res.arrayBuffer();
			const out = new Headers(res.headers);
			out.delete('content-length');
			return new Response(body, { status: res.status, headers: out });
		}
	});
	return { url: `http://127.0.0.1:${server.port}`, paths, stop: () => server.stop(true) };
}
