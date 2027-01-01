import { Y } from '@oxidian/notes';
import {
	fromBase64,
	isErrorCode,
	LIMITS,
	parse,
	PROTOCOL_VERSION,
	sessionChallenge,
	SyncError,
	toBase64,
	toHex,
	VaultPathSchema,
	type AgentAudience,
	type CommitOp,
	type CommitResult,
	type Device,
	type FileBuilds,
	type FileId,
	type FileMeta,
	type FilesAtAnswer,
	type InviteKind,
	type LeftMark,
	type LogEntry,
	type OpenInvite,
	type OthersSeeAnswer,
	type MarkedFolder,
	type ClosedAnswer,
	type NewFileAnswer,
	type NewFileRequest,
	type OverAnswer,
	type OverRequest,
	type ReplacedRequest,
	type NoteHead,
	type NoteStatesAnswer,
	type NoteTextsAnswer,
	type PathSetting,
	type Person,
	type PersonNotice,
	type RuleInput,
	type StoredRule,
	type RuleViews,
	type SharingTree,
	type SubscriptionItem,
	type SubscriptionSpec,
	type UnreadNote,
	type UpdateLeft,
	type WidgetCommand
} from '@oxidian/protocol';
import type { DeviceInfo, Fetch, Keys, SessionSource } from './ports';

/**
 * One request to a server, its refusal thrown as a `SyncError` (`detail`: what it carried besides the code).
 * @param came - told how much was in the answer, once it is here: bytes, of JSON letters
 */
export async function request<T>(fetcher: Fetch, url: string, init: RequestInit = {}, came?: (bytes: number) => void): Promise<T> {
	const headers = new Headers(init.headers);
	headers.set('x-oxidian-protocol', String(PROTOCOL_VERSION));
	if (init.body && typeof init.body === 'string') headers.set('content-type', 'application/json');
	let res: Response;
	try {
		res = await fetcher(url, { ...init, headers });
	} catch {
		// fetch only throws when no answer came back at all.
		throw new SyncError('network', 0);
	}
	if (!res.ok) {
		const body = (await res.json().catch(() => null)) as { error?: string; removed?: unknown; current?: unknown } | null;
		const code = isErrorCode(body?.error) ? body.error : res.status === 429 ? 'rate-limited' : res.status >= 500 ? 'server-error' : 'bad-request';
		throw new SyncError(code, res.status, body?.removed ?? body?.current);
	}
	const type = res.headers.get('content-type') ?? '';
	const isJson = type.includes('json');
	const answer = isJson ? await res.text() : new Uint8Array(await res.arrayBuffer());
	came?.(answer.length);
	return isJson ? JSON.parse(answer as string) : (answer as T);
}

/** An address of a vault's API on its server. */
export const vaultUrl = (server: string, vault: string, rest: string) => `${server.replace(/\/$/, '')}/api/vaults/${vault}/${rest}`;

/**
 * How long a state vector, or the paths of a list, may be in an address, in letters. An address may have 8,000 in all where nothing else is
 * known of who takes it (RFC 9110, 4.1), and the server, the vault and the note come before the vector. (Cloudflare promises 16 KB.)
 */
const QUERY_LETTERS = 7500;

/**
 * @description A state vector as a request's address has it. It has an entry for each start of Oxidian, on any device,
 *   in which the note was edited: a note of some 900 has more than an address may, and is then asked for with the
 *   largest entries only. Of a session left out the server sends everything, and Yjs skips what is here already: the
 *   answer is longer, and changes the same.
 * → GOTCHA: only for asking what is missing here. Where a vector says which state is meant (`proposeLayout`), it goes whole.
 * @param sv - base64
 */
function vectorParam(sv: string): string {
	const whole = encodeURIComponent(sv);
	if (whole.length <= QUERY_LETTERS) return whole;
	const largest = [...Y.decodeStateVector(fromBase64(sv))].sort((a, b) => b[1] - a[1]);
	// How many letters some entries make is known only once they are written. `param` always fits.
	let param = '';
	let fit = 0;
	for (let over = largest.length; over - fit > 1; ) {
		const count = (fit + over) >> 1;
		const written = encodeURIComponent(toBase64(Y.encodeStateVector(new Map(largest.slice(0, count)))));
		if (written.length > QUERY_LETTERS) over = count;
		else [fit, param] = [count, written];
	}
	return param;
}

/**
 * The question for a list of only what is at some paths or below them (`snapshot`), or '' for all of it: where they can't be asked for.
 * → KEY: one the server wouldn't take, or that an address has in other letters (half of a pair), is none to refuse a step for: the whole list has no
 *   such file, and says so.
 */
function onlyBelow(paths: readonly string[]): string {
	const some = [...new Set(paths)];
	if (!some.length || some.length > LIMITS.belowMost || some.some((path) => parse(VaultPathSchema, path) === null || /\p{Surrogate}/u.test(path))) return '';
	const query = some.map((path) => `below=${encodeURIComponent(path)}`).join('&');
	return query.length > QUERY_LETTERS ? '' : `?${query}`;
}

/** Before each chunk of a bundle: its hash (32 bytes), whether it's there (1 byte), and its length (8 bytes, big-endian). */
const FRAME_HEAD = 32 + 1 + 8;

/**
 * @description The chunks in a bundle (`ChunkBundleRequest`), each in bytes of its own: a part of the answer would keep all of it in memory.
 * @throws SyncError `network` when the answer ends within one: it was cut off, and none of it is used
 */
function chunksIn(answer: Uint8Array): Map<string, Uint8Array> {
	const chunks = new Map<string, Uint8Array>();
	const view = new DataView(answer.buffer, answer.byteOffset, answer.byteLength);
	for (let at = 0; at < answer.length; ) {
		const start = at + FRAME_HEAD;
		const end = start <= answer.length ? start + Number(view.getBigUint64(at + 33)) : Infinity;
		if (end > answer.length) throw new SyncError('network', 0);
		if (answer[at + 32] === 1) chunks.set(toHex(answer.subarray(at, at + 32)), answer.slice(start, end));
		at = end;
	}
	return chunks;
}

/** Pairing, before the device has a session. */
export async function setupVault(
	fetcher: Fetch,
	server: string,
	vault: string,
	/** The claim code from a fresh server's setup page, or a configured setup key. */
	body: { setupKey?: string; claimCode?: string; personName: string; deviceName: string },
	keys: Keys
): Promise<DeviceInfo> {
	const joined = await request<{ personId: string; deviceId: string }>(fetcher, vaultUrl(server, vault, 'setup'), {
		method: 'POST',
		body: JSON.stringify({ ...body, publicKey: await keys.publicKey() })
	});
	return { server, vault, ...joined };
}

export async function claimInvite(
	fetcher: Fetch,
	server: string,
	vault: string,
	body: { code: string; personName?: string; deviceName: string; phone?: boolean },
	keys: Keys
): Promise<DeviceInfo & { personName?: string; vaultCode?: string }> {
	const joined = await request<{ personId: string; deviceId: string; personName?: string; vaultCode?: string }>(fetcher, vaultUrl(server, vault, 'claim'), {
		method: 'POST',
		body: JSON.stringify({ ...body, publicKey: await keys.publicKey() })
	});
	return { server, vault, ...joined };
}

export interface DeviceRemoval {
	at: number | null;
	/** The name of the device that removed this one. */
	by: string | null;
	/** That device had joined with this person's recovery link: the link may have leaked. */
	byRecovery: boolean;
}

/** The typed HTTP API, with a session token that renews itself: by signing a challenge, or as `SessionSource` does. */
export class Api {
	private token: { value: string; expires: number } | null = null;

	constructor(
		private readonly fetcher: Fetch,
		private readonly device: DeviceInfo,
		private readonly keys: Keys | SessionSource,
		private readonly now: () => number = Date.now,
		/** This device's build, reported at each sign-in (`SessionRequest.build`); absent: none is reported. */
		private readonly build?: string
	) {}

	private url(rest: string) {
		return vaultUrl(this.device.server, this.device.vault, rest);
	}

	/** This device was removed: when, by which device, and whether that one joined with a recovery link. */
	onRemoved: (removed: DeviceRemoval) => void = () => {};
	private toldRemoved = false;

	/** An agent's machine only: its workspace key is no use any more, so nothing is asked of the server from then on. */
	onSignedOut: (code: 'unauthorized' | 'agent-ended') => void = () => {};
	private keyRefused: SyncError | null = null;
	/** The sign-in under way, shared: two at once would join a machine the server had dropped twice. */
	private signing: Promise<string> | null = null;

	/** A start after `onSignedOut` shows the key once more. */
	tryKeyAgain(): void {
		this.keyRefused = null;
	}

	private async signIn(source: SessionSource): Promise<string> {
		if (this.keyRefused) throw this.keyRefused;
		this.signing ??= source
			.signIn()
			.then(
				(res) => {
					this.token = { value: res.token, expires: res.expires };
					return res.token;
				},
				(e: unknown) => {
					if (e instanceof SyncError && (e.code === 'unauthorized' || e.code === 'agent-ended')) {
						this.keyRefused = e;
						this.onSignedOut(e.code);
					}
					throw e;
				}
			)
			.finally(() => (this.signing = null));
		return this.signing;
	}

	/**
	 * @description An agent's machine only: signs in once more, though its session is still good, as what it says of itself there
	 *   changed (`AgentSessionRequest.chats`). When that fails the old session isn't used again: whatever is asked next signs in.
	 */
	async signInAnew(): Promise<void> {
		if (!('signIn' in this.keys)) return;
		// One under way may have said what was so before.
		await this.signing?.catch(() => {});
		this.token = null;
		await this.signIn(this.keys);
	}

	private async session(): Promise<string> {
		if (this.token && this.token.expires - 30_000 > this.now()) return this.token.value;
		if ('signIn' in this.keys) return this.signIn(this.keys);
		const at = Date.now();
		const signature = await this.keys.sign(sessionChallenge(this.device.vault, this.device.deviceId, at));
		const res = await request<{ token: string; expires: number }>(this.fetcher, this.url('session'), {
			method: 'POST',
			body: JSON.stringify({ deviceId: this.device.deviceId, at, signature, build: this.build })
		}).catch((e: unknown) => {
			if (e instanceof SyncError && e.code === 'revoked' && e.detail && !this.toldRemoved) {
				this.toldRemoved = true;
				this.onRemoved(e.detail as DeviceRemoval);
			}
			throw e;
		});
		this.token = { value: res.token, expires: res.expires };
		return res.token;
	}

	/**
	 * Rises with each answer after which what was fetched before counts no more: a read of the log, which may tell of a change to it, and a
	 * refusal of this device as a whole. For what is fetched ahead of its turn (`Ahead`).
	 */
	news = 0;

	/** About how many bytes came with the answers so far: what is JSON counts by its letters, unpacked. It tells how quick the line is (`Pace`). */
	received = 0;
	private readonly came = (bytes: number): void => void (this.received += bytes);

	private async authed<T>(rest: string, init: RequestInit = {}): Promise<T> {
		try {
			return await this.signed<T>(rest, init);
		} catch (e) {
			if (e instanceof SyncError && (e.code === 'revoked' || e.code === 'unauthorized' || e.code === 'agent-ended')) this.news++;
			throw e;
		}
	}

	private async signed<T>(rest: string, init: RequestInit): Promise<T> {
		const headers = new Headers(init.headers);
		const token = await this.session();
		headers.set('authorization', `Bearer ${token}`);
		try {
			return await request<T>(this.fetcher, this.url(rest), { ...init, headers }, this.came);
		} catch (e) {
			// An agent's session is refused before its time when its key was replaced, its workspace ended, or its machine was
			// dropped for newer ones: the key says which, and gets a new session if it's still good.
			if ('signIn' in this.keys && e instanceof SyncError && (e.code === 'unauthorized' || e.code === 'agent-ended')) {
				if (this.token?.value === token) this.token = null;
				headers.set('authorization', `Bearer ${await this.session()}`);
				return await request<T>(this.fetcher, this.url(rest), { ...init, headers }, this.came);
			}
			// Removed while its session was still good: a fresh session request says when and by whom.
			if (e instanceof SyncError && e.code === 'revoked' && !this.toldRemoved) {
				this.token = null;
				await this.session().catch(() => {});
			}
			throw e;
		}
	}

	/** This is an agent's machine: what only a person's device may ask for is refused it. */
	get forAgent(): boolean {
		return 'signIn' in this.keys;
	}

	/** Any call on this vault, signed in as this device: for those kept in files of their own (agent-api.ts). */
	call = <T>(rest: string, init?: RequestInit): Promise<T> => this.authed<T>(rest, init);

	ticket = () => this.authed<{ ticket: string }>('ticket', { method: 'POST' }).then((r) => r.ticket);

	socketUrl(ticket: string): string {
		return this.url(`socket?ticket=${encodeURIComponent(ticket)}`).replace(/^http/, 'ws');
	}

	/**
	 * `folders`: only for a widget on a server before 0.1.36, which needs it (the only folders that key then sees);
	 * later servers ignore it. `to.personId`: whose device a 'device' or 'widget' code adds (someone else's needs an
	 * admin). `to.vaultName`: this vault's folder name, which a join page suggests for the new device's vault.
	 */
	invite = (kind: InviteKind, admin = false, folders?: string[], to: { personId?: string; vaultName?: string } = {}) =>
		this.authed<{ code: string }>('invites', { method: 'POST', body: JSON.stringify({ kind, admin, folders, ...to }) }).then((r) => r.code);

	/** Unused invites: all of them for an admin, otherwise the caller's own. */
	openInvites = () => this.authed<{ invites: OpenInvite[] }>('invites').then((r) => r.invites);

	/** `codeOrId`: an invite's code (its maker) or its `OpenInvite.id` (anyone allowed to cancel it). */
	cancelInvite = (codeOrId: string) => this.authed('invites/cancel', { method: 'POST', body: JSON.stringify({ code: codeOrId }) });

	people = () => this.authed<{ people: Person[]; devices: Device[] }>('people');

	/** Sets the caller's own sync colour (`#rrggbb`), which everyone then sees with their name (servers 0.1.32+). */
	setColor = (color: string) => this.authed('people/color', { method: 'POST', body: JSON.stringify({ color }) });

	/** How long the caller's new empty notes are held from others while typed, in ms (servers 0.1.35+). */
	noteHold = () => this.authed<{ ms: number }>('people/note-hold').then((r) => r.ms);

	/** Sets `noteHold`: one of `LIMITS.noteHoldChoices` (servers 0.1.35+). */
	setNoteHold = (ms: number) => this.authed('people/note-hold', { method: 'POST', body: JSON.stringify({ ms }) });

	/**
	 * How many devices sync a file and how many of them are on a build older than `min` (servers 0.1.32+).
	 * `companion`: the oldest companion app build that qualifies, to count the phone apps that see the file too.
	 */
	fileBuilds = (fileId: string, min: string, companion?: string) =>
		this.authed<FileBuilds>(
			`files/${encodeURIComponent(fileId)}/builds?min=${encodeURIComponent(min)}${companion === undefined ? '' : `&companion=${encodeURIComponent(companion)}`}`
		);

	removePerson = (personId: string) => this.authed('people/remove', { method: 'POST', body: JSON.stringify({ personId }) });

	revokeDevice = (deviceId: string) => this.authed('devices/revoke', { method: 'POST', body: JSON.stringify({ deviceId }) });

	/** The caller's paired phones' latest "are my reminders working" reports, newest first. */
	reminderStatus = () =>
		this.authed<{ phones: { deviceId: string; name: string; on: boolean; plannedUntil: number | null; at: number; ruleViews?: RuleViews }[] }>('reminder-status').then((r) => r.phones);

	missing = (hashes: string[]) =>
		this.authed<{ missing: string[] }>('chunks/missing', { method: 'POST', body: JSON.stringify({ hashes }) }).then((r) => r.missing);

	putChunk = (hash: string, bytes: Uint8Array) =>
		this.authed(`chunks/${hash}`, {
			method: 'PUT',
			body: bytes as Uint8Array<ArrayBuffer>,
			headers: { 'content-type': 'application/octet-stream' }
		});

	getChunk = (hash: string) => this.authed<Uint8Array>(`chunks/${hash}`);

	/**
	 * Many chunks in one answer, by hash: `LIMITS.chunkBundleMax` at most, whose bytes nobody has compared with their hash yet. One that isn't
	 * among them can't be had, or not this way: `getChunk` says which. An older server doesn't know the question (`not-found`).
	 */
	chunkBundle = (hashes: string[]) => this.authed<Uint8Array>('chunks/bundle', { method: 'POST', body: JSON.stringify({ hashes }) }).then(chunksIn);

	subscribe = (sub: SubscriptionSpec) =>
		this.authed<SubscriptionAnswerBody>('subscriptions', { method: 'POST', body: JSON.stringify({ sub }) });
	/** A subscription's answer; with `since` (a version held), only what changed since, when the server can tell. */
	subscription = (id: string, since?: number) =>
		this.authed<SubscriptionAnswerBody>(`subscriptions/${encodeURIComponent(id)}${since === undefined ? '' : `?since=${since}`}`);
	unsubscribe = (id: string) => this.authed(`subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' });
	setPushToken = (token: string | null) => this.authed('push-token', { method: 'POST', body: JSON.stringify({ token }) });

	/** Admins: whether the server's repository may update it on its schedule (a setting of the whole server). */
	setServerAutoUpdate = (on: boolean) => this.authed('server/auto-update', { method: 'POST', body: JSON.stringify({ on }) });

	/** This start of sync, for the server alone (`CommitRequest.run`): never shown, logged or told of. None on an agent's machine. */
	run?: string;

	/** `caughtUp`: `MarkRequest.caughtUp`. */
	mark = (n: number, caughtUp?: true) => this.authed('mark', { method: 'POST', body: JSON.stringify({ n, run: this.run, caughtUp }) });

	/** A note's segments, in order (a note in one segment: its file id). */
	noteLayout = (fileId: string) => this.authed<{ layout: number; keys: string[] }>(`notes/${fileId}/layout`);
	/** Proposes a layout change; refused (conflict) when a replaced segment changed meanwhile. */
	proposeLayout = (fileId: string, body: { base: number; replace: string[]; svs: string[]; segments: string[] }) =>
		this.authed<{ layout: number; keys: string[] }>(`notes/${fileId}/layout`, { method: 'POST', body: JSON.stringify(body) });

	/** A note's kept earlier texts, newest first (the owner's notes only). */
	noteVersions = (fileId: string) =>
		this.authed<{ path: string; versions: { n: number; created: number; size: number; by: string | null }[] }>(`notes/${fileId}/versions`);
	noteVersion = (fileId: string, n: number) => this.authed<{ text: string }>(`notes/${fileId}/versions/${n}`);
	/** Brings the note back to that text on every device; the text it had is kept as a version first. */
	restoreNote = (fileId: string, n: number) =>
		this.authed<{ kept: number | null }>(`notes/${fileId}/versions/${n}/restore`, { method: 'POST', body: '{}' });

	/** What the server has at some paths now, by hash (at most `LIMITS.filesAtBatch`). `not-found` from a server that can't say. */
	filesAt = (paths: string[]) => this.authed<FilesAtAnswer>('files/at', { method: 'POST', body: JSON.stringify({ paths }) });

	/** Whether anybody else sees files, or would see new ones there or right in folders (at most `LIMITS.filesAtBatch` of each). */
	othersSee = (files: string[], folders: string[], more: { agents?: true } = {}) =>
		this.authed<OthersSeeAnswer>('files/others', { method: 'POST', body: JSON.stringify({ files, folders, ...more }) });

	/** A file's kept versions, newest first, each with its chunks (the owner's files only). */
	versions = (fileId: string) => this.authed<{ path: string; deleted: boolean; versions: FileVersion[] }>(`files/${fileId}/versions`);
	/** The caller's own deleted files that can still be brought back (kept 30 days). */
	/** `kind` is missing from servers before 0.1.18 (which list files other than notes only). */
	deletedFiles = () =>
		this.authed<{ files: { fileId: string; path: string; size: number; deleted: number; kind?: 'blob' | 'note' }[] }>('deleted').then((r) => r.files);

	/** A widget's small edit (tick or add a to-do, add a note). */
	widgetCommand = (cmd: WidgetCommand) => this.authed<{ fileId: string }>('widget', { method: 'POST', body: JSON.stringify({ cmd }) });

	/** The caller's own files held back from others, and why (`HeldFile.reason`). */
	heldFiles = () => this.held().then((r) => r.files);

	/**
	 * `heldFiles`; the caller's folders that are Private since they were found under another name; and their notes that others don't get
	 * as they can't be read as a whole (none of either from an older server). `left`: see `UpdateLeft`, when there is something to say.
	 */
	held = () =>
		this.authed<{ files: HeldFile[]; folders?: MarkedFolder[]; unread?: UnreadNote[]; left?: UpdateLeft | null }>('held').then(({ folders = [], unread = [], ...held }) => ({ ...held, folders, unread }));

	/** What becomes of a file that is there and holds now what another held (`OverAnswer`). */
	over = (fileId: FileId, is: Omit<OverRequest, 'fileId'>) => this.authed<OverAnswer>('files/over', { method: 'POST', body: JSON.stringify({ fileId, ...is }) }).then((r) => r.over);

	/** What some notes held until something else was put in their place here, `LIMITS.closedMost` at most. */
	replaced = (files: ReplacedRequest['files']) => this.authed<unknown>('files/replaced', { method: 'POST', body: JSON.stringify({ files }) }).then(() => undefined);

	/** Those of some files, `LIMITS.closedMost` at most, that somebody is kept from (`ClosedAnswer`). */
	closed = (fileIds: FileId[]) => this.authed<ClosedAnswer>('files/closed', { method: 'POST', body: JSON.stringify({ fileIds }) }).then((r) => r.closed);

	/** Of some files, `LIMITS.closedMost` at most, those that a new one at `path` could show to somebody (`NewFileAnswer`). */
	newFile = (path: string, files: NewFileRequest['files']) => this.authed<NewFileAnswer>('files/new', { method: 'POST', body: JSON.stringify({ path, files }) }).then((r) => r.shows);

	/** Makes the caller's recovery link (cancelling the one before); its code is only ever returned here. */
	createRecovery = () => this.authed<{ code: string; created: number }>('recovery', { method: 'POST', body: '{}' });
	/** When the caller's unused recovery link was made, or null. */
	recovery = () => this.authed<{ created: number | null }>('recovery');
	/** Requests and writes per hour on the server, newest first (admins only). */
	usage = (hours = 48) => this.authed<{ hours: { hour: number; requests: number; messages: number; writes: number; billable: number }[] }>(`usage?hours=${hours}`).then((r) => r.hours);
	/** This device's unseen notices about its person (a device joined with their recovery link). */
	notices = () => this.authed<{ notices: PersonNotice[] }>('notices').then((r) => r.notices);
	seeNotices = (id: number) => this.authed<{ ok: true }>('notices/seen', { method: 'POST', body: JSON.stringify({ id }) });
	cancelRecovery = () => this.authed<{ ok: true }>('recovery/cancel', { method: 'POST', body: '{}' });

	/** Admins: what someone invited now would see of the vault's shared files (counts). */
	invitePreview = () => this.authed<{ files: number; edit: number; read: number; hidden: number }>('invites/preview');

	/** Where `commit` reports each request sent and answered (`Ports.trace`); the engine sets it. */
	trace: (event: 'send' | 'ack', fields: Record<string, unknown>) => void = () => {};

	/** Hears of something new that waits for this person, or was marked Private for them (`held`), and with which commit; the engine sets it. */
	waiting: (ops: readonly CommitOp[], results: readonly CommitResult[]) => void = () => {};

	/** `marker`: this device's live note edits made so far (new files wait on the server until it has them). */
	commit = async (ops: CommitOp[], marker?: number): Promise<CommitResult[]> => {
		this.trace('send', { ops: ops.length, first: opLabel(ops[0]) });
		// Sent whenever given, 0 too, with `markAfter`: every commit with a marker is followed by a mark once its new
		// attachments are in (`NoteDocs.markAfterCommit`), which servers 0.1.35+ hold them for rather than 30 seconds.
		const body = marker !== undefined ? { ops, marker, markAfter: true, run: this.run } : { ops };
		const { results } = await this.authed<{ results: CommitResult[] }>('commit', { method: 'POST', body: JSON.stringify(body) });
		this.trace('ack', { ops: ops.length, ok: results.filter((r) => r.ok).length, first: opLabel(ops[0]) });
		if (results.some((result) => result.ok && result.waits)) this.waiting(ops, results);
		return results;
	};

	/**
	 * `rescope`: only to an agent's machine, whose workspace may see other files now: it drops those it has that the
	 * snapshot no longer lists (as when access is lost), and gets the ones it keeps that are new there.
	 * `most`: long pages from the start, as this client keeps its place within one (`SyncEngine.placeKept`). A device that
	 * doesn't ask gets short ones on its first read; servers from before that don't know the word.
	 * `atEnd`: an agent's machine that has nothing asks where the log ends (`next`), in place of all that is in it. A server from before that doesn't
	 * know the word either, and answers with the first page: without `end`. One that isn't there yet says `more`, and 0 for `next`: it's asked again.
	 */
	changes = async (since: number, atEnd = false) => {
		const page = await this.authed<{ entries: LogEntry[]; next: number; more: boolean; rescope?: true; end?: true } & AgentAudience>(
			`changes?since=${since}&most=${LIMITS.changesPage}${atEnd ? '&end=1' : ''}`
		);
		this.news++;
		return this.listed(page);
	};

	/**
	 * Every file the caller can see; in a large vault that is the heaviest answer there is, and holds everybody else up.
	 * @param paths - where the caller needs only what is at some paths or below them, in any letter case: these ('' is the whole vault)
	 * @returns `below`: only that is in it. Without it, it's the whole list all the same: a server that doesn't know the question answers with that,
	 *   and it's asked for where the paths are too many or too long for one.
	 */
	snapshot = async (paths: readonly string[] = ['']) => this.listed(await this.authed<{ files: FileMeta[]; head: number; below?: true } & AgentAudience>(`snapshot${onlyBelow(paths)}`));

	/** What the last of those two said (`AgentAudience.oneAudience`): while it's true, no file is here that could open by being taken for a new one. */
	oneAudience = false;
	/** And of what is made here (`AgentAudience.newWaits`). */
	newWaits = false;

	private listed<T extends AgentAudience>(list: T): T {
		this.oneAudience = list.oneAudience === true;
		this.newWaits = list.newWaits === true;
		return list;
	}

	rules = () => this.authed<{ rules: StoredRule[] }>('rules').then((r) => r.rules);

	setRules = (rules: RuleInput[]) => this.authed('rules', { method: 'POST', body: JSON.stringify({ rules }) });

	/** Every file the caller can see, with its sharing (the Sharing view; servers 0.1.23+). */
	sharingTree = () => this.authed<SharingTree>('sharing');

	/** Notes' frontmatter blocks (at most 200 a call), for on-demand placeholders (servers 0.1.28+). */
	noteHeads = (ids: string[]) => this.authed<{ heads: NoteHead[] }>('notes/heads', { method: 'POST', body: JSON.stringify({ ids }) }).then((r) => r.heads);

	/**
	 * Notes' whole texts as UTF-8 bytes (base64), at most `LIMITS.noteTextsBatch` ids a call (servers 0.1.33+): the setup
	 * program's download, called here by its tests. The engine syncs Yjs state, and asks for one note only (put-over.ts).
	 */
	noteTexts = (ids: string[]) => this.authed<NoteTextsAnswer>('notes/texts', { method: 'POST', body: JSON.stringify({ ids }) });

	/**
	 * Many notes' layouts and whole Yjs states, at most `LIMITS.noteStatesBatch` ids a call. A server that doesn't know the
	 * question takes it for an edit to a note called `states`, and answers `bad-request`.
	 * @param most - the bytes of state wanted in one answer
	 */
	noteStates = (ids: string[], most?: number) => this.authed<NoteStatesAnswer>('notes/states', { method: 'POST', body: JSON.stringify({ ids, most }) });

	/** The caller's Private marks from the Sharing view. */
	pathSettings = () => this.authed<{ settings: PathSetting[] }>('sharing/settings').then((r) => r.settings);

	/**
	 * Whether the server knows what a file says of itself that comes back after it was deleted (`CommitOp.was`). An older one knows neither
	 * that nor, some of them, this question.
	 */
	takesBack = async (): Promise<boolean> => !!(await this.closedKnows()).takesBack;

	/** Whether the server knows a lane's copy again by what is missing here (`ClosedAnswer.copies`). An older one has to hear of its delete first. */
	knowsCopies = async (): Promise<boolean> => !!(await this.closedKnows()).copies;

	private closedKnows = async (): Promise<Pick<ClosedAnswer, 'takesBack' | 'copies'>> => {
		try {
			return await this.authed<ClosedAnswer>('files/closed', { method: 'POST', body: JSON.stringify({ fileIds: [] }) });
		} catch (e) {
			if (e instanceof SyncError && e.code === 'not-found') return {};
			throw e;
		}
	};

	/** This person's Private folders that have nothing in them any more. An older server doesn't know the question (`not-found`). */
	lookBack = () => this.authed<{ folders: LeftMark[] }>('sharing/look-back').then((r) => r.folders);

	/** Marks one of the caller's files (by id) or folders (by path) Private, or clears the mark (`level` null). */
	setPathSetting = (kind: PathSetting['kind'], target: string, level: 'hidden' | null) =>
		this.authed<{ ok: true }>('sharing/settings', { method: 'POST', body: JSON.stringify({ kind, target, level }) }).finally(() => this.onMarked());

	/** This device set a mark or took one off, or tried to. (engine.ts) */
	onMarked: () => void = () => {};

	/** The owner's "Share as it is now" for a file someone else's change held back. */
	release = (fileId: string) => this.authed(`files/${fileId}/release`, { method: 'POST' });

	file = (fileId: string) => this.authed<FileMeta>(`files/${fileId}`);

	noteState = (fileId: string, sv: string) =>
		this.authed<{ update: string; sv: string }>(`notes/${fileId}?sv=${vectorParam(sv)}`);

	/**
	 * What the server last had of a segment a layout change replaced, as `noteState` answers for a live one. Throws
	 * with status 404 from a server that keeps no such copies (an unknown route), and once the copy was collected
	 * (after about 30 days, `not-found`).
	 * @param key - the replaced segment's key
	 * @param sv - this device's state vector of its copy, base64 (an empty one: the whole state)
	 */
	noteRetired = (key: string, sv: string) =>
		this.authed<{ update: string; sv: string }>(`notes/${key}/retired?sv=${vectorParam(sv)}`);

	noteUpdate = (fileId: string, update: string) =>
		this.authed(`notes/${fileId}`, { method: 'POST', body: JSON.stringify({ update }) });
}

export interface SubscriptionAnswerBody {
	id: string;
	version: number;
	items: SubscriptionItem[];
	cursor?: string;
	/** Present when only what changed since this version came back: `items` added or changed, `removed` ids gone. */
	since?: number;
	removed?: string[];
}

export interface HeldFile {
	fileId: string;
	path: string;
	/**
	 * What its owner alone ends (`Api.release`):
	 * - `waiting`: it's new, and waits for live edits of its `device`;
	 * - `held`: somebody else's change, or that of one of their AI accesses, would open it;
	 * - `agent-made`: an access of theirs that was given files others can't see made it (`agent`), and nobody has shared it yet;
	 * - `was-closed`: somebody couldn't see it where it was before, and it was moved while Oxidian didn't hear of it, or by a device that hadn't caught up.
	 */
	reason: 'waiting' | 'held' | 'agent-made' | 'was-closed';
	/** `agent-made`: the access, also one that has ended; absent when it isn't known any more. */
	agent?: { agentId: string; name: string };
	/** The device whose live edits it waits for. */
	device: string | null;
	/**
	 * `waiting`: that device has started anew since, and it couldn't be told which note the file belongs to. It goes once a note of its owner's
	 * shows it. Never from an older server.
	 */
	unclear?: boolean;
	/** False for an attachment no note of its owner embeds: sharing it then follows the rules alone. */
	embedded: boolean;
	/** `held`: it began to wait as no note of its owner's embedded it. By now one may (`embedded`). Never from an older server. */
	unshown?: boolean;
	/** `was-closed`: the file of theirs that it may be a copy of (none from an older server, or where that one is gone). */
	like?: FileId;
}

export interface FileVersion {
	version: number;
	hash: string;
	size: number;
	mtime: number;
	created: number;
	replaced: number | null;
	current: boolean;
	chunks: { hash: string; size: number }[];
}

/** One op, briefly, for a debug line: what it does and to which path or file. */
function opLabel(op: CommitOp | undefined): string {
	if (!op) return '';
	if ('path' in op && typeof op.path === 'string') return `${op.op} ${op.path}`;
	if (op.op === 'rename') return `rename ${op.fileId} → ${op.to}`;
	if (op.op === 'folder') return `folder ${op.from} → ${op.to}`;
	return 'fileId' in op ? `${op.op} ${op.fileId}` : op.op;
}
