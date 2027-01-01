import { AgentApi, joinWorkspace, workspaceSessions } from '@oxidian/sync-client';
import { textOf, Y } from '@oxidian/notes';
import {
	fromBase64,
	parseWorkspaceKey,
	PROTOCOL_VERSION,
	toBase64,
	type Agent,
	type AgentFolder,
	type AgentSession,
	type CommitOp,
	type CommitResult,
	type FileMeta,
	type WorkspaceKey
} from '@oxidian/protocol';
import { online, until, World, type JoinOptions, type TestDevice } from './harness';

/** A workspace as its person made it, with the key they'd hand over. */
export interface MadeAgent {
	agent: Agent;
	key: WorkspaceKey;
	/** The key as text, as it goes in a bearer header. */
	bearer: string;
}

/** An agent's machine in a test world: a device whose vault holds only what it asks for. */
export interface AgentDevice extends TestDevice {
	/** What its machine is called. */
	machine: string;
	session: AgentSession;
	/** The typed calls, as this machine. */
	calls: AgentApi;
}

/** Makes a workspace as `owner`'s plugin would. */
export async function makeAgent(owner: TestDevice, name: string, folders: AgentFolder[], more: { includePrivate?: boolean; days?: number; hidden?: string[]; hiddenExact?: boolean } = {}): Promise<MadeAgent> {
	const { agent, key } = await new AgentApi(owner.engine.api).create({ name, folders, ...more });
	return { agent, key: parseWorkspaceKey(key)!, bearer: key };
}

/**
 * @description A machine joins a workspace with its key, keeping nothing until it asks (`keep`: what it asks for at once),
 *   and starts syncing.
 * @param options - `hidden`: its program can keep the hidden folders the workspace was given, as today's says
 */
export async function joinAgent(world: World, made: MadeAgent, keep: string[] = [], { hidden, ...options }: JoinOptions & { hidden?: boolean } = {}): Promise<AgentDevice> {
	const login = { server: world.server.url, vault: world.vault, key: made.key };
	const machine = { name: `cloud-${world.devices.length}`, hidden };
	const { device, session } = await joinWorkspace(options.fetch ?? fetch, login, machine);
	const sessions = workspaceSessions(options.fetch ?? fetch, login, { ...machine, machine: device.deviceId });
	const folders = [{ path: '', mode: 'skip' as const }, ...keep.map((path) => ({ path, mode: 'keep' as const }))];
	const joined = await world.joined(made.agent.name, device, sessions, { ...options, joinChoices: { folders } });
	await online(joined);
	return Object.assign(joined, { session, machine: machine.name, calls: new AgentApi(joined.engine.api) });
}

/**
 * A server from before it kept from others what an access with Private files makes and said so (`AgentAudience.newWaits`), and before it
 * could be asked about a new file (`files/new`): its machine alone holds back what may be a missing file. Asked for what is below some paths, it
 * answers with everything.
 */
export function olderServer(net: typeof fetch = fetch): typeof fetch {
	return (async (url: string, init?: RequestInit) => {
		if (/\/files\/new$/.test(url)) return Response.json({ error: 'not-found' }, { status: 404 });
		const answer = await net(url.replace(/\/snapshot\?.*/, '/snapshot'), init);
		if (!answer.ok || !/\/(changes\?[^/]*|snapshot(\?.*)?)$/.test(url)) return answer;
		const { newWaits: _, ...said } = (await answer.json()) as { newWaits?: true };
		return Response.json(said);
	}) as typeof fetch;
}

/** Commits as a device or machine, past its engine, which then hears of it from the log as the others do. */
export async function commitAs(world: World, d: TestDevice, ...ops: CommitOp[]): Promise<CommitResult[]> {
	return (await rawAs(world, d, 'POST', 'commit', { ops })).body.results;
}

/** A file as a device sees it, by its path. */
export async function fileAt(d: TestDevice, path: string): Promise<FileMeta> {
	const file = (await d.engine.api.snapshot()).files.find((f) => f.path === path);
	if (!file) throw new Error(`${d.name} sees no ${path}`);
	return file;
}

/** A rename of a file from where a device sees it now, for `commitAs`. (It has read the log to its end, then.) */
export async function renameOp(d: TestDevice, from: string, to: string): Promise<CommitOp> {
	const { fileId, version } = await fileAt(d, from);
	return { op: 'rename', fileId, to, base: version, read: (await d.engine.api.snapshot()).head };
}

/** The update that writes a whole text into an empty note, base64. */
export function noteOf(text: string): string {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	return toBase64(Y.encodeStateAsUpdate(doc));
}

/**
 * Everything the server ever sent one device or machine once it was signed in, HTTP and sockets, as text: what JSON holds in
 * base64 (note updates, whole texts) is there decoded as well, so a search finds a word however it travelled.
 */
export function sentTo(world: World, d: TestDevice): string {
	return world.server
		.sentToDevice(d.info.deviceId)
		.map((bytes) => {
			const text = new TextDecoder().decode(bytes);
			const inside = [...text.matchAll(/"([A-Za-z0-9+/]{8,}={0,2})"/g)].map((m) => new TextDecoder().decode(fromBase64(m[1].slice(0, m[1].length - (m[1].length % 4)))));
			return [text, ...inside].join('\n');
		})
		.join('\n');
}

/** A socket of a device's or machine's own, beside its engine's: what the server says to it, and what it answers. */
export interface TestSocket {
	/** Every JSON message so far. */
	got: { t: string; [key: string]: unknown }[];
	send(message: object | Uint8Array): void;
	/** The messages of one kind, once there are `n` of them. */
	heard(t: string, n?: number): Promise<{ t: string; [key: string]: unknown }[]>;
	close(): void;
}

/** Opens one and says hello. */
export async function socketOf(d: TestDevice): Promise<TestSocket> {
	const ws = new WebSocket(d.engine.api.socketUrl(await d.engine.api.ticket()));
	const got: TestSocket['got'] = [];
	ws.onmessage = (ev) => {
		if (typeof ev.data === 'string') got.push(JSON.parse(ev.data));
	};
	await new Promise((resolve) => (ws.onopen = resolve));
	const socket: TestSocket = {
		got,
		send: (message) => ws.send(message instanceof Uint8Array ? message.slice() : JSON.stringify(message)),
		async heard(t, n = 1) {
			await until(() => got.filter((m) => m.t === t).length >= n, 10_000);
			return got.filter((m) => m.t === t);
		},
		close: () => ws.close()
	};
	socket.send({ t: 'hello', v: PROTOCOL_VERSION });
	await socket.heard('welcome');
	return socket;
}

/** A raw request to the vault, signed in as a device or machine: its status and its JSON (null when it has none). */
export async function rawAs(world: World, d: TestDevice, method: string, rest: string, body?: unknown): Promise<{ status: number; body: any }> {
	const token = await (d.engine.api as unknown as { session(): Promise<string> }).session();
	return raw(world, `Bearer ${token}`, method, rest, body);
}

/** A raw request with any `authorization` header (null: none). */
export async function raw(world: World, authorization: string | null, method: string, rest: string, body?: unknown): Promise<{ status: number; body: any }> {
	const headers: Record<string, string> = {};
	if (authorization !== null) headers.authorization = authorization;
	if (body !== undefined) headers['content-type'] = 'application/json';
	const res = await fetch(`${world.server.url}/api/vaults/${world.vault}/${rest}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
	return { status: res.status, body: await res.json().catch(() => null) };
}
