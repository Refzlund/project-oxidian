import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { LIMITS, toBase64, type CommitOp, type PersonNotice, type Principal } from '@oxidian/protocol';
import { callCore, type RpcReply } from '../src/core/rpc';
import { foldersCovered, normalFolder, QUIET_STEP_UP_KEY_MS } from '../src/core/phone-links';
import { VaultCore, type Conn } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * A phone's join links, in the vault alone (the Worker's step-up signature check is e2e-install-vault.test.ts):
 * a phone's invite needs the step-up the Worker vouches for, `People.invite`'s rules hold for it as for anyone, a
 * phone's `widget` invite names only folders within its own, a device or person link it makes is told to its
 * person's other devices, its step-up key is set once, and the presync reads answer only for an unused device code
 * of the phone's own person's, without using it up. Every call goes through `callCore`, so the WIDGET list is
 * graded too.
 */

/** A new note at `path`, as a device commits it. */
function noteOp(path: string, text: string): CommitOp {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	const op: CommitOp = { op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
	doc.destroy();
	return op;
}

/** A call's value; fails the test with the call's error code when it was refused. */
function ok<T = unknown>(reply: RpcReply): T {
	if (!reply.ok) throw new Error(`refused: ${reply.code}`);
	return reply.value as T;
}

/** A refused call's error code, or 'ok' when it went through. */
const codeOf = (reply: RpcReply): string => (reply.ok ? 'ok' : reply.code);

/** A connection that keeps what it was sent, for a device listening on its socket. */
function listening(principal: Principal): Conn & { got: unknown[] } {
	const got: unknown[] = [];
	return { principal, open: new Set(), got, send: (data) => void got.push(JSON.parse(String(data))), close: () => {}, save: () => {} };
}

/**
 * A vault with Arthur (an admin, on a laptop and a phone) and Basia (not an admin, on a laptop and a phone), a
 * clock the test moves, and the connections `conns` holds.
 */
function vault() {
	const clock = { now: 1_000_000 };
	const conns: Conn[] = [];
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => conns, now: () => clock.now, noteLogMs: 0 });
	const call = (method: string, ...args: unknown[]) => callCore(core, method, args);
	const made = ok<{ personId: string; deviceId: string }>(call('setup', 'Arthur', 'Laptop', 'AAAA', 'home'));
	const laptop: Principal = { vault: 'home', person: made.personId, device: made.deviceId };
	/** A device that joined with `code`, as `name`. */
	const join = (code: string, name: string, personName?: string): Principal => {
		const joined = core.claim(code, personName, name, 'K' + name, 'home');
		return { vault: 'home', person: joined.personId, device: joined.deviceId };
	};
	const phone = join(ok<string>(call('invite', laptop, 'widget')), "Arthur's phone");
	const basia = join(ok<string>(call('invite', laptop, 'person')), "Basia's laptop", 'Basia');
	const basiaPhone = join(ok<string>(call('invite', basia, 'widget')), "Basia's phone");
	let steps = 0;
	/** The `at` of a new step-up the Worker vouched for, newer than every one before. */
	const step = () => ++steps;
	/** `invite`'s arguments after `admin` (folders, person, vault name), with a new step-up. */
	const stepped = () => [undefined, undefined, undefined, step()] as const;
	return { sql, core, call, clock, conns, laptop, phone, basia, basiaPhone, join, step, stepped };
}

test('folders are compared without slashes around them and letter case, and a folder covers what is inside it', () => {
	expect(normalFolder('/Calendar/Work/')).toBe('calendar/work');
	expect(normalFolder('//')).toBe('');
	expect(foldersCovered(['Calendar'], ['calendar', '/CALENDAR/', 'Calendar/Work', 'calendar/work/deep/'])).toBe(true);
	expect(foldersCovered(['/Calendar/Work/'], ['calendar/work/x'])).toBe(true);
	// A parent isn't covered by its child, nor a folder whose name merely starts the same.
	expect(foldersCovered(['Calendar/Work'], ['Calendar'])).toBe(false);
	expect(foldersCovered(['Calendar'], ['Calendars'])).toBe(false);
	// Every asked folder must be covered; none asked always is, even with nothing of its own.
	expect(foldersCovered(['Calendar'], ['Calendar', 'Lists'])).toBe(false);
	expect(foldersCovered(['Calendar', 'Lists'], ['lists/Shopping', 'calendar'])).toBe(true);
	expect(foldersCovered([], [])).toBe(true);
	expect(foldersCovered([], ['Calendar'])).toBe(false);
	// The root covers everything; a folder that climbs or has empty parts is never inside another.
	expect(foldersCovered(['/'], ['Anything/at/all'])).toBe(true);
	expect(foldersCovered(['Calendar'], ['Calendar/../Lists'])).toBe(false);
	expect(foldersCovered(['Calendar'], ['Calendar//Work'])).toBe(false);
	expect(foldersCovered(['Calendar'], ['Calendar/./Work'])).toBe(false);
	expect(foldersCovered(['Calendar/..'], ['Lists'])).toBe(false);
});

test("a phone's invite needs the step-up the Worker vouches for; a full device's doesn't", () => {
	const { call, laptop, phone, step } = vault();
	expect(codeOf(call('invite', phone, 'device'))).toBe('forbidden');
	expect(codeOf(call('invite', phone, 'device', false, undefined, undefined, undefined, false))).toBe('forbidden');
	// Only an `at` counts: an older Worker's missing argument, `true` or text is no step-up.
	expect(codeOf(call('invite', phone, 'device', false, undefined, undefined, undefined, true))).toBe('forbidden');
	expect(codeOf(call('invite', phone, 'device', false, undefined, undefined, undefined, '5'))).toBe('forbidden');
	expect(codeOf(call('invite', phone, 'device', false, undefined, undefined, undefined, step()))).toBe('ok');
	expect(codeOf(call('invite', laptop, 'device'))).toBe('ok');
	// The preview before a person invite is an admin's, from a phone too.
	expect(codeOf(call('invitePreview', phone))).toBe('ok');
});

test("People.invite's rules hold for a phone as for any device", () => {
	const { core, call, laptop, phone, basia, basiaPhone, join, step, stepped } = vault();
	// Basia isn't an admin: no person invites, and no device for someone else, from her phone either.
	expect(codeOf(call('invite', basiaPhone, 'person', false, ...stepped()))).toBe('forbidden');
	expect(codeOf(call('invite', basiaPhone, 'device', false, undefined, laptop.person, undefined, step()))).toBe('forbidden');
	expect(codeOf(call('invite', basiaPhone, 'device', false, ...stepped()))).toBe('ok');
	// Arthur is: a person invite from his phone, admin honoured, and a device for Basia.
	const carl = join(ok<string>(call('invite', phone, 'person', true, ...stepped())), "Carl's laptop", 'Carl');
	expect(core.people.person(carl.person)?.admin).toBe(1);
	const forBasia = join(ok<string>(call('invite', phone, 'device', false, undefined, basia.person, undefined, step())), "Basia's tablet");
	expect(forBasia.person).toBe(basia.person);
});

test("a phone's widget invite names only folders within its own, and refused invites leave no code", () => {
	const { sql, call, laptop, phone, step } = vault();
	const widget =(folders: unknown) => codeOf(call('invite', phone, 'widget', false, folders, undefined, undefined, step()));
	// A phone paired since 0.1.36 holds ["Calendar"] (`ROLLBACK_FOLDERS`).
	expect(widget(undefined)).toBe('ok');
	expect(widget(['/calendar/Work/'])).toBe('ok');
	expect(widget(['Lists'])).toBe('forbidden');
	expect(widget(['Calendar', 'Lists'])).toBe('forbidden');
	expect(widget(['Calendar/../Lists'])).toBe('forbidden');
	// A phone paired with other folders before 0.1.36, and one from before folders were stored (it holds none).
	sql.run('UPDATE devices SET folders = ? WHERE device_id = ?', '["Lists/Shopping", "Work"]', phone.device);
	expect(widget(['lists/shopping/Weekly', 'WORK'])).toBe('ok');
	expect(widget(['Lists'])).toBe('forbidden');
	sql.run('UPDATE devices SET folders = NULL WHERE device_id = ?', phone.device);
	expect(widget(['Calendar'])).toBe('forbidden');
	expect(widget(undefined)).toBe('ok');
	// A full device's folders are ignored, as from Obsidian before 0.1.36.
	expect(codeOf(call('invite', laptop, 'widget', false, ['Anything']))).toBe('ok');
	// Only the codes that went through exist: the phone's four and the laptop's one.
	expect(ok<unknown[]>(call('openInvites', laptop)).filter((i) => (i as { kind: string }).kind === 'widget')).toHaveLength(5);
});

test("a device or person link a phone makes is told to its person's other devices, at once to those connected", () => {
	const { core, call, conns, laptop, phone, basia, basiaPhone, stepped } = vault();
	// Builds as each device reported them at sign-in: only plugins from 0.6.2 show a phone's link as itself.
	ok(call('signedIn', laptop.device, '0.6.2'));
	ok(call('signedIn', basia.device, '0.7.0'));
	const arthurs = listening(laptop);
	const basias = listening(basia);
	conns.push(arthurs, basias);

	ok(call('invite', phone, 'device', false, ...stepped()));
	const notices = () => ok<PersonNotice[]>(call('notices', laptop));
	expect(notices()).toEqual([{ id: expect.any(Number), kind: 'phone-link', deviceId: phone.device, deviceName: "Arthur's phone", at: 1_000_000, link: 'device' }]);
	expect(arthurs.got).toEqual([{ t: 'notice', notice: notices()[0] }]);
	ok(call('invite', phone, 'person', false, ...stepped()));
	expect(notices().map((n) => n.link)).toEqual(['device', 'person']);
	expect(arthurs.got).toHaveLength(2);

	// A phone pairing another phone, a full device's link, and a refused phone link tell nobody.
	ok(call('invite', phone, 'widget', false, ...stepped()));
	ok(call('invite', laptop, 'device'));
	expect(codeOf(call('invite', phone, 'device'))).toBe('forbidden');
	expect(notices()).toHaveLength(2);
	expect(arthurs.got).toHaveLength(2);
	// Another person's devices aren't told; their own phone's link is theirs.
	expect(ok<unknown[]>(call('notices', basia))).toEqual([]);
	expect(basias.got).toEqual([]);
	ok(call('invite', basiaPhone, 'device', false, ...stepped()));
	expect(ok<{ deviceName: string }[]>(call('notices', basia)).map((n) => n.deviceName)).toEqual(["Basia's phone"]);
	// The phone that made the link isn't told of it (a full device of the same person would have no own row either).
	expect(core.people.notices(laptop.person, phone.device)).toEqual([]);
});

test("a phone's link is held back from a plugin before 0.6.2, which would show it as a recovery link used", () => {
	const { core, call, conns, laptop, phone, join, stepped } = vault();
	const pc = join(ok<string>(call('invite', laptop, 'device')), 'Old PC');
	const tablet = join(ok<string>(call('invite', laptop, 'device')), 'Tablet');
	ok(call('signedIn', laptop.device, '0.6.2'));
	ok(call('signedIn', pc.device, '0.6.1'));
	// The tablet never reported a build (a plugin from before builds were reported).
	const [new_, old, none] = [listening(laptop), listening(pc), listening(tablet)];
	conns.push(new_, old, none);

	ok(call('invite', phone, 'device', false, ...stepped()));
	const kinds = (who: Principal) => ok<PersonNotice[]>(call('notices', who)).map((n) => n.kind);
	expect(kinds(laptop)).toEqual(['phone-link']);
	expect(new_.got).toHaveLength(1);
	expect(kinds(pc)).toEqual([]);
	expect(kinds(tablet)).toEqual([]);
	expect([...old.got, ...none.got]).toEqual([]);

	// Other notices still reach the old PC, past the phone-link it never gets: Arthur joins with his recovery link.
	ok(call('setRecovery', laptop, 'a'.repeat(64)));
	core.claim('x', undefined, 'Recovered laptop', 'KR', 'home', 'a'.repeat(64));
	expect(kinds(pc)).toEqual(['recovery-used']);
	// Once the PC's plugin reports 0.6.2, it gets the phone-link notices it hasn't marked seen.
	ok(call('signedIn', pc.device, '0.6.2'));
	expect(kinds(pc)).toEqual(['phone-link', 'recovery-used']);
});

test('each step-up works once: the same `at` again or an older one is refused, and a refused invite spends none', () => {
	const { call, phone, basiaPhone } = vault();
	const invite = (who: Principal, kind: string, at: number) => codeOf(call('invite', who, kind, false, undefined, undefined, undefined, at));
	expect(invite(phone, 'device', 1_000)).toBe('ok');
	expect(invite(phone, 'device', 1_000)).toBe('forbidden');
	expect(invite(phone, 'person', 1_000)).toBe('forbidden');
	expect(invite(phone, 'device', 999)).toBe('forbidden');
	expect(invite(phone, 'device', 1_001)).toBe('ok');
	// Each phone keeps its own: Basia's may use an `at` Arthur's phone used.
	expect(invite(basiaPhone, 'device', 1_001)).toBe('ok');
	// An invite refused for another reason (Basia may not invite a person) leaves her last `at` as it was.
	expect(invite(basiaPhone, 'person', 1_002)).toBe('forbidden');
	expect(invite(basiaPhone, 'device', 1_002)).toBe('ok');
});

test('a step-up key registered more than 10 minutes after its phone joined is told to the other devices; sooner, it is not', () => {
	const { call, clock, conns, laptop, basia, join } = vault();
	const pc = join(ok<string>(call('invite', laptop, 'device')), 'Old PC');
	ok(call('signedIn', laptop.device, '0.6.2'));
	ok(call('signedIn', pc.device, '0.6.1'));
	const [arthurs, old] = [listening(laptop), listening(pc)];
	conns.push(arthurs, old);
	const kinds = (who: Principal) => ok<PersonNotice[]>(call('notices', who)).map((n) => n.kind);

	// Right after pairing is the normal case, up to exactly 10 minutes: nobody is told.
	const soon = join(ok<string>(call('invite', laptop, 'widget')), 'New phone');
	clock.now += QUIET_STEP_UP_KEY_MS;
	ok(call('setStepUpKey', soon, 'KEY-SOON'));
	expect(kinds(laptop)).toEqual([]);
	expect(arthurs.got).toEqual([]);

	// A millisecond later it is told, with the phone's name, and only to plugins from 0.6.2.
	const late = join(ok<string>(call('invite', laptop, 'widget')), 'Late phone');
	clock.now += QUIET_STEP_UP_KEY_MS + 1;
	ok(call('setStepUpKey', late, 'KEY-LATE'));
	const told: PersonNotice = { id: expect.any(Number), kind: 'step-up-key', deviceId: late.device, deviceName: 'Late phone', at: clock.now };
	expect(ok<PersonNotice[]>(call('notices', laptop))).toEqual([told]);
	expect(arthurs.got).toEqual([{ t: 'notice', notice: told }]);
	expect(kinds(pc)).toEqual([]);
	expect(old.got).toEqual([]);
	// The same key again stores nothing new and tells nobody again; another person's devices are never told.
	ok(call('setStepUpKey', late, 'KEY-LATE'));
	expect(kinds(laptop)).toEqual(['step-up-key']);
	expect(kinds(basia)).toEqual([]);
});

test('a step-up key is registered once, by a phone only; the same key again is answered as done, another is refused', () => {
	const { call, laptop, phone, basiaPhone } = vault();
	// A full device has no use for one (its invites need none), and the late notice calls the device "your phone".
	expect(codeOf(call('setStepUpKey', laptop, 'KEY-L'))).toBe('forbidden');
	expect(ok(call('stepUpKey', laptop))).toBeNull();
	expect(ok(call('stepUpKey', phone))).toBeNull();
	expect(codeOf(call('setStepUpKey', phone, 'KEY-A'))).toBe('ok');
	expect(codeOf(call('setStepUpKey', phone, 'KEY-A'))).toBe('ok');
	expect(codeOf(call('setStepUpKey', phone, 'KEY-B'))).toBe('conflict');
	expect(ok(call('stepUpKey', phone))).toBe('KEY-A');
	// Each device has its own.
	expect(ok(call('stepUpKey', basiaPhone))).toBeNull();
	expect(codeOf(call('setStepUpKey', basiaPhone, 'KEY-B'))).toBe('ok');
});

test('presync reads as the phone would read as a full device, only with an unused device code of its own person, and never uses it up', () => {
	const { sql, core, call, clock, laptop, phone, basia, basiaPhone, join, stepped } = vault();
	core.commit(laptop, [noteOp('Notes/a.md', 'hello\n')]);
	const fileId = core.snapshot(laptop).files.find((f) => f.path === 'Notes/a.md')!.fileId;
	const code = ok<string>(call('invite', phone, 'device', false, ...stepped()));
	const presync = (who: Principal, c: string) => codeOf(call('presyncSnapshot', who, c));

	expect(ok(call('presyncSnapshot', phone, code))).toEqual(core.snapshot(laptop));
	expect(ok(call('presyncNoteTexts', phone, code, [fileId, 'nope']))).toEqual(core.noteTexts(laptop, [fileId, 'nope']));
	// A full device reads through the ordinary routes; another person's phone can't use Arthur's code.
	expect(presync(laptop, code)).toBe('forbidden');
	expect(presync(basiaPhone, code)).toBe('invite-used');
	// Not a device code, or no code at all.
	expect(presync(phone, ok<string>(call('invite', phone, 'widget', false, ...stepped())))).toBe('invite-used');
	expect(presync(phone, ok<string>(call('invite', phone, 'person', false, ...stepped())))).toBe('invite-used');
	expect(presync(phone, 'no-such-code')).toBe('invite-used');

	// Still unused after every read above: the vault's Obsidian joins with it, and then it's spent for presync too.
	expect(core.peekInvite(code)).not.toBeNull();
	const obsidian = join(code, 'Phone vault');
	expect(obsidian.person).toBe(phone.person);
	expect(presync(phone, code)).toBe('invite-used');
	expect(codeOf(call('presyncNoteTexts', phone, code, [fileId]))).toBe('invite-used');
	expect(codeOf(call('presyncCanReadChunk', phone, code, 'a'.repeat(64)))).toBe('invite-used');

	// Usable until the moment it expires, not after.
	const later = ok<string>(call('invite', phone, 'device', false, ...stepped()));
	clock.now += LIMITS.inviteMs;
	expect(presync(phone, later)).toBe('ok');
	clock.now += 1;
	expect(presync(phone, later)).toBe('invite-used');

	// A code an admin made for Basia works for Basia's phone, until its maker is removed. (Removing someone deletes
	// their unused links too; this is the moment in between that `claim` also guards.)
	const carl = join(ok<string>(call('invite', laptop, 'person', true)), "Carl's laptop", 'Carl');
	const forBasia = ok<string>(call('invite', carl, 'device', false, undefined, basia.person));
	expect(presync(basiaPhone, forBasia)).toBe('ok');
	sql.run('UPDATE people SET removed = 1 WHERE person_id = ?', carl.person);
	expect(presync(basiaPhone, forBasia)).toBe('invite-used');
});
