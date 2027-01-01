import {
	randomId,
	utf8,
	ClaimRequest,
	CommitRequest,
	LayoutRequest,
	WidgetRequest,
	AutoUpdateRequest,
	PushTokenRequest,
	SubscribeRequest,
	MarkRequest,
	InviteRequest,
	CancelInviteRequest,
	ColorRequest,
	NoteHoldRequest,
	isBuild,
	INSTALLER_ASSET,
	JOIN_CHOICES_PLUGIN,
	olderVersion,
	outdatedSetup,
	SERVER_REPO,
	SETUP_OLDEST,
	installerFileName,
	joinTarget,
	type JoinFolders,
	type JoinNestedFolders,
	type JoinFilesListing,
	type JoinInfo,
	LIMITS,
	MissingRequest,
	NoteUpdateRequest,
	parse,
	PROTOCOL_VERSION,
	RemovePersonRequest,
	RevokeDeviceRequest,
	SeenRequest,
	RulesRequest,
	FilesAtRequest,
	OthersSeeRequest,
	ClosedRequest,
	NewFileRequest,
	OverRequest,
	ReplacedRequest,
	PathSettingRequest,
	NoteHeadsRequest,
	NoteStatesRequest,
	NoteTextsRequest,
	ReminderStatusRequest,
	SessionRequest,
	ChunkBundleRequest,
	VaultPathSchema,
	StepUpKeyRequest,
	SetupRequest,
	sessionChallenge,
	statusFor,
	CODES_WITH_CURRENT,
	SyncError,
	verifyEd25519,
	type Principal
} from '@oxidian/protocol';
import { contentHash, sha256 } from '@oxidian/content';
import { createFactsReader, isPrivate, nestedTooDeep, storedFacts } from '@oxidian/metadata';
import { classifyPath } from '@oxidian/paths';
import type { ClosedAnswer, CommitOp, NewFileAnswer } from '@oxidian/protocol';
import type { RpcMethod, RpcReply } from '../core/rpc';
import { agentPage, type AgentProgram } from './agent-page';
import { agentRoutes, openAgentRoutes, type VaultRequest } from './agents';
import { fail, json } from './answer';
import { storeChunk } from './store-chunk';
import { bodyBytes, bodyText } from './body';
import { issueToken, verifyToken } from './tokens';
import { stepUpPassed, stepUpPublicKey } from './step-up';
import { bundlePlan, bundleResponse, type BlobBody } from './bundle';
import { setupPage, timingSafeEqual, type ServerSetup } from './claim';
import { SERVER_VERSION } from '../version';
import { attachment, deviceFamily, joinPage, readyVault } from './join';
import { OXIDIAN_CODE_FILES } from '../core/vault';
import { BASE_READ_MAX, baseFactsText, isBasePath, TOO_LARGE } from '../core/base-facts';
import type { BaseToRead, WorkerBaseFacts, WorkerFacts } from '../core/files';

/** Largest JSON body read before anyone signed in, in bytes: a name, a key or a code. */
const STRANGER_BODY_MAX = 64 * 1024;
/**
 * The same from a signed-in caller: a commit whose new note is as large as they come (`LIMITS.noteLiveMax`), every character
 * three bytes, as Base64. More than one vault call takes on Cloudflare, so it refuses nothing that works today.
 */
const BODY_MAX = 4 * LIMITS.noteLiveMax + 1024 * 1024;

export interface VaultStub {
	call(method: RpcMethod, args: unknown[]): Promise<RpcReply>;
}

export interface Blobs {
	put(key: string, bytes: Uint8Array): Promise<void>;
	get(key: string): Promise<ReadableStream<Uint8Array> | Uint8Array | null>;
	/** A chunk's bytes with their stored length, for a chunk bundle to pipe (bundle.ts): R2's body is never read whole. */
	body(key: string): Promise<BlobBody | null>;
}

/** What the router needs from the platform: Cloudflare (Worker + Durable Object + R2) or the local Bun server. */
export interface Platform {
	vault(id: string): VaultStub;
	blobs: Blobs;
	/** The server's own state: its signing secret and the claim code for its first hour. */
	setup: ServerSetup;
	/** A configured signing secret (SESSION_SECRET); without one, the server's own is used. */
	secret?: string;
	/** The deployer's one-time key for setting up a vault. */
	setupKey?: string;
	/** "owner/name" of the GitHub repository this server deploys from, once its update workflow has run. */
	repo?: string;
	/**
	 * Which vaults exist, checked before any unauthenticated request may wake a vault's Durable Object, so
	 * requests for made-up vaults stop in the Worker.
	 */
	vaults: { has(id: string): Promise<boolean>; add(id: string): Promise<void> };
	/** Outside requests (the join page fetching the setup program from GitHub); tests pass a stand-in. */
	fetchOut?: (url: string) => Promise<Response>;
	/** The `oxidian` program this server hands out (agent-page.ts); null when it was built without one. */
	program?(): Promise<AgentProgram | null>;
	/** Hands an authenticated socket request to the vault. */
	upgrade(request: Request, vaultId: string, principal: Principal): Promise<Response> | Response;
}

export { fail };

// Vault ids never start with '_': R2 keys starting with '_' are the server's own.
const ROUTE = /^\/api\/vaults\/([A-Za-z0-9-][A-Za-z0-9_-]{0,63})\/(.+)$/;

/** HTTP: check the input and the caller, then hand over to the vault or R2. Decisions are made in the vault. */
export async function handle(request: Request, platform: Platform): Promise<Response> {
	// Bearer tokens only, never cookies, so a wildcard origin is safe; Obsidian mobile needs CORS.
	if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
	let response: Response;
	try {
		response = await route(request, platform);
	} catch (e) {
		// `changed` carries the values that differ, so the device can show both; `claimed` the claim in the way.
		if (e instanceof SyncError && CODES_WITH_CURRENT.has(e.code)) response = json({ error: e.code, current: e.detail ?? {} }, statusFor(e.code));
		else if (e instanceof SyncError) response = fail(e.code);
		else {
			console.error(e);
			response = fail('bad-request');
		}
	}
	if (!response || response.status === 101) return response;
	for (const [k, v] of Object.entries(CORS)) response.headers.set(k, v);
	return response;
}

const CORS: Record<string, string> = {
	'access-control-allow-origin': '*',
	'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
	'access-control-allow-headers': 'authorization,content-type,x-oxidian-protocol,mcp-protocol-version,mcp-session-id'
};

async function route(request: Request, platform: Platform): Promise<Response> {
	const url = new URL(request.url);
	// `autoUpdate`: read by the scheduled update workflow in the server's repository before it updates.
	if (url.pathname === '/api/health') {
		const repo = platform.repo && /^[\w.-]+\/[\w.-]+$/.test(platform.repo) ? platform.repo : undefined;
		return json({ ok: true, protocol: PROTOCOL_VERSION, version: SERVER_VERSION, autoUpdate: await platform.setup.autoUpdate(), ...(repo ? { repo } : {}) });
	}
	if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/setup')) {
		const state = await platform.setup.pageOpened();
		return new Response(setupPage(url.origin, state, platform.setup.open(state)), {
			headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
		});
	}
	const join = JOIN.exec(url.pathname);
	if (join && request.method === 'GET') return joinRoute(request, platform, join[1], join[2], join[3] ?? '');
	const page = request.method === 'GET' ? await agentPage(request, platform) : null;
	if (page) return page;
	const secret = platform.secret || (await platform.setup.secret());
	const m = ROUTE.exec(url.pathname);
	if (!m) return fail('not-found');
	const [, vaultId, rest] = m;
	const vault = platform.vault(vaultId);
	const client = request.headers.get('x-oxidian-protocol');
	if (client && Number(client) !== PROTOCOL_VERSION) return fail('outdated-client');
	const method = request.method;

	const call = async (name: RpcMethod, ...args: unknown[]) => {
		const reply = await vault.call(name, args);
		if (!reply.ok) throw new SyncError(reply.code, undefined, reply.detail);
		return reply.value;
	};
	// Raised once it's known who is calling.
	let bodyMax = STRANGER_BODY_MAX;
	const body = async <T>(schema: Parameters<typeof parse>[0]): Promise<T> => {
		const text = await bodyText(request, bodyMax);
		if (text === null) throw new SyncError('too-large');
		const value = parse(schema, jsonOf(text));
		if (!value) throw new SyncError('bad-request');
		return value as T;
	};

	// ── Before sign-in ──
	if (method === 'POST' && rest === 'setup') {
		const req = await body<SetupRequest>(SetupRequest);
		const byKey = !!platform.setupKey && !!req.setupKey && timingSafeEqual(req.setupKey, platform.setupKey);
		if (!byKey) {
			// The same device retrying a claim whose answer it never got back.
			const again = await platform.setup.retried(vaultId, req.publicKey);
			if (again) {
				await platform.vaults.add(vaultId);
				return json(again);
			}
			// The code is checked first and only used up once the vault exists, so a failed setup can be retried.
			if (!req.claimCode || !(await platform.setup.check(req.claimCode))) return fail('forbidden');
		}
		const joined = (await call('setup', req.personName, req.deviceName, req.publicKey, vaultId)) as { personId: string; deviceId: string };
		if (!byKey && !(await platform.setup.claim(req.claimCode!, { vault: vaultId, publicKey: req.publicKey, ...joined }))) {
			// Someone else claimed it in the same moment: this vault is never marked, so it can't be reached.
			return fail('forbidden');
		}
		await platform.vaults.add(vaultId);
		return json(joined);
	}
	// Nothing below wakes a vault that was never set up.
	if (!(await platform.vaults.has(vaultId))) return fail('not-found');
	const agents: VaultRequest = { request, url, method, rest, platform, vaultId, secret, call, body };
	const byKey = await openAgentRoutes(agents);
	if (byKey) return byKey;
	if (method === 'POST' && rest === 'claim') {
		const req = await body<ClaimRequest>(ClaimRequest);
		const recoveryHash = await sha256(utf8.encode(req.code));
		return json(await call('claim', req.code, req.personName, req.deviceName, req.publicKey, vaultId, recoveryHash, req.phone === true));
	}
	if (method === 'POST' && rest === 'session') {
		const req = await body<SessionRequest>(SessionRequest);
		if (Math.abs(Date.now() - req.at) > LIMITS.clockSkewMs) return fail('unauthorized');
		const key = (await call('deviceKey', req.deviceId)) as { publicKey: string; personId: string } | null;
		if (!key) {
			// A removed device that still holds its key is told when and by which device (only it can ask).
			const removed = (await call('removal', req.deviceId)) as { publicKey: string; at: number | null; by: string | null; byRecovery: boolean } | null;
			if (removed && (await verifyEd25519(removed.publicKey, sessionChallenge(vaultId, req.deviceId, req.at), req.signature))) {
				return json({ error: 'revoked', removed: { at: removed.at, by: removed.by, byRecovery: removed.byRecovery } }, statusFor('revoked'));
			}
			return fail('unauthorized');
		}
		const ok = await verifyEd25519(key.publicKey, sessionChallenge(vaultId, req.deviceId, req.at), req.signature);
		if (!ok) return fail('unauthorized');
		await call('signedIn', req.deviceId, req.build ?? null);
		const who = { vault: vaultId, person: key.personId, device: req.deviceId };
		return json({ token: await issueToken(secret, who, 's', LIMITS.sessionMs), expires: Date.now() + LIMITS.sessionMs, ...who });
	}
	if (method === 'GET' && rest === 'socket') {
		const who = await verifyToken(secret, url.searchParams.get('ticket') ?? '', 't', vaultId);
		if (!who) return fail('unauthorized');
		if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return fail('bad-request');
		return platform.upgrade(request, vaultId, who);
	}

	// ── Signed in ── (the vault checks again that the device wasn't removed)
	const auth = request.headers.get('authorization') ?? '';
	const p = auth.startsWith('Bearer ') ? await verifyToken(secret, auth.slice(7), 's', vaultId) : null;
	if (!p) return fail('unauthorized');
	bodyMax = BODY_MAX;

	const forAgents = await agentRoutes(agents, p);
	if (forAgents) return forAgents;
	if (method === 'POST' && rest === 'ticket') {
		// Any device that is still paired, a phone's widget key included: its socket only listens (VaultCore.fullConns).
		await call('device', p);
		return json({ ticket: await issueToken(secret, p, 't', LIMITS.ticketMs) });
	}
	if (method === 'POST' && rest === 'invites') {
		const req = await body<InviteRequest>(InviteRequest);
		// A phone's invite needs its step-up (step-up.ts): its signature is checked here against the phone's registered
		// key, and the vault is given its `at` once it passed (the vault takes each `at` once, newer than the last).
		// Without one, `false`, which the vault takes from a full device and refuses from a phone.
		const passed = !!req.stepUp && (await stepUpPassed((await call('stepUpKey', p)) as string | null, vaultId, p.device, req.kind, req.stepUp, Date.now()));
		const stepUp = passed ? req.stepUp!.at : false;
		// `req.folders`, from Obsidian before 0.1.36, is ignored from a full device: a phone's key reads what its person
		// may. Passed on all the same, so a Durable Object from before then, still answering mid-deploy, gets the folders
		// it needs; from a phone, the vault checks them against its own.
		return json({ code: await call('invite', p, req.kind, req.admin, req.folders, req.personId, req.vaultName, stepUp) });
	}
	if (method === 'GET' && rest === 'invites') return json({ invites: await call('openInvites', p) });
	if (method === 'POST' && rest === 'invites/cancel') {
		const req = await body<{ code: string }>(CancelInviteRequest);
		await call('cancelInvite', p, req.code);
		return json({ ok: true });
	}
	// A person's recovery link: the code goes back to the device once; the vault keeps only its hash.
	if (method === 'POST' && rest === 'recovery') {
		const code = randomId(24);
		const made = (await call('setRecovery', p, await sha256(utf8.encode(code)))) as { created: number };
		return json({ code, ...made });
	}
	if (method === 'GET' && rest === 'recovery') return json(await call('recovery', p));
	if (method === 'GET' && rest === 'notices') return json({ notices: await call('notices', p) });
	if (method === 'GET' && rest === 'usage') return json({ hours: await call('usage', p, Number(url.searchParams.get('hours') ?? 48)) });
	if (method === 'POST' && rest === 'notices/seen') {
		const req = await body<{ id: number }>(SeenRequest);
		await call('seeNotices', p, req.id);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'recovery/cancel') {
		await call('cancelRecovery', p);
		return json({ ok: true });
	}
	if (method === 'GET' && rest === 'people') return json(await call('listPeople', p));
	if (method === 'GET' && rest === 'people/note-hold') return json({ ms: await call('noteHold', p) });
	if (method === 'POST' && rest === 'people/note-hold') {
		const req = await body<{ ms: number }>(NoteHoldRequest);
		await call('setNoteHold', p, req.ms);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'people/color') {
		const req = await body<{ color: string }>(ColorRequest);
		await call('setColor', p, req.color);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'people/remove') {
		const req = await body<{ personId: string }>(RemovePersonRequest);
		await call('removePerson', p, req.personId);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'devices/revoke') {
		const req = await body<{ deviceId: string }>(RevokeDeviceRequest);
		await call('revokeDevice', p, req.deviceId);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'chunks/missing') {
		const req = await body<MissingRequest>(MissingRequest);
		return json({ missing: await call('missing', p, req.hashes) });
	}
	const chunk = /^chunks\/([0-9a-f]{64})$/.exec(rest);
	if (chunk && method === 'PUT') return putChunk(request, platform, vaultId, chunk[1], p, call);
	if (chunk && method === 'GET') {
		if (!(await call('canReadChunk', p, chunk[1]))) return fail('not-found');
		const data = await platform.blobs.get(`${vaultId}/${chunk[1]}`);
		if (!data) return fail('not-found');
		return new Response(data as BodyInit, { headers: { 'content-type': 'application/octet-stream' } });
	}
	if (method === 'POST' && rest === 'commit') {
		const req = await body<CommitRequest>(CommitRequest);
		for (const op of req.ops) if (op.op === 'put' && (await contentHash(op.chunks)) !== op.hash) return fail('bad-hash');
		// The vault first says which of the chunks to be read the caller lacks, and refuses who may not ask at all: how long
		// reading takes says nothing of what is stored here to a person or an agent who can't read it, or to a key that was just ended.
		const reads = req.ops.flatMap((op) => (op.op === 'put' && (isBasePath(op.path) || isNotePath(op.path)) ? op.chunks.map((c) => c.hash) : []));
		const lacks = new Set(reads.length ? ((await call('missing', p, reads)) as string[]) : []);
		const facts = await Promise.all(req.ops.map((op) => wholeFileFacts(platform, vaultId, op, lacks)));
		return json({ results: await call('commit', p, req.ops, facts, req.marker ?? null, req.markAfter === true, true, req.run ?? null) });
	}
	if (method === 'GET' && rest === 'changes') {
		const since = Number(url.searchParams.get('since') ?? 0);
		if (!Number.isInteger(since) || since < 0) return fail('bad-request');
		const most = url.searchParams.get('most');
		if (most !== null && !/^[1-9]\d{0,5}$/.test(most)) return fail('bad-request');
		// (Asked for the log's end by a machine that has nothing of it: `LogPage.end`.)
		const atEnd = since === 0 && url.searchParams.get('end') === '1';
		return json(await call('changes', p, since, most === null ? undefined : Number(most), atEnd));
	}
	if (method === 'GET' && rest === 'snapshot') {
		// (Of some paths only, as many as are named: `snapshot?below=Site&below=Notes/Plan.md`. An empty one is the whole vault.)
		const below = url.searchParams.getAll('below');
		if (below.length > LIMITS.belowMost || below.some((path) => path !== '' && parse(VaultPathSchema, path) === null)) return fail('bad-request');
		return json(await call('snapshot', p, ...(below.length ? [below] : [])));
	}
	if (method === 'GET' && rest === 'invites/preview') return json(await call('invitePreview', p));
	if (method === 'GET' && rest === 'held') return json({ files: await call('heldFiles', p), folders: await call('markedFolders', p), unread: await call('unreadNotes', p), left: await call('leftOthers', p) });
	if (method === 'GET' && rest === 'sharing') return json(await call('sharingTree', p));
	if (method === 'POST' && rest === 'notes/heads') {
		const req = await body<{ ids: string[] }>(NoteHeadsRequest);
		return json({ heads: await call('noteHeads', p, req.ids) });
	}
	if (method === 'POST' && rest === 'files/at') {
		const req = await body<FilesAtRequest>(FilesAtRequest);
		return json(await call('filesAt', p, req.paths));
	}
	if (method === 'POST' && rest === 'files/others') {
		const req = await body<OthersSeeRequest>(OthersSeeRequest);
		return json(await call('othersSee', p, req.files, req.folders, !!req.agents));
	}
	if (method === 'POST' && rest === 'files/over') return json(await call('over', p, await body<OverRequest>(OverRequest)));
	if (method === 'POST' && rest === 'files/replaced') {
		await call('replaced', p, (await body<ReplacedRequest>(ReplacedRequest)).files);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'files/closed') return json({ closed: (await call('closedOf', p, (await body<ClosedRequest>(ClosedRequest)).fileIds)) as string[], takesBack: true, copies: true } satisfies ClosedAnswer);
	if (method === 'POST' && rest === 'files/new') {
		const req = await body<NewFileRequest>(NewFileRequest);
		return json({ shows: (await call('newFile', p, req.path, req.files)) as string[] } satisfies NewFileAnswer);
	}
	// The setup program's note download before Obsidian opens: whole texts as UTF-8 bytes (0.1.33+).
	if (method === 'POST' && rest === 'notes/texts') {
		const req = await body<NoteTextsRequest>(NoteTextsRequest);
		return json(await call('noteTexts', p, req.ids));
	}
	// Many notes at once for a device that has none of them: their layouts and whole Yjs states.
	if (method === 'POST' && rest === 'notes/states') {
		const req = await body<NoteStatesRequest>(NoteStatesRequest);
		return json(await call('noteStates', p, req.ids, req.most));
	}
	if (method === 'GET' && rest === 'sharing/settings') return json({ settings: await call('pathSettings', p) });
	if (method === 'GET' && rest === 'sharing/look-back') return json({ folders: await call('lookBack', p) });
	if (method === 'POST' && rest === 'sharing/settings') {
		const req = await body<PathSettingRequest>(PathSettingRequest);
		await call('setPathSetting', p, req.kind, req.target, req.level);
		return json({ ok: true });
	}
	const noteVersions = /^notes\/([A-Za-z0-9_-]{1,64})\/versions(?:\/(\d{1,9})(\/restore)?)?$/.exec(rest);
	if (noteVersions) {
		const [, id, n, restore] = noteVersions;
		if (method === 'GET' && !n) return json(await call('noteVersions', p, id));
		if (method === 'GET' && n && !restore) return json(await call('noteVersion', p, id, Number(n)));
		if (method === 'POST' && n && restore) return json(await call('restoreNote', p, id, Number(n)));
		return fail('bad-request');
	}
	const versions = /^files\/([A-Za-z0-9_-]{1,64})\/versions$/.exec(rest);
	if (versions && method === 'GET') return json(await call('versions', p, versions[1]));
	// `min`: the oldest Oxidian build asked about; `companion` (optional): the oldest companion app build, to count phones too.
	const builds = /^files\/([A-Za-z0-9_-]{1,64})\/builds$/.exec(rest);
	if (builds && method === 'GET') {
		const min = url.searchParams.get('min') ?? '';
		const companion = url.searchParams.get('companion') ?? undefined;
		if (!isBuild(min) || (companion !== undefined && !isBuild(companion))) return fail('bad-request');
		return json(await call('fileBuilds', p, builds[1], min, companion));
	}
	if (method === 'GET' && rest === 'deleted') return json({ files: await call('deletedFiles', p) });
	if (method === 'POST' && rest === 'widget') {
		const req = await body<{ cmd: unknown }>(WidgetRequest);
		return json(await call('widgetCommand', p, req.cmd));
	}
	// The whole server's setting, so an admin of any of its vaults may change it.
	if (method === 'POST' && rest === 'server/auto-update') {
		const req = await body<{ on: boolean }>(AutoUpdateRequest);
		await call('requireAdmin', p);
		await platform.setup.setAutoUpdate(req.on);
		return json({ ok: true, autoUpdate: req.on });
	}
	if (method === 'POST' && rest === 'subscriptions') {
		const req = await body<{ sub: { id: string } }>(SubscribeRequest);
		return json(await answerReadingBases(platform, vaultId, vault, 'subscribe', [p, req.sub], [p, req.sub.id, '', undefined]));
	}
	const sub = /^subscriptions\/([A-Za-z0-9_-]{1,64})$/.exec(rest);
	if (sub && method === 'GET') {
		// `since`: the version the app has; only what changed since comes back, when the server can tell.
		const since = url.searchParams.get('since');
		const sinceVersion = since !== null && /^\d{1,12}$/.test(since) ? Number(since) : undefined;
		const cursor = url.searchParams.get('cursor') ?? '';
		const args = [p, sub[1], cursor, sinceVersion];
		// A later page reads none: reading changes the answer, which would void its cursor.
		return json(await answerReadingBases(platform, vaultId, vault, 'subscription', args, cursor ? null : args));
	}
	if (sub && method === 'DELETE') {
		await call('unsubscribe', p, sub[1]);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'push-token') {
		const req = await body<{ token: string | null }>(PushTokenRequest);
		await call('setPushToken', p, req.token);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'mark') {
		const req = await body<{ n: number; run?: string; caughtUp?: boolean }>(MarkRequest);
		await call('mark', p, req.n, req.run, req.caughtUp);
		return json({ ok: true });
	}
	if (method === 'GET' && rest === 'rules') return json({ rules: await call('rules', p) });
	// ── The companion app ──
	if (method === 'GET' && rest === 'notes/find') {
		const q = url.searchParams.get('q') ?? '';
		const after = url.searchParams.get('after') ?? undefined;
		const kinds = url.searchParams.get('kinds')?.split(',');
		const id = url.searchParams.get('id') ?? undefined;
		// A `next` holds one path in lower case and a file id (paths stay well under this).
		if (q.length > 200 || (after !== undefined && after.length > 4096) || (id !== undefined && id.length > 64)) return fail('bad-request');
		return json(await call('findNotes', p, q, { after, kinds, id }));
	}
	// Obsidian before 0.1.36 still shows per-phone folder ticks that call this. Folders no longer limit a phone (it
	// sees what its person may), so a tick is answered as done and changes nothing, rather than shown as an error.
	// `[]`, as `GET device` answers a widget key: no folder limit.
	if (method === 'POST' && rest === 'devices/folders') {
		await call('device', p);
		return json({ folders: [] });
	}
	if (method === 'GET' && rest === 'device') return json(await call('device', p));
	if (method === 'POST' && rest === 'device/unpair') {
		await call('unpair', p);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'reminder-status') {
		const req = await body<{ on: boolean; plannedUntil: number | null; ruleViews?: { base: string; view: string }[]; fetchedAgo?: number | null }>(ReminderStatusRequest);
		await call('reportReminders', p, req.on, req.plannedUntil, req.ruleViews, req.fetchedAgo);
		return json({ ok: true });
	}
	if (method === 'GET' && rest === 'reminder-status') return json(await call('reminderStatus', p));
	// ── Installing a vault from the phone ──
	// The phone's step-up key, once (step-up.ts); the same key again is answered as done.
	if (method === 'POST' && rest === 'device/step-up-key') {
		const req = await body<StepUpKeyRequest>(StepUpKeyRequest);
		const publicKey = await stepUpPublicKey(req.publicKey);
		if (!publicKey) return fail('bad-request');
		await call('setStepUpKey', p, publicKey);
		return json({ ok: true });
	}
	// Many chunks in one answer (bundle.ts), for a full device: what `GET chunks/<hash>` reads one at a time.
	if (method === 'POST' && rest === 'chunks/bundle') {
		const req = await body<ChunkBundleRequest>(ChunkBundleRequest);
		return chunkBundle(platform, vaultId, req.hashes, (await call('bundleChunks', p, req.hashes)) as (number | null)[]);
	}
	// What the ordinary snapshot, note texts and chunk routes answer, for a phone holding an unused device code of its
	// own person's: it downloads the vault the code is for before that vault's Obsidian joins (phone-links.ts).
	const presync = /^presync\/([A-Za-z0-9_-]{1,64})\/(snapshot|notes\/texts|chunks\/bundle|chunks\/([0-9a-f]{64}))$/.exec(rest);
	if (presync) {
		const [, code, what, hash] = presync;
		if (method === 'GET' && what === 'snapshot') return json(await call('presyncSnapshot', p, code));
		if (method === 'POST' && what === 'chunks/bundle') {
			const req = await body<ChunkBundleRequest>(ChunkBundleRequest);
			return chunkBundle(platform, vaultId, req.hashes, (await call('presyncBundleChunks', p, code, req.hashes)) as (number | null)[]);
		}
		if (method === 'POST' && what === 'notes/texts') {
			const req = await body<NoteTextsRequest>(NoteTextsRequest);
			return json(await call('presyncNoteTexts', p, code, req.ids));
		}
		if (method === 'GET' && hash) {
			if (!(await call('presyncCanReadChunk', p, code, hash))) return fail('not-found');
			const data = await platform.blobs.get(`${vaultId}/${hash}`);
			if (!data) return fail('not-found');
			return new Response(data as BodyInit, { headers: { 'content-type': 'application/octet-stream' } });
		}
		return fail('bad-request');
	}
	if (method === 'POST' && rest === 'rules') {
		const req = await body<{ rules: unknown[] }>(RulesRequest);
		await call('setRules', p, req.rules);
		return json({ ok: true });
	}
	const release = /^files\/([A-Za-z0-9_-]+)\/release$/.exec(rest);
	if (release && method === 'POST') {
		await call('release', p, release[1]);
		return json({ ok: true });
	}
	const file = /^files\/([A-Za-z0-9_-]+)$/.exec(rest);
	if (file && method === 'GET') return json(await call('file', p, file[1]));
	const layout = /^notes\/([A-Za-z0-9_-]+)\/layout$/.exec(rest);
	if (layout && method === 'GET') return json(await call('noteLayout', p, layout[1]));
	if (layout && method === 'POST') {
		const req = await body<{ base: number; replace: string[]; svs: string[]; segments: string[] }>(LayoutRequest);
		return json(await call('proposeLayout', p, layout[1], req.base, req.replace, req.svs, req.segments));
	}
	const retired = /^notes\/([A-Za-z0-9_-]+(?:~\d{1,9})?)\/retired$/.exec(rest);
	if (retired && method === 'GET') return json(await call('noteRetired', p, retired[1], url.searchParams.get('sv') ?? ''));
	const note = /^notes\/([A-Za-z0-9_-]+(?:~\d{1,9})?)$/.exec(rest);
	if (note && method === 'GET') return json(await call('noteState', p, note[1], url.searchParams.get('sv') ?? ''));
	if (note && method === 'POST') {
		const req = await body<{ update: string }>(NoteUpdateRequest);
		await call('noteUpdate', p, note[1], req.update);
		return json({ ok: true });
	}
	return fail('not-found');
}

/**
 * @description A chunk bundle's answer (bundle.ts): what the vault offered, cut to `LIMITS.chunkBundleBytes`, piped
 *   from the store.
 * @param sizes - the vault's answer for the request's hashes (`bundleChunks` / `presyncBundleChunks`)
 */
function chunkBundle(platform: Platform, vaultId: string, hashes: string[], sizes: (number | null)[]): Response {
	const plan = bundlePlan(sizes, LIMITS.chunkBundleBytes);
	return bundleResponse((hash) => platform.blobs.body(`${vaultId}/${hash}`), hashes, plan);
}

/** A text as JSON; null when it isn't, or goes deeper than anything Oxidian sends (refused before anything is done with it). */
function jsonOf(text: string): unknown {
	if (nestedTooDeep(text)) return null;
	try {
		return JSON.parse(text);
	} catch {
		// RECOVER: `null` fits no request's shape, so it's answered `bad-request`.
		return null;
	}
}

/** Chunks pass through the Worker, which checks the hash before the vault records the chunk. */
async function putChunk(
	request: Request,
	platform: Platform,
	vaultId: string,
	hash: string,
	p: Principal,
	call: (name: RpcMethod, ...args: unknown[]) => Promise<unknown>
): Promise<Response> {
	const bytes = await bodyBytes(request, LIMITS.chunkMax);
	if (!bytes) return fail('too-large');
	if ((await sha256(bytes)) !== hash) return fail('bad-hash');
	await storeChunk(platform, vaultId, call, p, { hash, bytes });
	return json({ ok: true });
}


/** Facts of a file some of whose content isn't there to be read. */
const MISSING = JSON.stringify({ error: 'missing' });

/** Whether the Worker reads a file kept whole as a note. */
const isNotePath = (path: string): boolean => classifyPath(path, { configDir: '.obsidian' }) === 'note';

/**
 * A note too large for live editing is uploaded as a whole file. The Worker reads its facts from R2 itself, one
 * chunk at a time, so access never depends on what the device claims. Unreadable: private (failing closed).
 * A base (`*.base`) is read too, for subscriptions only (base-facts.ts).
 * @param lacks - chunks the caller lacks: a file with one of them isn't read, as the vault refuses it (`missing-chunks`)
 */
async function wholeFileFacts(platform: Platform, vaultId: string, op: CommitOp, lacks: ReadonlySet<string>): Promise<WorkerFacts | WorkerBaseFacts | null> {
	if (op.op !== 'put') return null;
	const absent = op.chunks.some((c) => lacks.has(c.hash));
	if (isBasePath(op.path)) return { base: absent ? MISSING : await storedBaseText(platform, vaultId, op.size, op.chunks) };
	if (!isNotePath(op.path)) return null;
	if (absent) return { private: true, facts: MISSING };
	const reader = createFactsReader(op.path);
	const decoder = new TextDecoder();
	for (const chunk of op.chunks) {
		const data = await platform.blobs.get(`${vaultId}/${chunk.hash}`);
		if (!data) return { private: true, facts: MISSING };
		if (data instanceof Uint8Array) reader.push(decoder.decode(data, { stream: true }));
		else for await (const piece of data as unknown as AsyncIterable<Uint8Array>) reader.push(decoder.decode(piece, { stream: true }));
	}
	reader.push(decoder.decode());
	const { facts } = reader.end(true);
	return { private: facts.ok ? isPrivate(facts.value.properties) : true, facts: JSON.stringify(storedFacts(facts)) };
}

/**
 * A base's facts as `files.base_facts` stores them (base-facts.ts), read from its chunks in R2: `{"error": …}` when
 * it's over BASE_READ_MAX (never read), a chunk is missing, or it isn't a YAML mapping.
 */
async function storedBaseText(platform: Platform, vaultId: string, size: number, chunks: { hash: string; size: number }[]): Promise<string> {
	if (size > BASE_READ_MAX) return TOO_LARGE;
	const bytes = await readChunks(platform, vaultId, chunks);
	if (!bytes) return MISSING;
	return baseFactsText(new TextDecoder().decode(bytes));
}

/**
 * @description A subscription's answer (`subscribe`, or `subscription` for one already registered), first reading
 *   the bases the vault says are due: stored before the server read bases, or changed by an older server after a
 *   rollback. The vault names them on the answer itself (rpc.ts `callCore`, at most BASES_PER_READ), and once
 *   none are left it stops looking, so an answer then costs nothing more. Reading tells the subscriptions holding
 *   those bases, so the answer asked for again carries them, a changes-since answer included; a vault with more
 *   bases than one batch gets the rest over the next answers.
 *   → GOTCHA: a subscription made over a socket (`subscribe` message) goes straight to the vault and reads none;
 *     its bases' facts reach it as changes once any answer over HTTP has read them, as the companion app's do.
 * @param again - the `subscription` call that answers after reading; null to read nothing (a later page)
 */
async function answerReadingBases(
	platform: Platform,
	vaultId: string,
	vault: VaultStub,
	method: 'subscribe' | 'subscription',
	args: unknown[],
	again: unknown[] | null
): Promise<unknown> {
	const first = await vault.call(method, args);
	if (!first.ok) throw new SyncError(first.code, undefined, first.detail);
	if (!first.bases?.length || !again) return first.value;
	const read = await Promise.all(first.bases.map((b) => readBase(platform, vaultId, b)));
	const stored = await vault.call('setBaseFacts', [read]);
	if (!stored.ok) {
		// REPORT: the answer stands as it was (its bases without views, as before bases were read); the vault
		// stored nothing, so the next answer offers the same bases again.
		console.error(`[oxidian-server] storing the facts of stored bases in vault ${vaultId} failed: ${stored.code}`);
		return first.value;
	}
	const answer = await vault.call('subscription', again);
	if (!answer.ok) throw new SyncError(answer.code, undefined, answer.detail);
	return answer.value;
}

/** One due base read from R2; facts null when storage failed for it, so the vault moves on to the others. */
async function readBase(platform: Platform, vaultId: string, base: BaseToRead): Promise<{ fileId: string; hash: string; facts: string | null }> {
	try {
		return { fileId: base.fileId, hash: base.hash, facts: await storedBaseText(platform, vaultId, base.size, base.chunks) };
	} catch (e) {
		// REPORT: storage failed for this base; the vault leaves it out until it restarts, and reads the rest.
		console.error(`[oxidian-server] reading base ${base.fileId} of vault ${vaultId} failed`, e);
		return { fileId: base.fileId, hash: base.hash, facts: null };
	}
}

// ── Join page ── (see join.ts; nothing here uses a code up)

const JOIN = /^\/join\/([A-Za-z0-9-][A-Za-z0-9_-]{0,63})\/([A-Za-z0-9_-]{8,64})(?:\/(vault\.zip|setup\.exe|info|folders))?\/?$/;

const noStore = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...noStore } });

/**
 * @description Serves a join link: the page, its JSON (`info`, for the companion app; `folders`, for the setup
 *   program's "what this device keeps" step, every depth with `?nested=1`), the ready vault, or the Windows setup
 *   program. Every answer for an unusable code is the page saying the link no longer works (the JSON ones: 409
 *   `invite-used`, and 500 where the vault couldn't look it up).
 * @param what - '' for the page, 'info', 'folders', 'vault.zip' or 'setup.exe'
 */
async function joinRoute(request: Request, platform: Platform, vaultId: string, code: string, what: string): Promise<Response> {
	const origin = new URL(request.url).origin;
	const target = joinTarget(origin, vaultId, code);
	// A made-up vault never wakes a Durable Object: it reads as an unusable code.
	const known = target && (await platform.vaults.has(vaultId));
	const vault = known ? platform.vault(vaultId) : null;
	const ask = async <T>(name: RpcMethod, ...args: unknown[]): Promise<T | null> => {
		const reply = await vault!.call(name, args);
		return reply.ok ? (reply.value as T) : null;
	};
	const peeked = vault ? await vault.call('peekInvite', [code]) : null;
	// → KEY: 409 says for sure that the code can't be used: at that word the person is told to get a new link. A vault that couldn't look it up says that.
	if (peeked && !peeked.ok && (what === 'info' || what === 'folders')) return fail('server-error');
	const info = peeked?.ok ? (peeked.value as JoinInfo | null) : null;
	if (what === 'info') return info ? json({ ...info, setupOldest: SETUP_OLDEST } satisfies JoinInfo) : fail('invite-used');
	if (what === 'folders') {
		if (!info) return fail('invite-used');
		// The choices are applied by the vault's own copy of Oxidian (the ready vault ships it): offered only when it
		// takes them, so an older copy never quietly downloads a folder the person left out.
		const version = await vaultPluginVersion(platform, vaultId, code, ask);
		if (!version || olderVersion(version, JOIN_CHOICES_PLUGIN)) return fail('plugin-too-old');
		// Opt-in: setup programs already out read each entry's `name` as a top-level folder, so the tree would show
		// them `Notes/Deep` as a top-level `Deep`.
		const params = new URL(request.url).searchParams;
		const nested = params.get('nested') === '1';
		// Opt-in too (`JoinFilesListing`): only a setup program that offers a mode per file asks for the files, and one
		// that asks but closes while it shows them (`SETUP_OLDEST`) gets the folders only.
		const withFiles = params.get('files') === '1' && !outdatedSetup(request.headers.get('user-agent'));
		const reply = await vault!.call('joinFolders', [code, nested, withFiles]);
		if (!reply.ok) return fail(reply.code === 'forbidden' ? 'forbidden' : 'server-error');
		const folders = reply.value as ((JoinFolders | JoinNestedFolders) & JoinFilesListing) | null;
		if (!folders) return fail('invite-used');
		// Folder names are the vault's: never kept by a cache between the setup program and the server.
		const answer = json(folders);
		for (const [k, v] of Object.entries(noStore)) answer.headers.set(k, v);
		return answer;
	}
	const family = deviceFamily(request.headers.get('user-agent') ?? '');
	if (!target || !info) return html(joinPage({ server: origin, vault: vaultId, code }, null, family, { vault: false }), 404);

	// The page only asks whether the vault has Oxidian's code (link previews open it too); the zip reads it.
	const files: Record<string, Uint8Array> = {};
	let hasVault = what === 'setup.exe';
	if (what === '') hasVault = !!(await ask('joinPluginFile', code, 'main.js'));
	if (what === 'vault.zip') {
		for (const name of OXIDIAN_CODE_FILES) {
			const file = await ask<{ chunks: { hash: string; size: number }[] }>('joinPluginFile', code, name);
			const bytes = file && (await readChunks(platform, vaultId, file.chunks));
			if (bytes) files[name] = bytes;
		}
		hasVault = !!files['main.js'];
	}
	if (what === '' || !hasVault) return html(joinPage(target, info, family, { vault: hasVault }), hasVault ? 200 : 404);

	if (what === 'vault.zip') {
		if (!files['manifest.json']) return html(joinPage(target, info, family, { vault: false }), 404);
		const ready = readyVault(target, info, files);
		return new Response(ready.bytes as BodyInit, {
			headers: { 'content-type': 'application/zip', 'content-disposition': attachment(ready.name), ...noStore }
		});
	}

	// The setup program is the same file for every invite; its download name carries the link (join.ts). It is
	// released on the upstream server repository only: `platform.repo` is this server's own copy, which has none.
	const repo = SERVER_REPO;
	const fetchOut = platform.fetchOut ?? ((u: string) => fetch(u, { redirect: 'follow' }));
	const upstream = await fetchOut(`https://github.com/${repo}/releases/latest/download/${INSTALLER_ASSET}`).catch((e: unknown) => {
		// REPORT: GitHub unreachable; the page below offers the ready vault instead.
		console.error('fetching the setup program failed', e);
		return null;
	});
	if (!upstream?.ok || !upstream.body) {
		const page = joinPage(target, info, family, { vault: true }).replace(
			'<h1>',
			'<p class="warn">The setup program isn\'t available right now. Use <b>Download your vault</b> under <b>Other devices and ways</b> instead.</p><h1>'
		);
		return html(page, 503);
	}
	return new Response(upstream.body, {
		headers: { 'content-type': 'application/vnd.microsoft.portable-executable', 'content-disposition': attachment(installerFileName(target)), ...noStore }
	});
}

/**
 * The version in the vault's own synced `manifest.json` of Oxidian, read for a join code that can be used; null
 * when the vault has none synced, a chunk is missing, or it isn't a manifest with a `major.minor.patch` version.
 */
async function vaultPluginVersion(
	platform: Platform,
	vaultId: string,
	code: string,
	ask: <T>(name: RpcMethod, ...args: unknown[]) => Promise<T | null>
): Promise<string | null> {
	const file = await ask<{ chunks: { hash: string; size: number }[] }>('joinPluginFile', code, 'manifest.json');
	const bytes = file && (await readChunks(platform, vaultId, file.chunks));
	if (!bytes) return null;
	let manifest: unknown;
	try {
		manifest = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		// RECOVER: an unreadable manifest reads as "no usable copy": the setup program then offers no choices.
		return null;
	}
	const version = (manifest as { version?: unknown } | null)?.version;
	return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
}

/** A file's bytes from its chunks in R2, or null when one is missing. */
async function readChunks(platform: Platform, vaultId: string, chunks: { hash: string; size: number }[]): Promise<Uint8Array | null> {
	const parts: Uint8Array[] = [];
	for (const chunk of chunks) {
		const data = await platform.blobs.get(`${vaultId}/${chunk.hash}`);
		if (!data) return null;
		parts.push(data instanceof Uint8Array ? data : new Uint8Array(await new Response(data as BodyInit).arrayBuffer()));
	}
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}
