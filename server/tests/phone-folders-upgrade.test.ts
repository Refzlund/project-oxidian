import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { SyncError, toBase64, type CommitOp, type Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import { VaultCore, WAKE_GAP_MS } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * Upgrading a server whose phones were paired with folders (before 0.1.36). Their subscriptions' stored answers were
 * worked out within those folders, and nothing works them out again by itself, so migration 24 drops them: the phone
 * is answered `not-found`, registers again (the app does), and then gets every file its person may see. It is woken
 * once so that happens at once; a full device's subscriptions are left as they are.
 */

/** A new note at `path`, as a device commits it. */
function noteOp(path: string, text: string): CommitOp {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	const op: CommitOp = { op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
	doc.destroy();
	return op;
}

/** The error code a call throws, or null when it doesn't. */
function codeOf(call: () => unknown): string | null {
	try {
		call();
		return null;
	} catch (e) {
		if (e instanceof SyncError) return e.code;
		throw e;
	}
}

const EVERY = { id: 'all', filter: 'file.name != ""' };
const pathsOf = (answer: { items: { path: string }[] }) => answer.items.map((i) => i.path).sort();

test('a phone paired with folders before the upgrade is refused its stale answer, woken, and registers to see everything', () => {
	const sql = bunSql();
	let now = 1_000_000;
	const wakes: string[] = [];
	const options = { conns: () => [], now: () => now, noteLogMs: 0, push: (device: string) => void wakes.push(device) };
	const before = new VaultCore(sql, options);
	const made = callCore(before, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	const laptop: Principal = { vault: 'home', person: made.value.personId, device: made.value.deviceId };
	// As a Worker from before 0.1.36 calls it, mid-deploy: folders in the fourth place, ignored.
	const code = callCore(before, 'invite', [laptop, 'widget', false, ['Calendar']]) as { ok: true; value: string };
	expect(code.ok).toBe(true);
	const joined = before.claim(code.value, undefined, 'Phone', 'BBBB', 'home');
	const phone: Principal = { vault: 'home', person: joined.personId, device: joined.deviceId };
	before.setPushToken(phone, 'token');
	const results = before.commit(laptop, [noteOp('Calendar/Gym.md', 'gym\n'), noteOp('Family/Mum.md', 'mum\n')]);
	const mum = (results[1] as { fileId: string }).fileId;
	before.subscribe(phone, EVERY);
	before.subscribe(laptop, EVERY);

	// The database as a server before 0.1.36 left it for a phone paired with Calendar only: its stored answer
	// without Family/, and migration 24 not run yet.
	sql.run('UPDATE devices SET folders = ? WHERE device_id = ?', '["Calendar"]', phone.device);
	sql.run('DELETE FROM sub_items WHERE device_id = ? AND file_id = ?', phone.device, mum);
	sql.run('DELETE FROM _migrations WHERE n = 24');
	// Premise: that stored answer is what the phone would keep getting.
	expect(pathsOf(before.subscription(phone, 'all'))).toEqual(['Calendar/Gym.md']);

	const after = new VaultCore(sql, options);
	expect(codeOf(() => after.subscription(phone, 'all'))).toBe('not-found');
	// A full device's subscriptions are its own business: untouched.
	expect(pathsOf(after.subscription(laptop, 'all'))).toEqual(['Calendar/Gym.md', 'Family/Mum.md']);
	// Woken once, past the gap since any earlier wake, so it registers now.
	wakes.length = 0;
	now += WAKE_GAP_MS;
	after.tick();
	expect(wakes).toEqual([phone.device]);
	after.tick();
	expect(wakes).toEqual([phone.device]);
	// Registered again: every file its person may see.
	expect(pathsOf(after.subscribe(phone, EVERY))).toEqual(['Calendar/Gym.md', 'Family/Mum.md']);
});

test('a phone key made now still stores the Calendar folder, for a server rolled back to before 0.1.36', () => {
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => [], noteLogMs: 0 });
	const made = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	const laptop: Principal = { vault: 'home', person: made.value.personId, device: made.value.deviceId };
	const folders = (device: string) => sql.all<{ folders: string | null }>('SELECT folders FROM devices WHERE device_id = ?', device)[0].folders;
	// Paired from Obsidian with a widget code (stored with Calendar too, for a code claimed after a rollback), and
	// joined from the app with a join link.
	const widgetCode = (callCore(core, 'invite', [laptop, 'widget']) as { ok: true; value: string }).value;
	expect(sql.all<{ folders: string | null }>('SELECT folders FROM invites WHERE code = ?', widgetCode)[0].folders).toBe('["Calendar"]');
	const widget = core.claim(widgetCode, undefined, 'Phone', 'BBBB', 'home');
	const joined = core.claim((callCore(core, 'invite', [laptop, 'device']) as { ok: true; value: string }).value, undefined, 'Tablet app', 'CCCC', 'home', undefined, true);
	expect([folders(widget.deviceId), folders(joined.deviceId)]).toEqual(['["Calendar"]', '["Calendar"]']);
	// A full device has none, as before.
	expect(folders(laptop.device)).toBeNull();
});
