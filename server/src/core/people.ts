import { LIMITS, randomId, SyncError, type Device, type Person, type PersonNotice, type Principal } from '@oxidian/protocol';
import type { Reader } from './access';
import type { Sql } from './sql';

interface PersonRow {
	person_id: string;
	name: string;
	admin: number;
	removed: number;
}
interface DeviceRow {
	device_id: string;
	person_id: string;
	name: string;
	public_key: string;
	revoked: number;
}

const RECOVERY = 'rh:';

export interface Joined {
	personId: string;
	deviceId: string;
	/** A widget key's folders (absent for a full device). */
	folders?: string[];
	/** The person's display name, so a paired phone can show who it is paired as (set by `claim`). */
	personName?: string;
}

/** The folder of the Calendars note: every widget key sees it, so the phone always reads the calendar's settings. */
export const CALENDAR_FOLDER = 'Calendar';

/** People, devices and invites. Signatures and tokens are checked in the Worker; this keeps the records. */
export class People {
	constructor(
		private readonly sql: Sql,
		private readonly now: () => number
	) {}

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

	invite(reader: Reader, kind: 'person' | 'device' | 'widget', admin = false, folders?: string[]): string {
		if (kind === 'person' && !reader.admin) throw new SyncError('forbidden');
		const scope = kind === 'widget' ? widgetFolders(folders) : null;
		if (kind === 'widget' && !scope) throw new SyncError('bad-request');
		const code = randomId(18);
		this.sql.run(
			'INSERT INTO invites (code, kind, person_id, admin, created_by, expires) VALUES (?, ?, ?, ?, ?, ?)',
			code,
			kind,
			kind === 'person' ? null : reader.person,
			admin && reader.admin ? 1 : 0,
			reader.person,
			this.now() + LIMITS.inviteMs
		);
		if (scope) this.sql.run('UPDATE invites SET folders = ? WHERE code = ?', JSON.stringify(scope), code);
		return code;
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
		return this.sql
			.all<{ id: number; kind: string; device_id: string; device_name: string; at: number }>(
				'SELECT id, kind, device_id, device_name, at FROM notices WHERE person_id = ? AND id > ? AND device_id != ? ORDER BY id LIMIT 50',
				personId,
				seen,
				deviceId
			)
			.map((r) => ({ id: r.id, kind: 'recovery-used' as const, deviceId: r.device_id, deviceName: r.device_name, at: r.at }));
	}

	/** This device has shown the notices up to `id`. */
	seeNotices(deviceId: string, id: number): void {
		this.sql.run('UPDATE devices SET notice_seen = MAX(notice_seen, ?) WHERE device_id = ?', id, deviceId);
	}

	/** The newest notice of a person (to tell their connected devices). */
	lastNotice(personId: string): PersonNotice | null {
		const r = this.sql.all<{ id: number; device_id: string; device_name: string; at: number }>(
			'SELECT id, device_id, device_name, at FROM notices WHERE person_id = ? ORDER BY id DESC LIMIT 1',
			personId
		)[0];
		return r ? { id: r.id, kind: 'recovery-used', deviceId: r.device_id, deviceName: r.device_name, at: r.at } : null;
	}

	cancelRecovery(reader: Reader): void {
		this.sql.run("DELETE FROM invites WHERE kind = 'recovery' AND person_id = ?", reader.person);
	}

	/**
	 * Uses an invite: a new person, or another device of an existing one. Each invite works once. `recoveryHash`
	 * is the code's SHA-256, for a recovery link (whose code itself isn't kept).
	 */
	claim(code: string, personName: string | undefined, deviceName: string, publicKey: string, recoveryHash?: string): Joined {
		return this.sql.tx(() => {
			type Row = { kind: string; person_id: string | null; admin: number; expires: number; used: number; folders: string | null };
			// A recovery row is found only by its hash: knowing the stored key alone gets nobody in.
			const invite =
				this.sql.all<Row>("SELECT kind, person_id, admin, expires, used, folders FROM invites WHERE code = ? AND kind != 'recovery'", code)[0] ??
				(recoveryHash && /^[0-9a-f]{64}$/.test(recoveryHash)
					? this.sql.all<Row>("SELECT kind, person_id, admin, expires, used, folders FROM invites WHERE code = ? AND kind = 'recovery'", RECOVERY + recoveryHash)[0]
					: undefined);
			if (invite?.kind === 'recovery') code = RECOVERY + recoveryHash;
			if (!invite || invite.used || invite.expires < this.now()) throw new SyncError('invite-used');
			this.sql.run('UPDATE invites SET used = 1 WHERE code = ?', code);
			let personId = invite.person_id;
			if (invite.kind === 'person') {
				if (!personName) throw new SyncError('bad-request');
				personId = this.addPerson(personName, !!invite.admin);
			} else if (!personId || this.person(personId)?.removed) throw new SyncError('invite-used');
			const deviceId = this.addDevice(personId!, deviceName, publicKey);
			// The person's other devices are told, so a leaked link can't be used unnoticed.
			if (invite.kind === 'recovery')
				this.sql.run(
					"INSERT INTO notices (person_id, kind, device_id, device_name, at) VALUES (?, 'recovery-used', ?, ?, ?)",
					personId,
					deviceId,
					deviceName,
					this.now()
				);
			const name = this.person(personId!)!.name;
			if (invite.kind === 'widget') {
				this.sql.run("UPDATE devices SET kind = 'widget', folders = ? WHERE device_id = ?", invite.folders, deviceId);
				return { personId: personId!, deviceId, folders: this.folders(deviceId) ?? [], personName: name };
			}
			return { personId: personId!, deviceId, personName: name };
		});
	}

	/** A widget key's folders, or null for a full device (which sees whatever its person may). */
	folders(deviceId: string): string[] | null {
		const raw = this.sql.all<{ kind: string; folders: string | null }>('SELECT kind, folders FROM devices WHERE device_id = ?', deviceId)[0];
		if (!raw || raw.kind !== 'widget') return null;
		// A widget key without folders (none can be paired so now) sees nothing.
		return raw.folders ? (JSON.parse(raw.folders) as string[]) : [];
	}

	/**
	 * @description Changes which folders a widget key sees (`Calendar` always among them).
	 * @param reader - the caller: the key's own person, or an admin
	 * @param deviceId - the widget key
	 * @param folders - the folders chosen
	 * @returns the folders as stored
	 * @throws not-found for no such (or a removed) device; bad-request for a full device or unusable folders;
	 *   forbidden for someone else's key when not an admin
	 */
	setFolders(reader: Reader, deviceId: string, folders: string[]): string[] {
		const device = this.device(deviceId);
		if (!device || device.revoked) throw new SyncError('not-found');
		if (device.person_id !== reader.person && !reader.admin) throw new SyncError('forbidden');
		if (!this.limited(deviceId)) throw new SyncError('bad-request');
		const scope = widgetFolders(folders);
		if (!scope) throw new SyncError('bad-request');
		this.sql.run('UPDATE devices SET folders = ? WHERE device_id = ?', JSON.stringify(scope), deviceId);
		return scope;
	}

	/** A widget app's limited key: only its subscriptions, its push token and widget commands. */
	limited(deviceId: string): boolean {
		return this.sql.all<{ kind: string }>('SELECT kind FROM devices WHERE device_id = ?', deviceId)[0]?.kind === 'widget';
	}

	device(deviceId: string): DeviceRow | null {
		return this.sql.all<DeviceRow>('SELECT * FROM devices WHERE device_id = ?', deviceId)[0] ?? null;
	}

	person(personId: string): PersonRow | null {
		return this.sql.all<PersonRow>('SELECT * FROM people WHERE person_id = ?', personId)[0] ?? null;
	}

	/** Every call from a device passes through here, so a removed device stops at once, token or not. */
	authorize(principal: Principal): Reader {
		const device = this.device(principal.device);
		if (!device || device.person_id !== principal.person) throw new SyncError('unauthorized');
		const person = this.person(device.person_id);
		if (device.revoked || !person || person.removed) throw new SyncError('revoked');
		return { person: person.person_id, admin: !!person.admin };
	}

	list(): { people: Person[]; devices: Device[] } {
		return {
			people: this.sql
				.all<PersonRow>('SELECT * FROM people ORDER BY created')
				.map((p) => ({ personId: p.person_id, name: p.name, admin: !!p.admin, removed: !!p.removed })),
			devices: this.sql
				.all<DeviceRow>('SELECT * FROM devices ORDER BY created')
				.map((d) => {
					const folders = this.folders(d.device_id);
					const device: Device = { deviceId: d.device_id, personId: d.person_id, name: d.name, revoked: !!d.revoked, kind: folders ? 'widget' : 'full' };
					if (folders) device.folders = folders;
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

	/** Marks a person removed and revokes their devices. Their files are handed over by the caller. */
	remove(reader: Reader, personId: string): void {
		if (!reader.admin) throw new SyncError('forbidden');
		if (personId === reader.person) throw new SyncError('forbidden');
		if (!this.person(personId)) throw new SyncError('not-found');
		this.sql.run('UPDATE people SET removed = 1 WHERE person_id = ?', personId);
		this.sql.run('UPDATE devices SET revoked = 1 WHERE person_id = ?', personId);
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
		const seen = this.sql.all<{ n: number | null }>('SELECT MAX(id) AS n FROM notices WHERE person_id = ?', personId)[0]?.n ?? 0;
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

/**
 * Folders as stored for a widget key: `Calendar` first (the Calendars note is always the phone's), then the
 * chosen ones; no leading or trailing slashes, no hidden or parent folders. Null when none were chosen or one
 * can't be used.
 */
function widgetFolders(folders: string[] | undefined): string[] | null {
	if (!folders?.length) return null;
	const clean = folders.map((f) => f.trim().replace(/^\/+|\/+$/g, ''));
	if (clean.some((f) => !f || f.split('/').some((p) => !p || p.startsWith('.')))) return null;
	const all = [CALENDAR_FOLDER, ...clean];
	return all.filter((f, i) => all.findIndex((g) => g.toLowerCase() === f.toLowerCase()) === i);
}

/** Whether a path is inside one of a widget's folders. */
export const inFolders = (path: string, folders: string[]): boolean =>
	folders.some((f) => path.toLowerCase().startsWith(f.toLowerCase() + '/'));
