import { AgentApi, joinWorkspace, workspaceSessions } from '@oxidian/sync-client';
import { parseWorkspaceKey, type Agent, type AgentFolder, type AgentSession, type WorkspaceKey } from '@oxidian/protocol';
import { online, type JoinOptions, type TestDevice, type World } from './harness';

/** A workspace as its person made it, with the key they'd hand over. */
export interface MadeAgent {
	agent: Agent;
	key: WorkspaceKey;
	/** The key as text, as it goes in a bearer header. */
	bearer: string;
}

/** An agent's machine in a test world: a device whose vault holds only what it asks for. */
export interface AgentDevice extends TestDevice {
	session: AgentSession;
	/** The typed calls, as this machine. */
	calls: AgentApi;
}

/** Makes a workspace as `owner`'s plugin would. */
export async function makeAgent(owner: TestDevice, name: string, folders: AgentFolder[], more: { includePrivate?: boolean; days?: number } = {}): Promise<MadeAgent> {
	const { agent, key } = await new AgentApi(owner.engine.api).create({ name, folders, ...more });
	return { agent, key: parseWorkspaceKey(key)!, bearer: key };
}

/**
 * @description A machine joins a workspace with its key, keeping nothing until it asks (`keep`: what it asks for at once),
 *   and starts syncing.
 */
export async function joinAgent(world: World, made: MadeAgent, keep: string[] = [], options: JoinOptions = {}): Promise<AgentDevice> {
	const login = { server: world.server.url, vault: world.vault, key: made.key };
	const machine = { name: `cloud-${world.devices.length}` };
	const { device, session } = await joinWorkspace(options.fetch ?? fetch, login, machine);
	const sessions = workspaceSessions(options.fetch ?? fetch, login, { ...machine, machine: device.deviceId });
	const folders = [{ path: '', mode: 'skip' as const }, ...keep.map((path) => ({ path, mode: 'keep' as const }))];
	const joined = await world.joined(made.agent.name, device, sessions, { ...options, joinChoices: { folders } });
	await online(joined);
	return Object.assign(joined, { session, calls: new AgentApi(joined.engine.api) });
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
