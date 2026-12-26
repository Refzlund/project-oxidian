/*
	──────────────────────────────
	   Agents, as a client sees them
	──────────────────────────────
	How a machine signs in with a workspace key instead of a device's own (`joinWorkspace`, `workspaceSessions`), and the
	typed calls for workspaces, exact folders, claims and lanes (`AgentApi`), for the plugin and the `oxidian` program
	alike. What each call means is written at its types in `protocol/agents.ts`.
*/
import type {
	Agent,
	AgentChanges,
	AgentChatSaid,
	AgentCreateInput,
	AgentEditRequest,
	AgentLogEntry,
	AgentSelf,
	AgentSelfNow,
	AgentSession,
	AgentTool,
	AgentToolAnswers,
	AgentToolInput,
	AgentUse,
	AgentsAnswer,
	Claim,
	FoldersState,
	Lane,
	LaneDiff,
	LanesAnswer,
	LaneMergeRequest,
	LaneMergeResult,
	LaneOpenRequest,
	LaneTexts,
	WorkspaceKey
} from '@oxidian/protocol';
import { request, vaultUrl, type Api } from './api';
import type { DeviceInfo, Fetch, SessionSource } from './ports';

/** Where a workspace is, and the key that opens it. */
export interface WorkspaceLogin {
	server: string;
	vault: string;
	key: WorkspaceKey;
}

/** What a machine says about itself as it joins. */
export interface Machine {
	/** Its name for people: the host's. */
	name: string;
	/** The program's version. */
	build?: string;
	/** The id an earlier join gave it (`DeviceInfo.deviceId`); absent on a new machine. */
	machine?: string;
	/** The chats at work in its folder now, and whether someone else is who gave no id (`AgentSessionRequest.chats`). */
	chats?: AgentChatSaid[];
	unnamed?: boolean;
	/** It can keep the hidden folders the workspace was given (`AgentSessionRequest.hidden`). */
	hidden?: boolean;
}

/**
 * @description Shows the workspace's key and gets a session: the first time as a new machine, with `machine` as the one
 *   that joined before.
 * @throws SyncError unauthorized (a wrong or replaced key), agent-ended, or not-found (no such vault, or a server
 *   from before agents)
 */
export async function joinWorkspace(fetcher: Fetch, login: WorkspaceLogin, machine: Machine): Promise<{ device: DeviceInfo; session: AgentSession }> {
	const session = await request<AgentSession>(fetcher, vaultUrl(login.server, login.vault, 'agents/session'), {
		method: 'POST',
		body: JSON.stringify({ agentId: login.key.agentId, secret: login.key.secret, ...machine })
	});
	return { device: { server: login.server, vault: login.vault, personId: session.person, deviceId: session.device }, session };
}

/**
 * @description The sign-in an engine of an agent's machine is given in place of a device's keys (`Ports.keys`): each time
 *   its session runs out it shows the workspace key again.
 * @param onSession - told what the workspace is at each sign-in: its folders and expiry may have changed. When the
 *   server had dropped this machine, `session.device` is a new id: the caller stops the engine and starts it on that.
 */
export function workspaceSessions(fetcher: Fetch, login: WorkspaceLogin, machine: Machine, onSession: (session: AgentSession) => void = () => {}): SessionSource {
	return {
		async signIn() {
			const { session } = await joinWorkspace(fetcher, login, machine);
			onSession(session);
			return { token: session.token, expires: session.expires };
		}
	};
}

const post = (body: unknown = {}): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const id = encodeURIComponent;

/** Calls about agents, folders and lanes, on a device's or machine's own `Api`. A server without them: `not-found`. */
export class AgentApi {
	constructor(private readonly api: Api) {}

	// ── A person's workspaces (full devices) ──

	list = () => this.listed().then((r) => r.agents);
	/** `list`, with what this server can do for them. */
	listed = () => this.api.call<AgentsAnswer>('agents');
	/** The only time the key can be read: show it, then forget it. */
	create = (req: AgentCreateInput) => this.api.call<{ agent: Agent; key: string }>('agents', post(req));
	edit = (agentId: string, req: AgentEditRequest) => this.api.call<{ agent: Agent }>(`agents/${id(agentId)}`, post(req)).then((r) => r.agent);
	/** A new key; the old one and every machine joined with it stop at once. */
	newKey = (agentId: string) => this.api.call<{ agent: Agent; key: string }>(`agents/${id(agentId)}/key`, post());
	end = (agentId: string) => this.api.call<{ ok: true }>(`agents/${id(agentId)}/end`, post());
	/**
	 * What it changed, newest first.
	 * @param before - the page before's `next`
	 * @param chat - only what this chat changed or may have (`AgentChat.id`); '' for what nobody can say the chat of
	 */
	changes = (agentId: string, before?: number, chat?: string) => {
		const query = [...(before === undefined ? [] : [`before=${before}`]), ...(chat === undefined ? [] : [`chat=${id(chat)}`])].join('&');
		return this.api.call<AgentChanges>(`agents/${id(agentId)}/changes${query && `?${query}`}`);
	};
	/** The first page of `changes`, and whether files stay out of its folders (`AgentChanges.leftOut`): for when the person opens it. */
	opened = (agentId: string) => this.api.call<AgentChanges>(`agents/${id(agentId)}/changes?opened`);
	/** The chats and machines that use it, for when the person opens its page. A server before 0.5: `not-found`. */
	use = (agentId: string) => this.api.call<AgentUse>(`agents/${id(agentId)}/use`);
	log = (agentId: string) => this.api.call<{ entries: AgentLogEntry[] }>(`agents/${id(agentId)}/log`).then((r) => r.entries);
	/** The person has looked at its changes up to `at`. */
	seen = (agentId: string, at: number) => this.api.call<{ ok: true }>(`agents/${id(agentId)}/seen`, post({ at }));
	/** Lets it delete again for an hour, after the brake. */
	allowDeletes = (agentId: string) => this.api.call<{ ok: true }>(`agents/${id(agentId)}/allow-deletes`, post());

	// ── The workspace itself (an agent's machine) ──

	me = () => this.api.call<AgentSelf>('agents/me');
	/** The same, with whether what it writes now is closed to everybody else. */
	closed = (signal?: AbortSignal) => this.api.call<AgentSelfNow>('agents/me?closed', { signal }).then((self) => self.closedToOthers);
	tool = <T extends AgentTool>(tool: T, args: AgentToolInput<T>) => this.api.call<AgentToolAnswers[T]>(`agent-tools/${tool}`, post(args));

	// ── Folders ──

	folders = () => this.api.call<FoldersState>('folders');
	setExact = (path: string, on: boolean) => this.api.call<{ ok: true }>('folders/exact', post({ path, on }));
	/** @throws SyncError `claimed`, whose `detail` is the `Claim` in the way */
	claim = (folder: string) => this.api.call<{ claim: Claim }>('claims', post({ folder })).then((r) => r.claim);
	releaseClaim = (folder: string) => this.api.call<{ ok: true }>('claims/release', post({ folder }));

	// ── Lanes ──

	lanesAnswer = () => this.api.call<LanesAnswer>('lanes');
	lanes = () => this.lanesAnswer().then((r) => r.lanes);
	openLane = (req: LaneOpenRequest) => this.api.call<{ lane: Lane }>('lanes', post(req)).then((r) => r.lane);
	laneDiff = (laneId: string) => this.api.call<LaneDiff>(`lanes/${id(laneId)}/diff`);
	laneTexts = (laneId: string, path: string) => this.api.call<LaneTexts>(`lanes/${id(laneId)}/file?path=${id(path)}`);
	/** Copies base files into the lane to change them; `remove`: the lane deletes them instead. */
	laneTake = (laneId: string, paths: string[], remove = false) => this.api.call<LaneDiff>(`lanes/${id(laneId)}/take`, post({ paths, remove }));
	laneMerge = (laneId: string, req: LaneMergeRequest = {}) => this.api.call<LaneMergeResult>(`lanes/${id(laneId)}/merge`, post(req));
	/**
	 * @param seen - each file's `version` as shown; a person must send it
	 * @throws SyncError `changed`, whose `detail` is the files that aren't as shown (`LaneFile[]`): nothing was deleted
	 */
	laneDiscard = (laneId: string, seen?: Record<string, string>) => this.api.call<{ ok: true }>(`lanes/${id(laneId)}/discard`, post({ seen }));
}
