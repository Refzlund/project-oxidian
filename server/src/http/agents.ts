import {
	AGENT_TOOLS,
	AgentCreateRequest,
	AgentEditRequest,
	AgentSeenRequest,
	AgentSessionRequest,
	ClaimFolderRequest,
	ExactFolderRequest,
	LaneMergeRequest,
	LaneOpenRequest,
	LaneTakeRequest,
	LIMITS,
	parse,
	parseWorkspaceKey,
	randomId,
	utf8,
	VaultPathSchema,
	workspaceKey,
	type Agent,
	type AgentSelf,
	type AgentSession,
	type AgentTool,
	type Parsed,
	type Principal,
	type Schema
} from '@oxidian/protocol';
import { sha256 } from '@oxidian/content';
import type { RpcMethod } from '../core/rpc';
import { runAgentTool } from './agent-tools';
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
 *   key itself (an agent that can only send requests), which signs in as the workspace's one `TOOLS_MACHINE`.
 *   → TODO(owner, tools): remember a key's answer in the Worker's memory for a minute (by the secret's hash), so a
 *     request costs one vault call, not two. A stale one is harmless: the vault asks again who the machine is on every
 *     call, and an ended or replaced workspace's machine is gone (`unauthorized`: sign in once more, then refuse).
 * @returns null when there is no bearer, or it is neither
 * @throws unauthorized or agent-ended, for a workspace key the vault refuses
 */
export async function toolCaller(r: VaultRequest): Promise<Principal | null> {
	const auth = r.request.headers.get('authorization') ?? '';
	if (!auth.startsWith('Bearer ')) return null;
	const key = parseWorkspaceKey(auth.slice(7));
	if (!key) return verifyToken(r.secret, auth.slice(7), 's', r.vaultId);
	const joined = (await r.call('agentSignIn', key.agentId, await hashOf(key.secret), { tools: true, name: TOOLS_MACHINE, country: countryOf(r.request) })) as { person: string; device: string };
	return { vault: r.vaultId, person: joined.person, device: joined.device };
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
			country: countryOf(r.request)
		})) as { person: string; device: string; agent: AgentSelf };
		const who = { vault: r.vaultId, person: joined.person, device: joined.device };
		const session: AgentSession = { token: await issueToken(r.secret, who, 's', LIMITS.sessionMs), expires: Date.now() + LIMITS.sessionMs, ...who, agent: joined.agent };
		return json(session);
	}
	const tool = /^agent-tools\/([a-z]+)$/.exec(r.rest);
	if (tool && r.method === 'POST') {
		if (!Object.hasOwn(AGENT_TOOLS, tool[1])) return fail('not-found');
		const p = await toolCaller(r);
		if (!p) return fail('unauthorized');
		const name = tool[1] as AgentTool;
		return json(await runAgentTool(r, p, name, await r.body(AGENT_TOOLS[name])));
	}
	return null;
}

/** Routes for a signed-in caller, a person's device or an agent's machine (the vault says which may call what). */
export async function agentRoutes(r: VaultRequest, p: Principal): Promise<Response | null> {
	const { method, rest, call } = r;
	const get = method === 'GET';
	const post = method === 'POST';

	// ── The person's workspaces ──
	if (get && rest === 'agents') return json({ agents: await call('agentList', p) });
	if (post && rest === 'agents') {
		const req = await r.body(AgentCreateRequest);
		const secret = randomId(32);
		const agent = (await call('agentCreate', p, req, await hashOf(secret))) as Agent;
		return withKey(agent, secret);
	}
	if (get && rest === 'agents/me') return json(await call('agentSelf', p));
	const one = /^agents\/([A-Za-z0-9_-]{8,32})(?:\/(key|end|changes|log|seen|allow-deletes))?$/.exec(rest);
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
		if (get && what === 'changes') {
			const before = r.url.searchParams.get('before');
			if (before !== null && !/^\d{1,16}$/.test(before)) return fail('bad-request');
			return json(await call('agentChanges', p, id, before === null ? undefined : Number(before)));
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
	if (get && rest === 'lanes') return json({ lanes: await call('lanes', p) });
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
		if (post && what === 'discard') return done(call('laneDiscard', p, id));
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
