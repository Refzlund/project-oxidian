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
	LIMITS,
	MissingRequest,
	NoteUpdateRequest,
	parse,
	PROTOCOL_VERSION,
	RemovePersonRequest,
	RevokeDeviceRequest,
	SeenRequest,
	RulesRequest,
	PathSettingRequest,
	NoteHeadsRequest,
	ReminderStatusRequest,
	SessionRequest,
	WidgetFoldersRequest,
	SetupRequest,
	sessionChallenge,
	statusFor,
	SyncError,
	verifyEd25519,
	type ErrorCode,
	type Principal
} from '@oxidian/protocol';
import { contentHash, sha256 } from '@oxidian/content';
import { createFactsReader, isPrivate } from '@oxidian/metadata';
import { classifyPath } from '@oxidian/paths';
import type { CommitOp } from '@oxidian/protocol';
import type { RpcMethod, RpcReply } from '../core/rpc';
import { issueToken, verifyToken } from './tokens';
import { setupPage, timingSafeEqual, type ServerSetup } from './claim';
import { SERVER_VERSION } from '../version';

export interface VaultStub {
	call(method: RpcMethod, args: unknown[]): Promise<RpcReply>;
}

export interface Blobs {
	put(key: string, bytes: Uint8Array): Promise<void>;
	get(key: string): Promise<ReadableStream<Uint8Array> | Uint8Array | null>;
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
	/** Hands an authenticated socket request to the vault. */
	upgrade(request: Request, vaultId: string, principal: Principal): Promise<Response> | Response;
}

const json = (value: unknown, status = 200) =>
	new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'x-oxidian-protocol': String(PROTOCOL_VERSION) } });

export const fail = (code: ErrorCode) => json({ error: code }, statusFor(code));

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
		// `changed` carries the values that differ, so the device can show both.
		if (e instanceof SyncError && e.code === 'changed') response = json({ error: e.code, current: e.detail ?? {} }, statusFor(e.code));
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
	'access-control-allow-headers': 'authorization,content-type,x-oxidian-protocol'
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
	const body = async <T>(schema: Parameters<typeof parse>[0]): Promise<T> => {
		const value = parse(schema, await request.json().catch(() => null));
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
	if (method === 'POST' && rest === 'claim') {
		const req = await body<ClaimRequest>(ClaimRequest);
		const recoveryHash = await sha256(utf8.encode(req.code));
		return json(await call('claim', req.code, req.personName, req.deviceName, req.publicKey, vaultId, recoveryHash));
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

	if (method === 'POST' && rest === 'ticket') {
		// Any device that is still paired, a phone's widget key included: its socket only listens (VaultCore.fullConns).
		await call('device', p);
		return json({ ticket: await issueToken(secret, p, 't', LIMITS.ticketMs) });
	}
	if (method === 'POST' && rest === 'invites') {
		const req = await body<InviteRequest>(InviteRequest);
		return json({ code: await call('invite', p, req.kind, req.admin, req.folders) });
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
		const facts = await Promise.all(req.ops.map((op) => wholeFileFacts(platform, vaultId, op)));
		return json({ results: await call('commit', p, req.ops, facts, req.marker ?? 0) });
	}
	if (method === 'GET' && rest === 'changes') {
		const since = Number(url.searchParams.get('since') ?? 0);
		if (!Number.isInteger(since) || since < 0) return fail('bad-request');
		return json(await call('changes', p, since));
	}
	if (method === 'GET' && rest === 'snapshot') return json(await call('snapshot', p));
	if (method === 'GET' && rest === 'invites/preview') return json(await call('invitePreview', p));
	if (method === 'GET' && rest === 'held') return json({ files: await call('heldFiles', p) });
	if (method === 'GET' && rest === 'sharing') return json(await call('sharingTree', p));
	if (method === 'POST' && rest === 'notes/heads') {
		const req = await body<{ ids: string[] }>(NoteHeadsRequest);
		return json({ heads: await call('noteHeads', p, req.ids) });
	}
	if (method === 'GET' && rest === 'sharing/settings') return json({ settings: await call('pathSettings', p) });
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
		const req = await body<{ sub: unknown }>(SubscribeRequest);
		return json(await call('subscribe', p, req.sub));
	}
	const sub = /^subscriptions\/([A-Za-z0-9_-]{1,64})$/.exec(rest);
	if (sub && method === 'GET') {
		// `since`: the version the app has; only what changed since comes back, when the server can tell.
		const since = url.searchParams.get('since');
		const sinceVersion = since !== null && /^\d{1,12}$/.test(since) ? Number(since) : undefined;
		return json(await call('subscription', p, sub[1], url.searchParams.get('cursor') ?? '', sinceVersion));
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
		const req = await body<{ n: number }>(MarkRequest);
		await call('mark', p, req.n);
		return json({ ok: true });
	}
	if (method === 'GET' && rest === 'rules') return json({ rules: await call('rules', p) });
	// ── The companion app ──
	if (method === 'GET' && rest === 'notes/find') {
		const q = url.searchParams.get('q') ?? '';
		if (q.length > 200) return fail('bad-request');
		return json(await call('findNotes', p, q));
	}
	if (method === 'POST' && rest === 'devices/folders') {
		const req = await body<{ deviceId: string; folders: string[] }>(WidgetFoldersRequest);
		return json(await call('setWidgetFolders', p, req.deviceId, req.folders));
	}
	if (method === 'GET' && rest === 'device') return json(await call('device', p));
	if (method === 'POST' && rest === 'device/unpair') {
		await call('unpair', p);
		return json({ ok: true });
	}
	if (method === 'POST' && rest === 'reminder-status') {
		const req = await body<{ on: boolean; plannedUntil: number | null }>(ReminderStatusRequest);
		await call('reportReminders', p, req.on, req.plannedUntil);
		return json({ ok: true });
	}
	if (method === 'GET' && rest === 'reminder-status') return json(await call('reminderStatus', p));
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
	const note = /^notes\/([A-Za-z0-9_-]+(?:~\d{1,9})?)$/.exec(rest);
	if (note && method === 'GET') return json(await call('noteState', p, note[1], url.searchParams.get('sv') ?? ''));
	if (note && method === 'POST') {
		const req = await body<{ update: string }>(NoteUpdateRequest);
		await call('noteUpdate', p, note[1], req.update);
		return json({ ok: true });
	}
	return fail('not-found');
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
	const length = Number(request.headers.get('content-length') ?? NaN);
	if (length > LIMITS.chunkMax) return fail('too-large');
	const bytes = new Uint8Array(await request.arrayBuffer());
	if (bytes.length > LIMITS.chunkMax) return fail('too-large');
	if ((await sha256(bytes)) !== hash) return fail('bad-hash');
	const missing = (await call('missing', p, [hash])) as string[];
	if (missing.length) {
		await platform.blobs.put(`${vaultId}/${hash}`, bytes);
		await call('chunkPresent', p, hash, bytes.length);
	}
	return json({ ok: true });
}


/**
 * A note too large for live editing is uploaded as a whole file. The Worker reads its facts from R2 itself, one
 * chunk at a time, so access never depends on what the device claims. Unreadable: private (failing closed).
 */
async function wholeFileFacts(platform: Platform, vaultId: string, op: CommitOp): Promise<{ private: boolean; facts: string } | null> {
	if (op.op !== 'put' || classifyPath(op.path, { configDir: '.obsidian' }) !== 'note') return null;
	const reader = createFactsReader(op.path);
	const decoder = new TextDecoder();
	for (const chunk of op.chunks) {
		const data = await platform.blobs.get(`${vaultId}/${chunk.hash}`);
		if (!data) return { private: true, facts: JSON.stringify({ error: 'missing' }) };
		if (data instanceof Uint8Array) reader.push(decoder.decode(data, { stream: true }));
		else for await (const piece of data as unknown as AsyncIterable<Uint8Array>) reader.push(decoder.decode(piece, { stream: true }));
	}
	reader.push(decoder.decode());
	const { facts } = reader.end(true);
	if (!facts.ok) return { private: true, facts: JSON.stringify({ error: facts.error.error }) };
	return { private: isPrivate(facts.value.properties), facts: JSON.stringify(facts.value) };
}
