import {
	buildAtLeast,
	LIMITS,
	randomId,
	SyncError,
	type Device,
	type FileBuilds,
	type InviteKind,
	type JoinInfo,
	type OpenInvite,
	type Person,
	type PersonNotice,
	type Principal
} from '@oxidian/protocol';
import type { Reader } from './access';
import { Agents, type Over } from './agents';
import type { Sql } from './sql';

interface PersonRow {
	person_id: string;
	name: string;
	admin: number;
	removed: number;
	color: string | null;
}
interface DeviceRow {
	device_id: string;
	person_id: string;
	name: string;
	public_key: string;
	revoked: number;
	last_seen: number | null;
	build: string | null;
	kind: string;
	/** A widget key's folders (JSON list, see `ROLLBACK_FOLDERS`); null for a full device or a key from before them. */
	folders: string | null;
	/** The `at` (ms) of the last step-up this phone's invites were accepted with; null before its first. */
	step_up_at: number | null;
	/** When the device joined (ms): its claim, or the vault's setup. */
	created: number;
}

/** An invite as a claim reads it. */
interface InviteRow {
	kind: string;
	person_id: string | null;
	admin: number;
	expires: number;
	used: number;
	created_by: string;
	vault_name: string | null;
	/** The device the invite made (server 0.1.33+; null before, and for the phone app's claims). */
	used_by: string | null;
}

const RECOVERY = 'rh:';

/**
 * `devices.folders` for a new widget key, and `invites.folders` for a widget code. From server 0.1.36 the key reads
 * whatever its person may; written so a server rolled back to before then shows the phone the Calendar folder, as
 * it showed a phone that joined with a join link, rather than nothing (a key without folders saw nothing there).
 * `devices.folders` is read for one thing only: a phone's own `widget` invite may name only folders within its own
 * (phone-links.ts `checkPhoneInvite`).
 */
const ROLLBACK_FOLDERS = JSON.stringify(['Calendar']);
/** `OpenInvite.id`: the invite's row, prefixed so it can't be mistaken for a code. */
const INVITE_ID = 'i';

export interface Joined {
	personId: string;
	deviceId: string;
	/** The person's display name, so a paired phone can show who it is paired as (set by `claim`). */
	personName?: string;
	/** The companion app joined with a join link: a single-use 'device' code for an Obsidian vault on the same phone. */
	vaultCode?: string;
}

interface NoticeRow {
	id: number;
	kind: string;
	device_id: string;
	device_name: string;
	at: number;
	by_person: string | null;
	/** 'phone-link': the kind of link the phone made ('device' or 'person'); 'agent-made': the workspace's id; else null. */
	link: string | null;
}

/** The columns a `PersonNotice` is read from. */
const NOTICE_COLUMNS = 'id, kind, device_id, device_name, at, by_person, link';

/**
 * The first plugin release that shows the phone notices (`PHONE_NOTICES`) as themselves. Plugins up to 0.6.1 show
 * every kind but 'device-joined' as the person's recovery link having been used, so the server sends these only from
 * this build on (`showsPhoneNotices`).
 * → TODO(owner, at the plugin release): this must equal the first plugin release that knows 'phone-link' and
 *   'step-up-key', and also the app's `MIN_SEED_V2_PLUGIN` (app/src-tauri/gen/android/app/src/main/java/com/uidini/
 *   oxidian/companion/vault/install/PluginGate.kt), the same release; scripts/plugin-release-pins.test.ts checks the
 *   two agree. Confirm both when the plugin is released.
 */
export const PHONE_LINK_PLUGIN = '0.6.2';

/**
 * The notice kinds about a person's phone, sent only to plugins from `PHONE_LINK_PLUGIN`; and that a workspace for an agent
 * was made, which a plugin from then until agents shows as news about the device.
 */
const PHONE_NOTICES = ['phone-link', 'step-up-key', 'agent-made'] as const;
const PHONE_NOTICE_KINDS = new Set<string>(PHONE_NOTICES);

/**
 * Under whose id the notices about a person's agents are kept. Apart from their others: a server from before agents (0.3.0),
 * put back over this data, takes every kind it doesn't know for the recovery link having been used. (No person's id holds a `:`.)
 */
const agentNoticesOf = (personId: string): string => `agents:${personId}`;

/** Whether a notice kind is one of `PHONE_NOTICES`. */
export const isPhoneNotice = (kind: string): boolean => PHONE_NOTICE_KINDS.has(kind);

/** People, devices and invites. Signatures and tokens are checked in the Worker; this keeps the records. */
export class People {
	/** Their AI agents' workspaces and machines, which sign in and are authorized here too (agents.ts). */
	readonly agents: Agents;

	constructor(
		private readonly sql: Sql,
		private readonly now: () => number
	) {
		this.agents = new Agents(sql, now);
	}

	isSetUp(): boolean {
		return this.sql.all("SELECT 1 FROM meta WHERE key = 'setup'").length > 0;
	}

	/** The deployer becomes the first admin. Only once per vault. */
	setup(personName: string, deviceName: string, publicKey: string): Joined {
		return this.sql.tx(() => {
			if (this.isSetUp()) throw new SyncError('already-set-up');
			this.sql.run("INSERT INTO meta (key, value) VALUES ('setup', ?)", String(this.now()));
			const personId = this.addPerson(personName, true);
			return { personId, deviceId: this.addDevice(personId, deviceName, publicKey) };
		});
	}

	/**
	 * @description Makes a one-time invite code.
	 * @param reader - the caller
	 * @param kind - see `InviteKind`
	 * @param admin - 'person' only: the newcomer becomes an admin (honoured only when the caller is one)
	 * @param forPerson - 'device' and 'widget': whose device it adds; another person's needs an admin
	 * @param vaultName - the inviting device's vault folder name, shown by the join page
	 * @returns the code
	 * @throws forbidden for a person invite, or someone else's device, from a non-admin; not-found for a
	 *   missing or removed person
	 */
	invite(reader: Reader, kind: InviteKind, admin = false, forPerson?: string, vaultName?: string): string {
		if (kind === 'person' && !reader.admin) throw new SyncError('forbidden');
		let personId: string | null = null;
		if (kind !== 'person') {
			personId = forPerson ?? reader.person;
			if (personId !== reader.person && !reader.admin) throw new SyncError('forbidden');
			const person = this.person(personId);
			if (!person || person.removed) throw new SyncError('not-found');
		}
		const code = randomId(18);
		this.sql.run(
			'INSERT INTO invites (code, kind, person_id, admin, created_by, expires, created, folders, vault_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
			code,
			kind,
			personId,
			kind === 'person' && admin && reader.admin ? 1 : 0,
			reader.person,
			this.now() + (kind === 'person' ? LIMITS.personInviteMs : LIMITS.inviteMs),
			this.now(),
			// Never read here; a widget code claimed after a rollback to before 0.1.36 then sees Calendar, not nothing.
			kind === 'widget' ? ROLLBACK_FOLDERS : null,
			vaultName?.trim() || null
		);
		return code;
	}

	/**
	 * Unused, unexpired invites (never recovery links): all of them for an admin, otherwise the caller's own.
	 * The code itself goes only to whoever made the invite. An admin sees everyone else's only by `id`, enough to
	 * cancel it: with another person's own code an admin could join as them, and no notice would tell them (the
	 * notice fires only for links someone else made, see `claim`).
	 */
	openInvites(reader: Reader): OpenInvite[] {
		return this.sql
			.all<{ id: number; code: string; kind: InviteKind; person_id: string | null; created_by: string; expires: number; created: number | null }>(
				`SELECT rowid AS id, code, kind, person_id, created_by, expires, created FROM invites
				 WHERE kind != 'recovery' AND used = 0 AND expires >= ? AND (? = 1 OR created_by = ?) ORDER BY created`,
				this.now(),
				reader.admin ? 1 : 0,
				reader.person
			)
			.map((r) => {
				const open: OpenInvite = { id: INVITE_ID + r.id, kind: r.kind, personId: r.person_id, expires: r.expires, created: r.created ?? 0 };
				if (r.created_by === reader.person) open.code = r.code;
				return open;
			});
	}

	/**
	 * Cancels an unused invite, named by its code or by its `OpenInvite.id`. Its maker or an admin may; a recovery
	 * link is cancelled with `cancelRecovery`.
	 */
	cancelInvite(reader: Reader, codeOrId: string): void {
		const byId = /^i\d{1,15}$/.test(codeOrId);
		const row = this.sql.all<{ id: number; created_by: string }>(
			`SELECT rowid AS id, created_by FROM invites WHERE ${byId ? 'rowid' : 'code'} = ? AND kind != 'recovery' AND used = 0`,
			byId ? Number(codeOrId.slice(INVITE_ID.length)) : codeOrId
		)[0];
		if (!row) throw new SyncError('not-found');
		if (row.created_by !== reader.person && !reader.admin) throw new SyncError('forbidden');
		this.sql.run('DELETE FROM invites WHERE rowid = ?', row.id);
	}

	/**
	 * What a join page may show about a code, without using it. Only codes a join page can use: a new person or
	 * a device. Null for anything else, so the page can't be used to test recovery or widget codes.
	 */
	peek(code: string): JoinInfo | null {
		const r = this.sql.all<{ kind: string; person_id: string | null; created_by: string; expires: number; used: number; vault_name: string | null }>(
			"SELECT kind, person_id, created_by, expires, used, vault_name FROM invites WHERE code = ? AND kind IN ('person', 'device')",
			code
		)[0];
		if (!r || r.used || r.expires < this.now() || this.person(r.created_by)?.removed) return null;
		const person = r.person_id ? this.person(r.person_id) : null;
		if (r.person_id && (!person || person.removed)) return null;
		const info: JoinInfo = {
			kind: r.kind as JoinInfo['kind'],
			by: this.person(r.created_by)?.name ?? '',
			vaultName: r.vault_name ?? 'Vault',
			expires: r.expires
		};
		if (person) {
			info.personName = person.name;
			info.personId = person.person_id;
		}
		return info;
	}

	/** Who made an invite (person id), or null for an unknown code. Says nothing about whether it can be used. */
	inviteMaker(code: string): string | null {
		return this.sql.all<{ created_by: string }>('SELECT created_by FROM invites WHERE code = ?', code)[0]?.created_by ?? null;
	}

	/**
	 * @description The person an unused `device` code adds a device to, read without using the code up: for a phone
	 *   downloading the vault before the vault's Obsidian joins with that code (phone-links.ts `presyncReader`). The
	 *   checks `claim` makes before it uses such a code, save the person's own: the caller compares the answer with
	 *   its signed-in person, who can't be removed.
	 * @param code - the join code, as sent
	 * @returns the person's id; null for an unknown code, any kind but `device`, or one used, expired or made by
	 *   someone since removed
	 */
	deviceCodePerson(code: string): string | null {
		const r = this.sql.all<{ person_id: string | null; created_by: string; expires: number; used: number }>(
			"SELECT person_id, created_by, expires, used FROM invites WHERE code = ? AND kind = 'device'",
			code
		)[0];
		if (!r || r.used || r.expires < this.now() || this.person(r.created_by)?.removed) return null;
		return r.person_id;
	}

	/**
	 * Records that a device signed in, at most once a minute (a write per sign-in would be wasted), and the build it
	 * reported, when that changed.
	 * @param build - null when it reported none: a device moved back to a build from before builds were reported
	 *   must not keep counting as the newer one it last reported
	 */
	seen(deviceId: string, build: string | null): void {
		const now = this.now();
		this.sql.run('UPDATE devices SET last_seen = ? WHERE device_id = ? AND (last_seen IS NULL OR last_seen < ?)', now, deviceId, now - 60_000);
		this.sql.run('UPDATE devices SET build = ? WHERE device_id = ? AND build IS NOT ?', build, deviceId, build);
	}

	/** A person's sync colour (`#rrggbb`), stored in lower case; written only when it changed. */
	setColor(personId: string, color: string): void {
		const lower = color.toLowerCase();
		this.sql.run('UPDATE people SET color = ? WHERE person_id = ? AND color IS NOT ?', lower, personId, lower);
	}

	/**
	 * @description Counts the devices of some people, and how many of them are on an older build than asked.
	 *   Removed devices and removed people never count. A full device counts against `min`. A widget key (the
	 *   companion app, whose builds are numbered on their own) counts only when `companion` is given: it may
	 *   read any file its person may.
	 * @param personIds - whose devices: the people who may read the file
	 * @param min - the oldest Oxidian build that qualifies
	 * @param companion - the oldest companion app build that qualifies; absent leaves widget keys out
	 */
	builds(personIds: readonly string[], min: string, companion?: string): FileBuilds {
		const people = new Set(personIds);
		const rows = this.sql.all<Pick<DeviceRow, 'person_id' | 'build' | 'kind'>>(
			'SELECT d.person_id, d.build, d.kind FROM devices d JOIN people p ON p.person_id = d.person_id WHERE d.revoked = 0 AND p.removed = 0'
		);
		const result: FileBuilds = { devices: 0, behind: 0 };
		for (const d of rows) {
			if (!people.has(d.person_id)) continue;
			let oldest = min;
			if (d.kind === 'widget') {
				if (!companion) continue;
				oldest = companion;
			}
			result.devices++;
			if (!buildAtLeast(d.build, oldest)) result.behind++;
		}
		return result;
	}

	/**
	 * A person's recovery link: adds a device as them when all of theirs are gone (a broken computer). It never
	 * expires and works once; making a new one cancels the one before. Only its SHA-256 is kept, so the server's
	 * storage can't be used to sign in.
	 */
	setRecovery(reader: Reader, hash: string): { created: number } {
		return this.sql.tx(() => {
			this.sql.run("DELETE FROM invites WHERE kind = 'recovery' AND person_id = ?", reader.person);
			const created = this.now();
			this.sql.run(
				"INSERT INTO invites (code, kind, person_id, admin, created_by, expires, created) VALUES (?, 'recovery', ?, 0, ?, ?, ?)",
				RECOVERY + hash,
				reader.person,
				reader.person,
				Number.MAX_SAFE_INTEGER,
				created
			);
			return { created };
		});
	}

	/** When the caller's unused recovery link was made, or null. */
	recovery(reader: Reader): { created: number | null } {
		const row = this.sql.all<{ created: number | null }>(
			"SELECT created FROM invites WHERE kind = 'recovery' AND person_id = ? AND used = 0",
			reader.person
		)[0];
		return { created: row ? (row.created ?? 0) : null };
	}

	/** What this device hasn't seen yet of its person's notices (none about itself), oldest first. */
	notices(personId: string, deviceId: string): PersonNotice[] {
		const seen = this.sql.all<{ n: number }>('SELECT notice_seen AS n FROM devices WHERE device_id = ?', deviceId)[0]?.n ?? 0;
		// Left out in the query, not after it: a device that never shows them must still reach the notices past them.
		return this.sql
			.all<NoticeRow>(
				`SELECT ${NOTICE_COLUMNS} FROM notices WHERE person_id IN (?, ?) AND id > ? AND device_id != ?
				 AND (kind NOT IN (${PHONE_NOTICES.map(() => '?').join(', ')}) OR ? = 1) ORDER BY id LIMIT 50`,
				personId,
				agentNoticesOf(personId),
				seen,
				deviceId,
				...PHONE_NOTICES,
				this.showsPhoneNotices(deviceId) ? 1 : 0
			)
			.map((r) => this.notice(r));
	}

	/**
	 * @description Whether a device is sent the phone notices (`PHONE_NOTICES`): only a plugin from
	 *   `PHONE_LINK_PLUGIN`, by the build it reported at its last sign-in. An older one would show such a notice as its
	 *   recovery link having been used, and tell the person to shut out their own phone; it gets nothing instead. A
	 *   device reporting no build, or a development build, counts as older (`buildAtLeast`).
	 * @param deviceId - the device to tell
	 */
	showsPhoneNotices(deviceId: string): boolean {
		return buildAtLeast(this.device(deviceId)?.build, PHONE_LINK_PLUGIN);
	}

	private notice(r: NoticeRow): PersonNotice {
		const kind = r.kind === 'device-joined' || r.kind === 'phone-link' || r.kind === 'step-up-key' || r.kind === 'agent-made' ? r.kind : 'recovery-used';
		const n: PersonNotice = { id: r.id, kind, deviceId: r.device_id, deviceName: r.device_name, at: r.at };
		if (r.by_person) n.by = this.person(r.by_person)?.name ?? '';
		if (kind === 'phone-link' && (r.link === 'device' || r.link === 'person')) n.link = r.link;
		if (kind === 'agent-made' && r.link) n.agent = this.agents.shownAs(r.link).name;
		return n;
	}

	/**
	 * @description Records something a phone (a widget key) did that its person's other devices are told of
	 *   (`notices` leaves out the phone itself), so a leaked phone key can't do it unnoticed: it made a join link for
	 *   a full device or a new person ('phone-link'), or registered its step-up key long after it was paired
	 *   ('step-up-key'). The caller tells the connected ones (see `lastNotice`).
	 * @param personId - the phone's person
	 * @param deviceId - the phone, whose name the notice shows
	 * @param notice - what it did: a link with the kind of link, or its step-up key
	 */
	notePhone(personId: string, deviceId: string, notice: { kind: 'phone-link'; link: 'device' | 'person' } | { kind: 'step-up-key' }): void {
		this.sql.run(
			'INSERT INTO notices (person_id, kind, device_id, device_name, at, link) VALUES (?, ?, ?, ?, ?, ?)',
			personId,
			notice.kind,
			deviceId,
			this.device(deviceId)?.name ?? '',
			this.now(),
			notice.kind === 'phone-link' ? notice.link : null
		);
	}

	/** Records that a device of a person's made a workspace: whoever holds its key gets part of what they see (`notePhone`). */
	noteAgent(personId: string, deviceId: string, agentId: string): void {
		this.sql.run(
			"INSERT INTO notices (person_id, kind, device_id, device_name, at, link) VALUES (?, 'agent-made', ?, ?, ?, ?)",
			agentNoticesOf(personId),
			deviceId,
			this.device(deviceId)?.name ?? '',
			this.now(),
			agentId
		);
	}

	/** This device has shown the notices up to `id`. */
	seeNotices(deviceId: string, id: number): void {
		this.sql.run('UPDATE devices SET notice_seen = MAX(notice_seen, ?) WHERE device_id = ?', id, deviceId);
	}

	/** The newest notice of a person (to tell their connected devices). */
	lastNotice(personId: string): PersonNotice | null {
		const r = this.sql.all<NoticeRow>(
			`SELECT ${NOTICE_COLUMNS} FROM notices WHERE person_id IN (?, ?) ORDER BY id DESC LIMIT 1`,
			personId,
			agentNoticesOf(personId)
		)[0];
		return r ? this.notice(r) : null;
	}

	cancelRecovery(reader: Reader): void {
		this.sql.run("DELETE FROM invites WHERE kind = 'recovery' AND person_id = ?", reader.person);
	}

	/**
	 * Uses an invite: a new person, or another device of an existing one. Each invite works once. `recoveryHash`
	 * is the code's SHA-256, for a recovery link (whose code itself isn't kept). `phone`: the companion app is
	 * joining with a 'person' or 'device' code (see `ClaimRequest.phone`); refused for any other kind.
	 */
	claim(code: string, personName: string | undefined, deviceName: string, publicKey: string, recoveryHash?: string, phone = false): Joined {
		return this.sql.tx(() => {
			const found = this.findInvite(code, recoveryHash);
			const invite = found?.invite;
			if (found) code = found.code;
			if (!invite || invite.used || invite.expires < this.now()) throw new SyncError('invite-used');
			// A removed person's links die with them (`remove` deletes them; this covers any made in between).
			if (invite.kind !== 'recovery' && this.person(invite.created_by)?.removed) throw new SyncError('invite-used');
			// Checked before the code is used up, so a wrong client doesn't spend it.
			if (phone && invite.kind !== 'person' && invite.kind !== 'device') throw new SyncError('bad-request');
			this.sql.run('UPDATE invites SET used = 1 WHERE code = ?', code);
			let personId = invite.person_id;
			if (invite.kind === 'person') {
				if (!personName) throw new SyncError('bad-request');
				personId = this.addPerson(personName, !!invite.admin);
			} else if (!personId || this.person(personId)?.removed) throw new SyncError('invite-used');
			const deviceId = this.addDevice(personId!, deviceName, publicKey);
			// Kept for `claimedBefore`. Not for the phone app: its answer carried a fresh one-time `vaultCode`, which a
			// repeat couldn't give back.
			if (!phone) this.sql.run('UPDATE invites SET used_by = ? WHERE code = ?', deviceId, code);
			// The person's other devices are told, so a leaked link can't be used unnoticed: a recovery link, or a
			// link someone else (an admin) made for them, which lets that someone read what the person can.
			const madeByOther = invite.kind !== 'person' && invite.kind !== 'recovery' && invite.created_by !== personId;
			if (invite.kind === 'recovery' || madeByOther)
				this.sql.run(
					'INSERT INTO notices (person_id, kind, device_id, device_name, at, by_person) VALUES (?, ?, ?, ?, ?, ?)',
					personId,
					invite.kind === 'recovery' ? 'recovery-used' : 'device-joined',
					deviceId,
					deviceName,
					this.now(),
					madeByOther ? invite.created_by : null
				);
			const name = this.person(personId!)!.name;
			if (invite.kind === 'widget') {
				this.sql.run("UPDATE devices SET kind = 'widget', folders = ? WHERE device_id = ?", ROLLBACK_FOLDERS, deviceId);
				return { personId: personId!, deviceId, personName: name };
			}
			if (phone) {
				// The companion app joined with a join link: a limited key, and a code for the phone's own vault.
				// That code counts as made by whoever made this link (so the vault's joining tells the person again,
				// if it was someone else), and lasts as long as any device invite from now.
				this.sql.run("UPDATE devices SET kind = 'widget', folders = ? WHERE device_id = ?", ROLLBACK_FOLDERS, deviceId);
				const vaultCode = randomId(18);
				this.sql.run(
					"INSERT INTO invites (code, kind, person_id, admin, created_by, expires, created, vault_name) VALUES (?, 'device', ?, 0, ?, ?, ?, ?)",
					vaultCode,
					personId,
					invite.kind === 'person' ? personId : invite.created_by,
					this.now() + LIMITS.inviteMs,
					this.now(),
					invite.vault_name
				);
				return { personId: personId!, deviceId, personName: name, vaultCode };
			}
			return { personId: personId!, deviceId, personName: name };
		});
	}

	/** Whether a code is one that can still be claimed. */
	canClaim(code: string, recoveryHash?: string): boolean {
		const invite = this.findInvite(code, recoveryHash)?.invite;
		return !!invite && !invite.used && invite.expires >= this.now();
	}

	/**
	 * @description The answer an invite already gave, when the same device claims it again: the setup program
	 *   retrying a claim whose answer it never got back. Only for the device the invite made (`invites.used_by`),
	 *   while it isn't removed, and only to the holder of that device's public key, so the ids go to nobody else;
	 *   they are no use without the private key anyway (a session needs its signature). Never for the phone app.
	 *   An invite past its expiry still answers: it was used in time.
	 * @param code - the code as sent (a recovery link is found by `recoveryHash`, as in `claim`)
	 * @param publicKey - the claiming device's key, exactly as sent the first time
	 * @param recoveryHash - the code's SHA-256 hex, for a recovery link
	 * @param phone - the request came from the phone app (`ClaimRequest.phone`): never a repeat
	 * @returns the first claim's `{personId, deviceId, personName}`, or null when this isn't the same device
	 *   claiming again; `claim` then answers as it always did
	 */
	claimedBefore(code: string, publicKey: string, recoveryHash?: string, phone = false): Joined | null {
		if (phone) return null;
		// `used_by` is written only as the invite is used up, and removing a person revokes their devices in the same
		// call, so these two checks cover a used invite and a removed person too.
		const usedBy = this.findInvite(code, recoveryHash)?.invite.used_by;
		if (!usedBy) return null;
		const device = this.sql.all<{ person_id: string }>(
			'SELECT person_id FROM devices WHERE device_id = ? AND public_key = ? AND revoked = 0',
			usedBy,
			publicKey
		)[0];
		if (!device) return null;
		return { personId: device.person_id, deviceId: usedBy, personName: this.person(device.person_id)!.name };
	}

	/**
	 * The invite a claim names, and the key it's stored under. A recovery row is found only by its hash (stored as
	 * `RECOVERY + hash`): knowing the stored key alone gets nobody in.
	 */
	private findInvite(code: string, recoveryHash?: string): { invite: InviteRow; code: string } | null {
		const columns = 'kind, person_id, admin, expires, used, created_by, vault_name, used_by';
		const plain = this.sql.all<InviteRow>(`SELECT ${columns} FROM invites WHERE code = ? AND kind != 'recovery'`, code)[0];
		if (plain) return { invite: plain, code };
		if (!recoveryHash || !/^[0-9a-f]{64}$/.test(recoveryHash)) return null;
		const key = RECOVERY + recoveryHash;
		const recovery = this.sql.all<InviteRow>(`SELECT ${columns} FROM invites WHERE code = ? AND kind = 'recovery'`, key)[0];
		return recovery ? { invite: recovery, code: key } : null;
	}

	/**
	 * A widget app's limited key: only its subscriptions, its push token and widget commands. What those read and
	 * change is whatever its person may (sharing decides, as for any device); the limit is on the calls.
	 */
	limited(deviceId: string): boolean {
		return this.sql.all<{ kind: string }>('SELECT kind FROM devices WHERE device_id = ?', deviceId)[0]?.kind === 'widget';
	}

	/** A device's registered step-up key (SPKI base64url, see `setStepUpKey`), or null when it has none. */
	stepUpKey(deviceId: string): string | null {
		return this.sql.all<{ key: string | null }>('SELECT step_up_key AS key FROM devices WHERE device_id = ?', deviceId)[0]?.key ?? null;
	}

	/**
	 * @description Registers a device's step-up key, once: the phone app's hardware-bound key that signs each of its
	 *   join links (http/step-up.ts). The same key again is answered as done, so a registration whose answer was lost
	 *   can simply be sent again.
	 * @param deviceId - the signed-in caller
	 * @param publicKey - the key as the Worker checked and wrote it (SPKI DER, base64url without padding)
	 * @returns true when the key was stored now; false for the same key sent again
	 * @throws SyncError('conflict') when the device has a different key: changing it would need the old key's
	 *   signature, which isn't built, or pairing the phone again
	 */
	setStepUpKey(deviceId: string, publicKey: string): boolean {
		const had = this.stepUpKey(deviceId);
		if (had === publicKey) return false;
		if (had !== null) throw new SyncError('conflict');
		this.sql.run('UPDATE devices SET step_up_key = ? WHERE device_id = ?', publicKey, deviceId);
		return true;
	}

	/**
	 * Records the `at` of a step-up a phone's invite was just accepted with: the next must be newer
	 * (phone-links.ts `checkPhoneInvite`). Written in the invite's own transaction, so a refused invite spends none.
	 */
	spendStepUp(deviceId: string, at: number): void {
		this.sql.run('UPDATE devices SET step_up_at = ? WHERE device_id = ?', at, deviceId);
	}

	/**
	 * Records how many live edits of a device (or an agent's machine) the server has, up to `n`; and reads that count.
	 * See the commit marker.
	 */
	applyMark(deviceId: string, n: number): void {
		const table = this.device(deviceId) ? 'devices' : 'agent_machines';
		// One said before writes nothing: a mark comes after every pause in typing.
		this.sql.run(`UPDATE ${table} SET applied_mark = ? WHERE device_id = ? AND applied_mark < ?`, n, deviceId, n);
	}

	appliedMark(deviceId: string): number {
		return (
			this.sql.all<{ m: number }>('SELECT applied_mark AS m FROM devices WHERE device_id = ? UNION ALL SELECT applied_mark FROM agent_machines WHERE device_id = ?', deviceId, deviceId)[0]?.m ?? 0
		);
	}

	device(deviceId: string): DeviceRow | null {
		return this.sql.all<DeviceRow>('SELECT * FROM devices WHERE device_id = ?', deviceId)[0] ?? null;
	}

	person(personId: string): PersonRow | null {
		return this.sql.all<PersonRow>('SELECT * FROM people WHERE person_id = ?', personId)[0] ?? null;
	}

	/**
	 * Every call from a device passes through here, so a removed device stops at once, token or not. An agent's machine
	 * too: it reads as its person, limited to its workspace (`Reader.agent`).
	 */
	authorize(principal: Principal): Reader {
		const device = this.device(principal.device);
		if (!device) {
			const agent = this.agents.reader(principal);
			if (agent) return agent;
		}
		if (!device || device.person_id !== principal.person) throw new SyncError('unauthorized');
		const person = this.person(device.person_id);
		if (device.revoked || !person || person.removed) throw new SyncError('revoked');
		return { person: person.person_id, admin: !!person.admin };
	}

	list(): { people: Person[]; devices: Device[] } {
		return {
			people: this.sql
				.all<PersonRow>('SELECT * FROM people ORDER BY created')
				.map((p) => {
					const person: Person = { personId: p.person_id, name: p.name, admin: !!p.admin, removed: !!p.removed };
					if (p.color) person.color = p.color;
					return person;
				}),
			devices: this.sql
				.all<DeviceRow>('SELECT * FROM devices ORDER BY created')
				.map((d) => {
					const device: Device = { deviceId: d.device_id, personId: d.person_id, name: d.name, revoked: !!d.revoked, kind: d.kind === 'widget' ? 'widget' : 'full' };
					if (d.last_seen) device.lastSeen = d.last_seen;
					if (d.build) device.build = d.build;
					return device;
				})
		};
	}

	/** `by`: the device that removed it (told to the removed device when it next tries to connect). */
	revokeDevice(reader: Reader, deviceId: string, by?: string): void {
		const device = this.device(deviceId);
		if (!device) throw new SyncError('not-found');
		if (device.person_id !== reader.person && !reader.admin) throw new SyncError('forbidden');
		this.sql.run('UPDATE devices SET revoked = 1, revoked_by = ?, revoked_at = ? WHERE device_id = ? AND revoked = 0', by ?? null, this.now(), deviceId);
	}

	/**
	 * For a removed device that proved it holds its key: when, by which device, and whether that device had joined
	 * with its person's recovery link (then the link may have leaked).
	 */
	removal(deviceId: string): { publicKey: string; at: number | null; by: string | null; byRecovery: boolean } | null {
		const d = this.sql.all<{ public_key: string; revoked: number; revoked_by: string | null; revoked_at: number | null; person_id: string }>(
			'SELECT public_key, revoked, revoked_by, revoked_at, person_id FROM devices WHERE device_id = ?',
			deviceId
		)[0];
		if (!d || !d.revoked) return null;
		const by = d.revoked_by ? this.device(d.revoked_by) : null;
		const byRecovery =
			!!d.revoked_by &&
			this.sql.all("SELECT 1 FROM notices WHERE person_id = ? AND kind = 'recovery-used' AND device_id = ?", d.person_id, d.revoked_by).length > 0;
		return { publicKey: d.public_key, at: d.revoked_at, by: by?.name ?? null, byRecovery };
	}

	/** Marks a person removed and revokes their devices. Their files are handed over by the caller. Returns their agents that are over by it. */
	remove(reader: Reader, personId: string): Over[] {
		if (!reader.admin) throw new SyncError('forbidden');
		if (personId === reader.person) throw new SyncError('forbidden');
		if (!this.person(personId)) throw new SyncError('not-found');
		this.sql.run('UPDATE people SET removed = 1 WHERE person_id = ?', personId);
		this.sql.run('UPDATE devices SET revoked = 1 WHERE person_id = ?', personId);
		const over = this.agents.endOf(personId);
		// Their unused links go too (a removed admin's links for others would otherwise still add devices).
		this.sql.run("DELETE FROM invites WHERE created_by = ? AND used = 0 AND kind != 'recovery'", personId);
		return over;
	}

	/** When somebody joined the vault. */
	joined(personId: string): number {
		return this.sql.all<{ created: number }>('SELECT created FROM people WHERE person_id = ?', personId)[0]?.created ?? 0;
	}

	others(personId: string): string[] {
		return this.sql
			.all<{ person_id: string }>('SELECT person_id FROM people WHERE removed = 0 AND person_id != ?', personId)
			.map((r) => r.person_id);
	}

	readerFor(personId: string): Reader | null {
		const p = this.person(personId);
		return p && !p.removed ? { person: p.person_id, admin: !!p.admin } : null;
	}

	private addPerson(name: string, admin: boolean): string {
		const id = randomId(9);
		this.sql.run('INSERT INTO people (person_id, name, admin, created) VALUES (?, ?, ?, ?)', id, name, admin ? 1 : 0, this.now());
		return id;
	}

	private addDevice(personId: string, name: string, publicKey: string): string {
		const id = randomId(9);
		// A new device starts after its person's notices so far: it isn't told about earlier recoveries as news.
		const seen = this.sql.all<{ n: number | null }>('SELECT MAX(id) AS n FROM notices WHERE person_id IN (?, ?)', personId, agentNoticesOf(personId))[0]?.n ?? 0;
		this.sql.run(
			'INSERT INTO devices (device_id, person_id, name, public_key, created, notice_seen) VALUES (?, ?, ?, ?, ?, ?)',
			id,
			personId,
			name,
			publicKey,
			this.now(),
			seen
		);
		return id;
	}
}
