import {
	AGENT_TOOLS,
	AgentCreateRequest,
	AgentEditRequest,
	AgentSeenRequest,
	AgentSessionRequest,
	CHAT_HEADER,
	chatId,
	chatName,
	ClaimFolderRequest,
	ExactFolderRequest,
	fromBase64,
	LaneDiscardRequest,
	LaneMergeRequest,
	LaneOpenRequest,
	LaneTakeRequest,
	LIMITS,
	parse,
	parseWorkspaceKey,
	randomId,
	toBase64Url,
	utf8,
	VaultPathSchema,
	workspaceKey,
	type Agent,
	type AgentsAnswer,
	type AgentSelf,
	type AgentSession,
	type AgentTool,
	type Parsed,
	type Principal,
	type Schema
} from '@oxidian/protocol';
import { sha256 } from '@oxidian/content';
import type { RequestPrincipal } from '../core/agent-chats';
import type { RpcMethod } from '../core/rpc';
import { agentToolRoute } from './agent-tools';
import { rememberCaller } from './key-cache';
import { fail, json, NO_STORE } from './answer';
import { mcp } from './mcp';
import type { Platform } from './router';
import { issueToken, verifyToken } from './tokens';

/*
	──────────────────────────────
	        Agent routes
	──────────────────────────────
	Everything under `/api/vaults/<vault>/` that agents and their workspaces add (`protocol/agents.ts` says what each one is
	for). The router hands over here twice: before sign-in (a key becoming a session, and MCP, which shows the key with
	every request) and after it. Decisions are the vault's, as in the router: here only the shapes are checked.

	→ KEY: a key's secret is hashed here, in the Worker, and goes no further: not into the vault, a log line or an error.
*/

/** One request to a vault, as the router took it apart. */
export interface VaultRequest {
	request: Request;
	url: URL;
	method: string;
	/** The path after `/api/vaults/<vault>/`. */
	rest: string;
	platform: Platform;
	vaultId: string;
	/** What session tokens are signed with. */
	secret: string;
	/** A vault method (rpc.ts); throws its refusal. */
	call: (name: RpcMethod, ...args: unknown[]) => Promise<unknown>;
	/** The request's JSON body, checked. @throws bad-request */
	body: <S extends Schema>(schema: S) => Promise<Parsed<S>>;
}

/** The name MCP's and the plain tools' own machine row has: one per workspace, however many requests come in. */
export const TOOLS_MACHINE = 'Agent tools';

const hashOf = (secret: string) => sha256(utf8.encode(secret));

/** The two-letter country Cloudflare says a request came from; undefined elsewhere, or when it doesn't know. */
function countryOf(request: Request): string | undefined {
	const country = request.headers.get('cf-ipcountry') ?? '';
	return /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : undefined;
}

/**
 * @description Who a tool request is from: its bearer is a session token (the program, already joined), or the workspace
 *   key itself (an agent that can only send requests), which signs in as the workspace's one `TOOLS_MACHINE`, remembered
 *   for a minute (key-cache.ts). A stale one is harmless: the vault asks again who the machine is on every call, and the
 *   machine is one key's (`Agents.signIn`), gone once that key was replaced or the workspace ended.
 * @returns null when there is no bearer, or it is neither
 * @throws unauthorized or agent-ended, for a workspace key the vault refuses
 */
export async function toolCaller(r: VaultRequest): Promise<Principal | null> {
	const auth = r.request.headers.get('authorization') ?? '';
	if (!auth.startsWith('Bearer ')) return null;
	const key = parseWorkspaceKey(auth.slice(7));
	if (!key) return verifyToken(r.secret, auth.slice(7), 's', r.vaultId);
	const hash = await hashOf(key.secret);
	return rememberCaller(r.vaultId, key.agentId, hash, async () => {
		const joined = (await r.call('agentSignIn', key.agentId, hash, { tools: true, name: TOOLS_MACHINE, country: countryOf(r.request) })) as { person: string; device: string };
		return { vault: r.vaultId, person: joined.person, device: joined.device };
	});
}

/** What an MCP client says of itself with a message: the session id this server gave it, and the name of the program. */
export interface McpClient {
	session?: string | null;
	name?: unknown;
}

/** A session id as `mcpSession` makes them, and what is in it. */
const MCP_SESSION = /^(mcp-[A-Za-z0-9_-]{12})(?:\.([A-Za-z0-9_-]{1,430}))?$/;

/**
 * @description The session id an MCP client is given as it connects (versions with `initialize`), to be sent back with each
 *   message: what tells one chat from another. Nothing is kept here: the name of the program is in the id itself.
 * @param name - what the client calls itself
 */
export function mcpSession(name: unknown): string {
	const shown = typeof name === 'string' ? chatName(name) : null;
	return `mcp-${randomId(9)}${shown ? `.${toBase64Url(utf8.encode(shown))}` : ''}`;
}

/**
 * @description The caller, with the chat this request says it is from: by the header `CHAT_HEADER`, or an MCP client's session,
 *   or, with neither, the name of the client's program. Without any of these it's as its machine says (`Agents.reader`).
 *   → A label and never a right: whoever has the key can say any.
 */
export function withChat(p: Principal, request: Request, client: McpClient = {}): RequestPrincipal {
	const named = chatId(request.headers.get(CHAT_HEADER) ?? '');
	if (named) return { ...p, chat: { id: named, kind: 'chat' } };
	const session = MCP_SESSION.exec(client.session ?? '');
	if (session) return { ...p, chat: { id: session[1], kind: 'connection', ...nameOf(nameIn(session[2])) } };
	const name = typeof client.name === 'string' ? chatName(client.name) : null;
	const slug = name && chatId(name.slice(0, 40));
	return slug ? { ...p, chat: { id: `${p.device}:${slug}`, kind: 'unnamed', ...nameOf(name) } } : p;
}

const nameOf = (name: string | null): { name?: string } => (name === null ? {} : { name });

/** The name in a session id; null when there is none, or it was tampered with. */
function nameIn(encoded: string | undefined): string | null {
	if (!encoded) return null;
	try {
		return chatName(utf8.decode(fromBase64(encoded.replace(/-/g, '+').replace(/_/g, '/'))));
	} catch {
		// RECOVER: not what this server gave out; the chat is then shown without a name.
		return null;
	}
}

/** Routes that come with a key rather than a session. Null: not one of these. */
export async function openAgentRoutes(r: VaultRequest): Promise<Response | null> {
	if (r.rest === 'mcp') return mcp(r);
	if (r.method === 'POST' && r.rest === 'agents/session') {
		const req = await r.body(AgentSessionRequest);
		const joined = (await r.call('agentSignIn', req.agentId, await hashOf(req.secret), {
			machine: req.machine,
			name: req.name,
			build: req.build,
			country: countryOf(r.request),
			chats: req.chats,
			unnamed: req.unnamed,
			hidden: req.hidden
		})) as { person: string; device: string; agent: AgentSelf };
		const who = { vault: r.vaultId, person: joined.person, device: joined.device };
		const session: AgentSession = { token: await issueToken(r.secret, who, 's', LIMITS.sessionMs), expires: Date.now() + LIMITS.sessionMs, ...who, agent: joined.agent };
		return json(session);
	}
	const tool = /^agent-tools\/([a-z]+)$/.exec(r.rest);
	if (tool && r.method === 'POST') return Object.hasOwn(AGENT_TOOLS, tool[1]) ? agentToolRoute(r, tool[1] as AgentTool) : fail('not-found');
	return null;
}

/** Routes for a signed-in caller, a person's device or an agent's machine (the vault says which may call what). */
export async function agentRoutes(r: VaultRequest, p: Principal): Promise<Response | null> {
	const { method, rest, call } = r;
	const get = method === 'GET';
	const post = method === 'POST';

	// ── The person's workspaces ──
	if (get && rest === 'agents') return json({ agents: (await call('agentList', p)) as Agent[], privateToo: true } satisfies AgentsAnswer);
	if (post && rest === 'agents') {
		const req = await r.body(AgentCreateRequest);
		const secret = randomId(32);
		const agent = (await call('agentCreate', p, req, await hashOf(secret))) as Agent;
		return withKey(agent, secret);
	}
	if (get && rest === 'agents/me') return json(await call('agentSelf', p, r.url.searchParams.has('closed')));
	const one = /^agents\/([A-Za-z0-9_-]{8,32})(?:\/(key|end|changes|use|log|seen|allow-deletes))?$/.exec(rest);
	if (one) {
		const [, id, what] = one;
		if (post && !what) return json({ agent: await call('agentEdit', p, id, await r.body(AgentEditRequest)) });
		if (post && what === 'key') {
			const secret = randomId(32);
			return withKey((await call('agentRotate', p, id, await hashOf(secret))) as Agent, secret);
		}
		if (post && what === 'end') return done(call('agentEnd', p, id));
		if (post && what === 'seen') return done(call('agentSeen', p, id, (await r.body(AgentSeenRequest)).at));
		if (post && what === 'allow-deletes') return done(call('agentAllowDeletes', p, id));
		if (get && what === 'log') return json({ entries: await call('agentLog', p, id) });
		if (get && what === 'use') return json(await call('agentUse', p, id));
		if (get && what === 'changes') {
			const before = r.url.searchParams.get('before');
			if (before !== null && !/^\d{1,16}$/.test(before)) return fail('bad-request');
			const chat = r.url.searchParams.get('chat') ?? undefined;
			if (chat && chatId(chat) !== chat) return fail('bad-request');
			return json(await call('agentChanges', p, id, before === null ? undefined : Number(before), r.url.searchParams.has('opened'), chat));
		}
		return fail('bad-request');
	}

	// ── Folders ──
	if (get && rest === 'folders') return json(await call('folders', p));
	if (post && rest === 'folders/exact') {
		const req = await r.body(ExactFolderRequest);
		return done(call('setExactFolder', p, req.path, req.on));
	}
	if (post && rest === 'claims') return json({ claim: await call('claimFolder', p, (await r.body(ClaimFolderRequest)).folder) });
	if (post && rest === 'claims/release') return done(call('releaseClaim', p, (await r.body(ClaimFolderRequest)).folder));

	// ── Lanes ──
	if (get && rest === 'lanes') return json(await call('lanes', p));
	if (post && rest === 'lanes') return json({ lane: await call('laneOpen', p, await r.body(LaneOpenRequest)) });
	const lane = /^lanes\/([A-Za-z0-9_-]{8,32})\/(diff|file|take|merge|discard)$/.exec(rest);
	if (lane) {
		const [, id, what] = lane;
		if (get && what === 'diff') return json(await call('laneDiff', p, id));
		if (get && what === 'file') {
			const path = parse(VaultPathSchema, r.url.searchParams.get('path'));
			return path ? json(await call('laneTexts', p, id, path)) : fail('bad-request');
		}
		if (post && what === 'take') {
			const req = await r.body(LaneTakeRequest);
			return json(await call('laneTake', p, id, req.paths, req.remove));
		}
		if (post && what === 'merge') return json(await call('laneMerge', p, id, await r.body(LaneMergeRequest)));
		if (post && what === 'discard') return done(call('laneDiscard', p, id, await r.body(LaneDiscardRequest)));
		return fail('bad-request');
	}
	return null;
}

/** The one answer that holds a workspace's key: never kept by anything on the way. */
function withKey(agent: Agent, secret: string): Response {
	const answer = json({ agent, key: workspaceKey({ agentId: agent.agentId, secret }) });
	for (const [k, value] of Object.entries(NO_STORE)) answer.headers.set(k, value);
	return answer;
}

async function done(call: Promise<unknown>): Promise<Response> {
	await call;
	return json({ ok: true });
}
