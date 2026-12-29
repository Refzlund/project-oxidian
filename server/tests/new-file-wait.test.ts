import { beforeEach, expect, test } from 'bun:test';
import { SyncError, type CommitOp, type Principal, type ServerMessage } from '@oxidian/protocol';
import { VaultCore, type Conn } from '../src/core/vault';
import { OVER } from '../src/core/rows';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';

/*
	──────────────────────────────
	  A new picture, until it's clear which note it belongs to
	──────────────────────────────
	The server's side of it (`Sharing.marked`), asked itself: Ada's phone sends pictures and marks, each with the start of sync that it's from
	(`CommitRequest.run`, `MarkRequest.run`), and Ben gets what is his to get.
*/

const FIRST = 'first-start';
const NEXT = 'next-start';

let sql: ReturnType<typeof bunSql>;
let core: VaultCore;
let now: number;
let phone: Principal;
let laptop: Principal;
let ben: Principal;
/** How far the phone's count of its own edits is. */
let count: number;
/** The devices that are connected, each with what it was sent. */
let connected: (Conn & { got: ServerMessage[] })[];

const boot = () => new VaultCore(sql, { conns: () => connected, now: () => now });
beforeEach(() => {
	sql = bunSql();
	now = 1_800_000_000_000;
	core = boot();
	count = 0;
	connected = [];
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	phone = as(core.setup('Ada', "Ada's phone", 'A'));
	laptop = as(core.claim(core.invite(phone, 'device'), 'Ada', "Ada's laptop", 'B'));
	ben = as(core.claim(core.invite(phone, 'person'), 'Ben', "Ben's laptop", 'C'));
});

/** Everything is left alone for a while. */
const wait = () => {
	for (let i = 0; i < 3; i++) {
		now += 31_000;
		core.tick();
	}
};
const commit = (by: Principal, op: CommitOp, run: string | null = null) => {
	const [made] = core.commit(by, [op], [], by === phone ? count : 0, true, true, run);
	if (!made.ok) throw new SyncError(made.code);
	return made.fileId;
};
const picture = (path = 'Pics/boat.png', run: string | null = FIRST, by = phone) => {
	core.chunkPresent(by, `chunk of ${path}`, 9);
	return commit(by, { op: 'put', path, base: null, hash: path, size: 9, mtime: 1, chunks: [{ hash: `chunk of ${path}`, size: 9 }] }, run);
};
const note = (path: string, text: string, by = laptop) => commit(by, { op: 'note', path, update: noteOf(text), mtime: 1 });
const write = (path: string, text: string, by = laptop) => (core as unknown as { setNoteText(p: Principal, id: string, text: string): void }).setNoteText(by, fileAt(path).fileId, text);
const fileAt = (path: string) => core.snapshot(phone).files.find((f) => f.path === path)!;
const move = (path: string, to: string | null) => {
	const { fileId, version } = fileAt(path);
	commit(laptop, to === null ? { op: 'delete', fileId, base: version } : { op: 'rename', fileId, base: version, to });
};
/** The phone says how far it is: in the next start, once its folder was looked through, unless said otherwise. */
const mark = (run: string | null = NEXT, caughtUp = true) => core.mark(phone, ++count, run ?? undefined, caughtUp);
const benHas = (path = 'Pics/boat.png') => core.snapshot(ben).files.some((f) => f.path === path);
const list = () => core.heldFiles(phone).map(({ path, reason, device, unclear }) => ({ path, reason, device, unclear }));
const left = (path = 'Pics/boat.png') => ({ path, reason: 'waiting' as const, device: "Ada's phone", unclear: true as const });

test('the start of sync that sent a picture says when its edits are in: the picture goes, in a note or not', () => {
	picture();
	expect(list()).toEqual([{ ...left(), unclear: undefined }]);
	mark(FIRST, false);
	wait();
	expect([benHas(), list()]).toEqual([true, []]);
});

test('a device that names no start is as before, and so is its next start', () => {
	picture('Pics/boat.png', null);
	mark(null, false);
	wait();
	expect([benHas(), list()]).toEqual([true, []]);
});

test('a later start, and no note shows the picture: it waits for its owner, in the list, until it is shared', () => {
	const id = picture();
	mark();
	wait();
	expect([benHas(), list()]).toEqual([false, [left()]]);
	// No later mark ends that, whoever's start it's from.
	mark();
	mark(FIRST);
	mark(null);
	wait();
	expect([benHas(), list()]).toEqual([false, [left()]]);
	// Nor one that counts further than a device can.
	for (const n of [OVER, 1e300]) core.mark(phone, n);
	wait();
	expect([benHas(), list()]).toEqual([false, [left()]]);
	core.release(phone, id);
	expect([benHas(), list()]).toEqual([true, []]);
});

test('until the phone has looked through its folder nothing is decided: the note may still come', () => {
	picture();
	mark(NEXT, false);
	wait();
	expect([benHas(), list()]).toEqual([false, [{ ...left(), unclear: undefined }]]);
	note('Trip.md', '![[boat.png]]');
	mark(NEXT, false);
	wait();
	expect([benHas(), list()]).toEqual([true, []]);
});

for (const [when, does] of [
	['before the picture', () => (note('Trip.md', '![[boat.png]]'), picture())],
	['after it', () => (picture(), note('Trip.md', '![[boat.png]]'))]
] as const)
	test(`a note of hers that came ${when} shows it: it goes by itself at the next start`, () => {
		does();
		mark();
		wait();
		expect([benHas(), list()]).toEqual([true, []]);
	});

test('a note shows it only later: it goes then, by itself', () => {
	picture();
	note('Trip.md', 'boats');
	mark();
	wait();
	expect(benHas()).toBe(false);
	write('Trip.md', 'boats ![[boat.png]]');
	wait();
	expect([benHas(), list()]).toEqual([true, []]);
});

test('a new note that shows it, or its new name: it goes too', () => {
	picture();
	picture('Pics/car.png');
	note('Trip.md', '![[bus.png]]');
	mark();
	note('Boats.md', '![[boat.png]]');
	move('Pics/car.png', 'Pics/bus.png');
	wait();
	expect([benHas(), benHas('Pics/bus.png'), list()]).toEqual([true, true, []]);
});

test('a note that may show another file of that name shows none of them for sure: it waits', () => {
	picture();
	picture('Olds/boat.png');
	note('Trip.md', '![[boat.png]]');
	mark();
	wait();
	expect(list().map((f) => f.path).sort()).toEqual(['Olds/boat.png', 'Pics/boat.png']);
	write('Trip.md', '![[Pics/boat.png]]');
	wait();
	expect([benHas(), benHas('Olds/boat.png'), list()]).toEqual([true, false, [left('Olds/boat.png')]]);
});

test("what somebody else, or an access, writes into a note of hers doesn't say which note her picture belongs to", () => {
	picture();
	note('Trip.md', 'boats');
	wait();
	write('Trip.md', 'boats ![[boat.png]]', ben);
	mark();
	wait();
	expect([benHas(), list()]).toEqual([false, [left()]]);
	write('Trip.md', 'boats', ben);
	write('Trip.md', 'boats ![[boat.png]]', ben);
	wait();
	expect([benHas(), list()]).toEqual([false, [left()]]);
	// Her own words do.
	write('Trip.md', 'boats');
	write('Trip.md', 'boats ![[boat.png]]');
	wait();
	expect([benHas(), list()]).toEqual([true, []]);
});

test('somebody else wrote it too: her own note still counts, whichever came first', () => {
	for (const [i, order] of [[laptop, ben], [ben, laptop]].entries()) {
		picture(`Pics/${i}.png`);
		for (const [j, by] of order.entries()) {
			note(`${i} ${j}.md`, 'boats');
			wait();
			write(`${i} ${j}.md`, `![[${i}.png]]`, by);
		}
	}
	mark();
	wait();
	expect([benHas('Pics/0.png'), benHas('Pics/1.png'), list()]).toEqual([true, true, []]);
});

test('the same start goes on, whatever somebody else wrote meanwhile', () => {
	note('Trip.md', 'boats');
	wait();
	picture();
	picture('Pics/car.png', null);
	write('Trip.md', '![[boat.png]] ![[car.png]]', ben);
	mark(FIRST, false);
	wait();
	expect([benHas(), benHas('Pics/car.png')]).toEqual([true, false]);
	mark(null, false);
	wait();
	expect([benHas('Pics/car.png'), list()]).toEqual([true, []]);
});

test('who may see it is worked out as it opens: with the note gone meanwhile, it waits for its owner', () => {
	picture();
	note('Trip.md', '![[boat.png]]');
	mark();
	move('Trip.md', null);
	wait();
	expect([benHas(), list()]).toEqual([false, [{ path: 'Pics/boat.png', reason: 'held', device: null, unclear: undefined }]]);
});

test('what is no picture of a note goes on as before: a note, and what all devices share of the settings', () => {
	count = 5;
	const id = commit(phone, { op: 'note', path: 'Trip.md', update: noteOf('boats'), mtime: 1 }, FIRST);
	expect(sql.all('SELECT wait_device FROM files WHERE file_id = ?', id)).toEqual([{ wait_device: phone.device }]);
	picture('.obsidian/snippets/wide.css');
	mark();
	wait();
	expect([benHas('Trip.md'), benHas('.obsidian/snippets/wide.css'), list()]).toEqual([true, true, []]);
});

test('another version, another name, deleted: none of them ends the wait, and one that is gone is in no list', () => {
	picture();
	picture('Pics/car.png');
	mark();
	const { fileId, version } = fileAt('Pics/boat.png');
	core.chunkPresent(laptop, 'other', 5);
	commit(laptop, { op: 'put', path: 'Pics/boat.png', fileId, base: version, hash: 'other', size: 5, mtime: 2, chunks: [{ hash: 'other', size: 5 }] });
	move('Pics/boat.png', 'Pics/ship.png');
	move('Pics/car.png', null);
	mark();
	wait();
	expect([benHas('Pics/ship.png'), list()]).toEqual([false, [left('Pics/ship.png')]]);
});

test('in a folder that nobody else sees it is no news to its owner, and waits again once it is moved out', () => {
	core.setPathSetting(phone, 'folder', 'Diary', 'hidden');
	picture('Diary/boat.png');
	mark();
	wait();
	const entry = () => core.sharingTree(phone).entries.find((e) => e.path.endsWith('boat.png'))!.mine!;
	expect([list(), entry().waiting, entry().unclear]).toEqual([[], false, undefined]);
	move('Diary/boat.png', 'Pics/boat.png');
	wait();
	expect([benHas(), list(), entry().waiting, entry().unclear]).toEqual([false, [left()], true, true]);
});

test('whoever comes later is kept from it too', () => {
	picture();
	mark();
	const made = core.claim(core.invite(phone, 'person'), 'Cleo', "Cleo's laptop", 'D');
	wait();
	expect(core.snapshot({ vault: 'v', person: made.personId, device: made.deviceId }).files.map((f) => f.path)).toEqual([]);
});

test('another device of hers says nothing for the phone, nor does one that is removed: it waits as before', () => {
	picture();
	core.mark(laptop, 9, NEXT, true);
	wait();
	expect(list()).toEqual([{ ...left(), unclear: undefined }]);
	core.revokeDevice(laptop, phone.device);
	wait();
	expect([benHas(), core.heldFiles(laptop).map((f) => [f.path, f.reason, f.unclear])]).toEqual([false, [['Pics/boat.png', 'waiting', undefined]]]);
});

test('its owner is removed: it goes on waiting, for whoever has their files from then on', () => {
	const second = core.claim(core.invite(phone, 'person', true), 'Dan', "Dan's laptop", 'E');
	const dan: Principal = { vault: 'v', person: second.personId, device: second.deviceId };
	picture();
	mark();
	core.removePerson(dan, phone.person);
	const made = core.claim(core.invite(dan, 'person'), 'Cleo', "Cleo's laptop", 'D');
	wait();
	expect(core.snapshot({ vault: 'v', person: made.personId, device: made.deviceId }).files.map((f) => f.path)).toEqual([]);
	expect([ben, dan].map((who) => core.heldFiles(who).map((f) => [f.path, f.unclear]))).toEqual([[], [['Pics/boat.png', true]]]);
});

test('one that waited already when the server was updated goes by its note, or waits for its owner', () => {
	note('Trip.md', '![[car.png]]');
	picture();
	picture('Pics/car.png');
	sql.run('UPDATE files SET wait_run = NULL');
	core = boot();
	mark();
	wait();
	expect([benHas(), benHas('Pics/car.png'), list()]).toEqual([false, true, [left()]]);
});

// ── Where it ends ──

test('the note that showed it is gone before it opened, and it came after that note: it waits for its owner', () => {
	note('Trip.md', '![[boat.png]]');
	wait();
	picture();
	mark();
	move('Trip.md', null);
	wait();
	expect([benHas(), list()]).toEqual([false, [{ path: 'Pics/boat.png', reason: 'held', device: null, unclear: undefined }]]);
});

test('a device that goes back to a version that names no start decides nothing: only a note does', () => {
	picture();
	picture('Pics/car.png');
	note('Trip.md', '![[car.png]]');
	mark(null, false);
	wait();
	expect([benHas(), benHas('Pics/car.png'), list()]).toEqual([false, true, [{ ...left(), unclear: undefined }]]);
});

test("an embed says nothing of when the phone's own words are in: until its next mark it waits", () => {
	picture();
	picture('Pics/car.png');
	note('Trip.md', '![[boat.png]] ![[bus.png]]');
	move('Pics/car.png', 'Pics/bus.png');
	wait();
	expect([benHas(), benHas('Pics/bus.png')]).toEqual([false, false]);
	mark(FIRST, false);
	wait();
	expect([benHas(), benHas('Pics/bus.png'), list()]).toEqual([true, true, []]);
});

test('somebody else writes it twice into one note, and the same start goes on: no device is waited for any more, as ever', () => {
	note('Trip.md', 'boats');
	wait();
	picture();
	picture('Pics/car.png', null);
	for (const text of ['![[boat.png]] ![[car.png]]', 'boats', '![[boat.png]] ![[car.png]]']) write('Trip.md', text, ben);
	mark(FIRST, false);
	mark(null, false);
	wait();
	expect(list().map((f) => f.reason)).toEqual(['held', 'held']);
});

test('somebody else wrote it into her note, before it was left waiting or after: another name or folder changes nothing', () => {
	for (const [i, order] of [[mark, ben], [ben, mark]].entries()) {
		const path = `Pics/${i}.png`;
		picture(path);
		note(`${i}.md`, 'boats');
		wait();
		for (const does of order) typeof does === 'function' ? does() : write(`${i}.md`, `![[${i}.png]]`, does);
		wait();
		move(path, `Pics/Old/${i}.png`);
		wait();
		expect([benHas(`Pics/Old/${i}.png`), list().map((f) => [f.path, f.unclear])]).toEqual([false, [[`Pics/Old/${i}.png`, true]]]);
		move(`Pics/Old/${i}.png`, null);
		write(`${i}.md`, '');
	}
});

test('a new name that her note shows counts as she gives it, and not where a device only found it', () => {
	note('Trip.md', '![[bus.png]] ![[plane.png]]');
	picture();
	picture('Pics/car.png');
	mark();
	wait();
	const { fileId, version } = fileAt('Pics/car.png');
	commit(laptop, { op: 'rename', fileId, base: version, to: 'Pics/bus.png', unseen: true });
	move('Pics/boat.png', 'Pics/plane.png');
	wait();
	expect([benHas('Pics/bus.png'), benHas('Pics/plane.png'), list()]).toEqual([false, true, [left('Pics/bus.png')]]);
});

test('from when it goes by a note, it goes by its notes alone', () => {
	const byNotes = () => sql.all('SELECT path, embedded_ever FROM files WHERE wait_device IS NULL AND kind = ? ORDER BY path', 'blob');
	note('Trip.md', '![[boat.png]] ![[bus.png]]');
	picture();
	picture('Pics/car.png');
	expect(byNotes()).toEqual([]);
	mark();
	expect(byNotes()).toEqual([{ path: 'Pics/boat.png', embedded_ever: 1 }]);
	move('Pics/car.png', 'Pics/bus.png');
	expect(byNotes()).toEqual([
		{ path: 'Pics/boat.png', embedded_ever: 1 },
		{ path: 'Pics/bus.png', embedded_ever: 1 }
	]);
});

test('with several notes that show it, each for other people, it is as open as a picture that never waited for a note', () => {
	const cleo = core.claim(core.invite(phone, 'person'), 'Cleo', "Cleo's laptop", 'D');
	const has = (path: string) => [ben, { vault: 'v', person: cleo.personId, device: cleo.deviceId }].map((who) => core.snapshot(who).files.some((f) => f.path === path));
	core.setPathSetting(phone, 'folder', 'Diary', 'hidden');
	core.setRules(phone, [{ id: 'cleo', filter: 'file.folder == "Work"', who: [cleo.personId], level: 'hidden' }]);
	const folders = ['Trips', 'Diary', 'Work'];
	const places = [['Trips'], ['Diary'], ['Work'], ['Trips', 'Diary'], ['Diary', 'Work'], ['Trips', 'Work'], folders];
	const seen = places.map((shownIn, i) => {
		// One of each goes on in the same start, one at the next as its notes are there, and one once they come.
		const [same, next, later] = ['same', 'next', 'later'].map((when) => `Pics/${when}${i}.png`);
		const shows = (path: string) => shownIn.forEach((folder) => note(`${folder}/${path.slice(5, -4)}.md`, `![[${path.slice(5)}]]`));
		picture(same);
		shows(same);
		mark(FIRST, false);
		picture(next);
		shows(next);
		picture(later);
		mark();
		wait();
		expect([has(later), list().map((f) => f.path)]).toEqual([[false, false], [later]]);
		shows(later);
		wait();
		expect([has(next), has(later), list()]).toEqual([has(same), has(same), []]);
		return has(same);
	});
	expect(seen).toEqual([[true, true], [false, false], [true, false], [true, true], [true, false], [true, true], [true, true]]);
});

test('nothing is kept of the start once a file waits no more, and one that is deleted waits for nothing', () => {
	const ids = [picture(), picture('Pics/car.png'), picture('Pics/bus.png')];
	core.release(phone, ids[1]);
	move('Pics/bus.png', null);
	const waiting = () => sql.all('SELECT path FROM files WHERE wait_device IS NOT NULL OR wait_mark IS NOT NULL OR wait_run IS NOT NULL');
	expect(waiting().length).toBe(2);
	mark();
	expect(waiting()).toEqual([{ path: 'Pics/boat.png' }]);
	mark(FIRST);
	core.release(phone, ids[0]);
	expect(waiting()).toEqual([]);
	picture('Pics/bike.png');
	mark(FIRST);
	expect(waiting()).toEqual([]);
	note('Trip.md', 'boats');
	wait();
	write('Trip.md', '![[bike.png]]', ben);
	expect(waiting()).toEqual([]);
});

// ── What the word tells ──

test('the word goes to nobody', () => {
	picture('Pics/boat.png', 'word-of-the-phone');
	picture('Pics/car.png', 'word-of-the-phone');
	note('Trip.md', '![[car.png]]', ben);
	const agent = core.agentCreate(phone, { name: 'Claude', folders: [{ path: '', level: 'edit' }], includePrivate: true, hidden: [], hiddenExact: false, days: 1 }, 'hash');
	const machine = core.agentSignIn(agent.agentId, 'hash', { name: 'cloud' });
	const told = () => JSON.stringify([phone, laptop, ben, { vault: 'v', person: machine.person, device: machine.device }].map((who) => [core.snapshot(who), core.changes(who, 0), core.heldFiles(who), core.sharingTree(who)]));
	expect(told()).not.toContain('word-of');
	mark();
	expect(told()).not.toContain('word-of');
	expect(sql.all('SELECT 1 FROM files WHERE wait_run IS NOT NULL')).toEqual([]);
	expect(JSON.stringify(sql.all('SELECT * FROM log'))).not.toContain('word-of');
});

// ── Saying hello ──

/** A device connects. */
function connect(principal: Principal) {
	const got: ServerMessage[] = [];
	const conn = { principal, open: new Set<string>(), got, send: (data: string | Uint8Array) => typeof data === 'string' && void got.push(JSON.parse(data) as ServerMessage), close: () => {}, save: () => {} } as unknown as (typeof connected)[number];
	connected.push(conn);
	core.message(conn, JSON.stringify({ t: 'hello', v: 1 }));
	return conn;
}
/** What the server answers it. */
const welcome = (who: Principal) => connect(who).got.find((m): m is Extract<ServerMessage, { t: 'welcome' }> => m.t === 'welcome')!;
/** How often a device was told that something waits for its person. */
const told = (conn: { got: ServerMessage[] }) => conn.got.filter((m) => m.t === 'changed' && m.what === 'held').length;

test('a device is asked for a mark while files of its own wait for one, and no longer once they wait for their owner', () => {
	expect(welcome(phone).owed).toBeUndefined();
	picture();
	expect([welcome(phone).owed, welcome(laptop).owed, welcome(ben).owed]).toEqual([true, undefined, undefined]);
	mark();
	expect(sql.all('SELECT wait_mark, wait_run FROM files')).toEqual([{ wait_mark: OVER, wait_run: null }]);
	expect(welcome(phone).owed).toBeUndefined();
});

test('the same over its socket: its mark says its start, and its owner is told that something waits for them', () => {
	const conn = connect(phone);
	const other = connect(ben);
	const says = (run: string, caughtUp?: true) => core.message(conn, JSON.stringify({ t: 'mark', n: ++count, run, caughtUp }));
	picture();
	says(FIRST);
	wait();
	expect([benHas(), told(conn)]).toEqual([true, 0]);
	picture('Pics/car.png');
	says(NEXT);
	wait();
	expect([list().map((f) => f.unclear), told(conn)]).toEqual([[undefined], 0]);
	says(NEXT, true);
	expect([list().map((f) => f.unclear), told(conn), told(other)]).toEqual([[true], 1, 0]);
});

test('many at once are told in one go; each time their owner connects they hear that there are some, and where nobody would have them, or is there, they do not', () => {
	const conn = connect(phone);
	for (let i = 0; i < 40; i++) picture(`Pics/${i}.png`);
	core.message(conn, JSON.stringify({ t: 'mark', n: ++count, run: NEXT, caughtUp: true }));
	expect([list().length, told(conn)]).toEqual([40, 1]);
	expect([told(connect(laptop)), told(connect(ben))]).toEqual([1, 0]);
	core.setPathSetting(phone, 'folder', 'Pics', 'hidden');
	expect([list().length, told(connect(laptop))]).toEqual([0, 0]);
	core.setPathSetting(phone, 'folder', 'Pics', null);
	expect([list().length, told(connect(laptop))]).toEqual([40, 1]);
	core.setRules(phone, [{ id: 'pics', filter: 'file.folder == "Pics"', who: 'everyone', level: 'hidden' }]);
	expect([list().length, told(connect(laptop))]).toEqual([0, 0]);
	core.setRules(phone, []);
	// Alone in the vault, they have nobody to share with: they're listed for whoever comes, and that is all.
	core.removePerson(phone, ben.person);
	expect([list().length, told(connect(laptop))]).toEqual([40, 0]);
});

test('those that wait for their owner cost a mark nothing, nor an edit of a note that names none of them, and a start no more questions however many they are', () => {
	const trip = note('Trip.md', 'boats');
	const { all } = sql;
	/** What the database is asked by it, and how many rows that gives. */
	const costOf = (does: () => void) => {
		let [asked, rows] = [0, 0];
		sql.all = ((query: string, ...args: never[]) => {
			const got = all.call(sql, query, ...args);
			asked++;
			rows += got.length;
			return got;
		}) as typeof sql.all;
		does();
		sql.all = all;
		return { asked, rows };
	};
	const typing = () => {
		now += 60_000;
		mark();
		(core as unknown as { setNoteText(p: Principal, id: string, text: string): void }).setNoteText(laptop, trip, `boats ${count}`);
		core.nextDue();
	};
	const start = () => {
		connect(phone);
		connected = [];
	};
	const leave = (from: number, to: number) => {
		for (let i = from; i < to; i++) picture(`Pics/${i}.png`);
		mark();
		wait();
		typing();
	};
	for (let i = 0; i < 3; i++) typing();
	const none = costOf(typing);
	leave(0, 3);
	const few = costOf(start).asked;
	leave(3, 40);
	expect([list().length, costOf(typing), costOf(start).asked]).toEqual([40, none, few]);
});

test('one that a note may show is told of too', () => {
	picture();
	picture('Olds/boat.png');
	note('Trip.md', '![[boat.png]]');
	mark();
	wait();
	expect(told(connect(phone))).toBe(1);
});

// ── An access of its owner's ──

test('an access hears of it once it goes, and nothing is asked about it until then', () => {
	picture('Pics/early.png');
	const agent = core.agentCreate(phone, { name: 'Claude', folders: [{ path: '', level: 'edit' }], includePrivate: true, hidden: [], hiddenExact: false, days: 1 }, 'hash');
	const machine = core.agentSignIn(agent.agentId, 'hash', { name: 'cloud' });
	const cloud: Principal = { vault: 'v', person: machine.person, device: machine.device };
	const waiting = () => sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM agent_waits')[0].n;
	const hears = (does: () => void) => {
		const { head } = core.snapshot(cloud);
		does();
		wait();
		return core.changes(cloud, head).entries.flatMap((e) => ('file' in e && e.file ? [e.file.path] : []));
	};
	// (One that waits for its device as the access is made is heard of too.)
	expect(waiting()).toBe(1);
	move('Pics/early.png', null);
	wait();
	const boat = picture();
	picture('Pics/car.png');
	note('Trip.md', 'boats');
	expect(waiting()).toBe(3);
	expect(hears(() => mark())).toEqual(['Trip.md']);
	expect([waiting(), core.snapshot(cloud).files.map((f) => f.path)]).toEqual([0, ['Trip.md']]);
	// Nor since another access was made, but for what is new by then.
	core.agentCreate(phone, { name: 'Helper', folders: [{ path: '', level: 'read' }], includePrivate: false, hidden: [], hiddenExact: false, days: 1 }, 'other');
	expect(waiting()).toBe(0);
	const bus = picture('Pics/bus.png');
	core.agentCreate(phone, { name: 'Third', folders: [{ path: '', level: 'read' }], includePrivate: false, hidden: [], hiddenExact: false, days: 1 }, 'third');
	expect(waiting()).toBe(1);
	core.release(phone, bus);
	wait();
	expect(hears(() => core.release(phone, boat))).toEqual(['Pics/boat.png']);
	expect(hears(() => write('Trip.md', '![[car.png]]')).sort()).toEqual(['Pics/car.png', 'Trip.md']);
	expect(waiting()).toBe(0);
});

test("an access's machine names no start, and is asked for no mark", () => {
	const agent = core.agentCreate(phone, { name: 'Claude', folders: [{ path: '', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 1 }, 'hash');
	const machine = core.agentSignIn(agent.agentId, 'hash', { name: 'cloud' });
	const cloud: Principal = { vault: 'v', person: machine.person, device: machine.device };
	picture('Pics/boat.png', null, cloud);
	expect(sql.all('SELECT wait_device FROM files')).toEqual([{ wait_device: machine.device }]);
	expect(welcome(cloud).owed).toBeUndefined();
	core.mark(cloud, 1);
	expect(sql.all('SELECT wait_device FROM files')).toEqual([{ wait_device: null }]);
});
