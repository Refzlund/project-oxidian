import { CODES_WITH_CURRENT, isErrorCode, SyncError, type AgentTool, type CommitResult, type ErrorCode, type Principal } from '@oxidian/protocol';
import type { BaseToRead } from './files';
import type { VaultCore } from './vault';

/** The vault methods the Worker may call. Anything else is refused, so the RPC surface is this list. */
export const RPC_METHODS = [
	'setup',
	'claim',
	'deviceKey',
	'removal',
	'invite',
	'invitePreview',
	'openInvites',
	'cancelInvite',
	'peekInvite',
	'joinPluginFile',
	'joinFolders',
	'signedIn',
	'setRecovery',
	'recovery',
	'cancelRecovery',
	'notices',
	'seeNotices',
	'requireAdmin',
	'listPeople',
	'setColor',
	'noteHold',
	'setNoteHold',
	'fileBuilds',
	'revokeDevice',
	'removePerson',
	'missing',
	'chunkPresent',
	'canReadChunk',
	'commit',
	'mark',
	'changes',
	'snapshot',
	'file',
	'noteState',
	'noteUpdate',
	'noteLayout',
	'noteRetired',
	'proposeLayout',
	'rules',
	'setRules',
	'release',
	'heldFiles',
	'pathSettings',
	'setPathSetting',
	'sharingTree',
	'noteHeads',
	'noteTexts',
	'subscribe',
	'subscription',
	'unsubscribe',
	'setPushToken',
	'widgetCommand',
	'versions',
	'deletedFiles',
	'noteVersions',
	'noteVersion',
	'restoreNote',
	'usage',
	'findNotes',
	'device',
	'unpair',
	'reportReminders',
	'reminderStatus',
	'setBaseFacts',
	'stepUpKey',
	'setStepUpKey',
	'presyncSnapshot',
	'presyncNoteTexts',
	'presyncCanReadChunk',
	'bundleChunks',
	'presyncBundleChunks',
	// ── Agents (agents.ts, folder-state.ts, lanes.ts, agent-files.ts) ──
	'agentSignIn',
	'agentCreate',
	'agentList',
	'agentEdit',
	'agentRotate',
	'agentEnd',
	'agentChanges',
	'agentLog',
	'agentSeen',
	'agentAllowDeletes',
	'agentSelf',
	'agentRequest',
	'agentTool',
	'folders',
	'setExactFolder',
	'claimFolder',
	'releaseClaim',
	'lanes',
	'laneOpen',
	'laneDiff',
	'laneTexts',
	'laneTake',
	'laneMerge',
	'laneDiscard'
] as const;

export type RpcMethod = (typeof RPC_METHODS)[number];

/** Before sign-in (no principal), and what a widget app's limited key may call. Everything else needs a full device. */
const OPEN = new Set<string>(['setup', 'claim', 'deviceKey', 'removal', 'peekInvite', 'joinPluginFile', 'joinFolders', 'signedIn', 'agentSignIn']);
// Reading through its subscriptions and find-notes (whatever its person may, as on any device), its own device,
// widget commands, its push token and its reminder report, and removing itself. No snapshot, log or socket talk:
// the phone fetches only what its calendar, widgets and chosen notes need.
// Installing a vault from the phone: join links, each behind the phone's step-up key (phone-links.ts), and the
// vault's files read with an unused device code of its person's before that vault's Obsidian joins with it.
const WIDGET = new Set<string>([
	'subscribe',
	'subscription',
	'unsubscribe',
	'setPushToken',
	'widgetCommand',
	'findNotes',
	'device',
	'unpair',
	'reportReminders',
	'invite',
	'invitePreview',
	'stepUpKey',
	'setStepUpKey',
	'presyncSnapshot',
	'presyncNoteTexts',
	'presyncCanReadChunk',
	'presyncBundleChunks'
]);
/**
 * All an agent's machine may call: syncing within its workspace, its own workspace, claims, lanes and the tools. Anything
 * else, a method added later included, is `forbidden` to it, also what a phone's limited key may call.
 * → KEY: before adding one here, check that everything it reads or changes is decided by `sharing.level` or
 *   `mayWritePath` with the CALLER's reader (`Reader.agent`), never by `reader.person` owning a file: an agent reads as
 *   its person, so an owner's check lets it through to everything they have.
 */
export const AGENT_METHODS: ReadonlySet<string> = new Set<RpcMethod>([
	'device',
	'unpair',
	'missing',
	'chunkPresent',
	'canReadChunk',
	'bundleChunks',
	'commit',
	'mark',
	'changes',
	'snapshot',
	'file',
	'noteState',
	'noteUpdate',
	'noteLayout',
	'noteRetired',
	'proposeLayout',
	'noteHeads',
	'noteTexts',
	'findNotes',
	'agentSelf',
	'agentRequest',
	'agentTool',
	'folders',
	'claimFolder',
	'releaseClaim',
	'lanes',
	'laneOpen',
	'laneDiff',
	'laneTexts',
	'laneTake',
	'laneMerge',
	'laneDiscard'
]);
/**
 * What an agent past its requests or writes (`LIMITS.agentRequestsHour`) may still call: what it is told to do then (its
 * workspace), giving a folder back, leaving, and a ticket, whose socket tells it when something changes without a request
 * each time. Nothing that writes each time it is called: `mark` isn't here, and its next one says as much.
 */
const PAST_LIMIT: ReadonlySet<string> = new Set<RpcMethod>(['agentSelf', 'releaseClaim', 'device', 'unpair']);
/** An agent's calls that write: one refused is counted in its workspace's log (`Agents.refused`). */
const AGENT_WRITES: ReadonlySet<string> = new Set<RpcMethod>(['noteUpdate', 'proposeLayout', 'claimFolder', 'laneOpen', 'laneTake', 'laneMerge', 'laneDiscard']);
const WRITING_TOOLS: ReadonlySet<unknown> = new Set<AgentTool>(['write', 'edit', 'move', 'delete']);
/** A refusal because of where something is, not of what state it is in. */
const outOfBounds = (code: ErrorCode): boolean => code === 'forbidden' || code === 'not-found';

/** How many writes of an agent's call were refused for being outside what it may see or change. */
function refusedWrites(method: string, args: unknown[], reply: RpcReply): number {
	if (method === 'commit') return reply.ok ? (reply.value as CommitResult[]).filter((r) => !r.ok && outOfBounds(r.code)).length : 0;
	const writes = AGENT_WRITES.has(method) || (method === 'agentTool' && WRITING_TOOLS.has(args[1]));
	return writes && !reply.ok && outOfBounds(reply.code) ? 1 : 0;
}

/** Whether an agent's change was refused because no more of what it replaces can be kept (note-history.ts). */
function historyFull(method: string, reply: RpcReply): boolean {
	if (!reply.ok) return reply.code === 'history-full';
	return method === 'commit' && (reply.value as CommitResult[]).some((r) => !r.ok && r.code === 'history-full');
}

/**
 * The Worker's own upkeep, called with no principal and never on a device's behalf: storing the facts of bases
 * stored before the server read them (router `answerReadingBases`). Reachable only through the Worker, as every
 * method here is; what a device's request may do is decided by the route that calls them.
 */
const INTERNAL = new Set<string>(['setBaseFacts']);
/** Answers that carry the bases due for reading (`bases`), so the Worker reads them without asking separately. */
const CARRY_BASES = new Set<string>(['subscribe', 'subscription']);
/**
 * `detail`: what a refusal carries besides its code (`CODES_WITH_CURRENT`: the current values, or the claim in the way). `bases`: on a subscription
 * answer, bases whose facts the Worker should read and store (`setBaseFacts`); for the Worker alone, never sent
 * on to a device (it names files the device may not see).
 */
export type RpcReply = { ok: true; value: unknown; bases?: BaseToRead[] } | { ok: false; code: ErrorCode; detail?: unknown };

/** Errors don't keep their class across a Durable Object call, so replies carry the code instead. */
export function callCore(core: VaultCore, method: string, args: unknown[]): RpcReply {
	if (!(RPC_METHODS as readonly string[]).includes(method)) return { ok: false, code: 'bad-request' };
	try {
		const reply = callMethod(core, method, args);
		const p = args[0] as Principal | undefined;
		const refused = refusedWrites(method, args, reply);
		if (refused && core.isAgent(p)) core.agentRefused(p!, refused);
		if (historyFull(method, reply)) core.agentHistoryFull(p!);
		return reply;
	} finally {
		// What the call changed for agents and for subscriptions goes out now, also when it threw after saving something.
		try {
			core.tellRescoped();
			core.deliverSubs();
		} catch (e) {
			// REPORT: a bug; the call's own reply stands, and the next request's tick sends what's still waiting.
			console.error('delivering what a call changed failed', method, e);
		} finally {
			core.agentDone();
		}
	}
}

/** The call itself: who may make it, then what it answers or why not. */
function callMethod(core: VaultCore, method: string, args: unknown[]): RpcReply {
	try {
		core.meter.request();
		core.tick();
		if (!OPEN.has(method) && !INTERNAL.has(method)) {
			const p = args[0] as Principal;
			if (core.isAgent(p)) core.agentCalls(p, AGENT_METHODS.has(method), PAST_LIMIT.has(method));
			else if (!WIDGET.has(method)) core.requireFull(p);
		}
		const vault = (args[0] as Partial<Principal> | undefined)?.vault;
		if (typeof vault === 'string') core.rememberVault(vault);
		const fn = (core as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
		const value = fn.apply(core, args) ?? null;
		// Asked on every answer, free once none are left (the vault stops looking): so an app that only ever asks
		// for changes since still gets bases stored before the server read them.
		const bases = CARRY_BASES.has(method) ? core.basesToRead() : [];
		return bases.length ? { ok: true, value, bases } : { ok: true, value };
	} catch (e) {
		// Only these send their detail on: other details are for the server's own log, never the device.
		if (e instanceof SyncError) return CODES_WITH_CURRENT.has(e.code) ? { ok: false, code: e.code, detail: e.detail } : { ok: false, code: e.code };
		if (e instanceof Error && isErrorCode(e.message)) return { ok: false, code: e.message };
		console.error('vault call failed', method, e);
		return { ok: false, code: 'bad-request' };
	}
}
