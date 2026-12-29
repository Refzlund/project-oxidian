import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { toBase64, type CommitOp, type CommitResult, type Principal, type SubscriptionSpec } from '@oxidian/protocol';
import { FIRST_LOOKS_APART_MS, LINKS_WAIT_ALL_MS, NAMES_DUE, NAMES_KEPT, NAMES_WAIT_ALL_MS, NAMES_WAIT_MS } from '../src/core/subscriptions';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * A standing view whose filter follows links is looked at again when a name it asked for is made, moved, renamed, deleted, or
 * begins or ends to be seen by who asks: within `NAMES_WAIT_MS`, once however many names changed, and never by a note
 * whose name it didn't ask for. A place (`Location: [[Work]]`) is looked up again at once.
 */
function vault() {
	const clock = { now: 1_800_000_000_000 };
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => [], now: () => clock.now, noteLogMs: 0 });
	const admin = core.setup('Anna', 'Laptop', 'AAAA');
	const anna: Principal = { vault: 'v', person: admin.personId, device: admin.deviceId };
	const claimed = core.claim(core.invite(anna, 'person'), 'Basia', 'Basia', 'BBBB');
	const basia: Principal = { vault: 'v', person: claimed.personId, device: claimed.deviceId };
	type Look = (sub: { row: { sub_id: string } }, names?: ReadonlySet<string>) => void;
	const { subs } = core as unknown as { subs: Record<'recheckAll' | 'lookAtHolders', Look> };
	const looks: string[] = [];
	for (const [how, said] of [['recheckAll', 'every note'], ['lookAtHolders', 'holders']] as const) {
		const look = subs[how].bind(subs);
		subs[how] = (sub, names) => (looks.push(`${sub.row.sub_id}: ${said}`), look(sub, names));
	}
	const commit = (op: CommitOp, who = anna) => {
		const [result] = core.commit(who, [op], [], null, false, true);
		expect(result).toMatchObject({ ok: true });
		return result as Extract<CommitResult, { ok: true }>;
	};
	/** Has the server read the stored views again, as when it starts. */
	const startAgain = () => void Object.assign(subs, { compiled: new Map(), loaded: false, namesAreKept: false });
	return {
		core,
		sql,
		anna,
		basia,
		commit,
		/** The standing views looked at again since the last time this was asked, and at which notes. */
		looks: () => looks.splice(0),
		note: (path: string, text = '', who = anna) => commit(note(path, text), who),
		move: (made: { fileId: string; version: number }, to: string) => commit({ op: 'rename', fileId: made.fileId, to, base: made.version }),
		remove: (made: { fileId: string; version: number }) => commit({ op: 'delete', fileId: made.fileId, base: made.version }),
		/** Lets the time go by after which what waits is looked at. */
		wait: (ms = NAMES_WAIT_MS) => {
			clock.now += ms;
			core.tick();
		},
		/** The hold of new notes ends, which looks at each of them once more: whatever changes after is a name's doing. */
		settle: () => {
			clock.now += 3_600_000;
			core.tick();
		},
		/** The standing answer's paths, and its version. */
		stands: (id: string, who = anna) => {
			const answer = core.subscription(who, id);
			return { paths: answer.items.map((i) => i.path).sort(), version: answer.version };
		},
		/** Lets the time go by until then, and looks at what is due. */
		waitUntil: (time: string) => {
			clock.now = Date.parse(time);
			core.tick();
		},
		/** Changes the text of every stored filter, and has the server read them again as when it starts. */
		rewrite: (from: string, to: string) => {
			sql.run('UPDATE subscriptions SET spec = replace(spec, ?, ?)', from, to);
			startAgain();
		},
		/** The views as a server from before the names were kept leaves them, for this one to start with. */
		fromBeforeNames: () => {
			sql.run('DELETE FROM sub_deps');
			startAgain();
		},
		due: () => sql.all<{ t: number | null }>('SELECT MIN(recheck_at) AS t FROM subscriptions')[0].t
	};
}

const note = (path: string, text: string): CommitOp => {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	const op: CommitOp = { op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
	doc.destroy();
	return op;
};
const group = (link: string) => `---\nGroup: "[[${link}]]"\n---\n`;
const view = (filter: string, more: Partial<SubscriptionSpec> = {}): SubscriptionSpec => ({ id: 'view', filter, lenient: true, ...more });
const FAMILY = view('Group == link("Family")');

test('a link’s target made, moved, renamed and deleted: the view follows, though its notes never changed', () => {
	const { core, anna, note, move, remove, wait, settle, stands } = vault();
	note('People/Bo.md', group('Groups/Family'));
	note('People/Cy.md', group('Friends'));
	settle();
	core.subscribe(anna, FAMILY);
	expect(stands('view').paths).toEqual([]);

	const family = note('Groups/Family.md');
	wait();
	expect(stands('view').paths).toEqual(['People/Bo.md']);
	// Elsewhere, the filter's own link still finds it, and Bo's no longer does.
	const moved = move(family, 'Old/Family.md');
	wait();
	expect(stands('view').paths).toEqual([]);
	const back = move(moved, 'Groups/Family.md');
	wait();
	expect(stands('view').paths).toEqual(['People/Bo.md']);
	const renamed = move(back, 'Groups/Kin.md');
	wait();
	expect(stands('view').paths).toEqual([]);
	const again = move(renamed, 'Groups/Family.md');
	wait();
	remove(again);
	wait();
	expect(stands('view').paths).toEqual([]);
});

test('every other way a filter follows a link: hasLink, linksTo, asFile, file() and a base’s formula', () => {
	const { core, anna, note, wait, settle, stands } = vault();
	note('People/Bo.md', `${group('Groups/Family')}[[Groups/Family]]\n`);
	settle();
	const ways = {
		hasLink: 'file.hasLink("Groups/Family") && file.folder == "People" && file("Family")',
		asFile: 'Group.asFile().name == "Family"',
		file: 'file(Group).folder == "Groups"',
		linksTo: 'Group.linksTo(file("Groups/Family"))'
	};
	for (const [id, filter] of Object.entries(ways)) core.subscribe(anna, view(filter, { id }));
	const before = Object.keys(ways).map((id) => stands(id).paths);
	note('Groups/Family.md');
	wait();
	const after = Object.keys(ways).map((id) => stands(id).paths);
	for (const id of Object.keys(ways)) core.subscribe(anna, view(ways[id as keyof typeof ways], { id: `${id}-new` }));
	expect(after).toEqual(Object.keys(ways).map((id) => stands(`${id}-new`).paths));
	expect(after).not.toEqual(before);
});

test('no other note makes it look, however many are saved, made or moved', () => {
	const { core, anna, note, move, wait, looks, due } = vault();
	note('People/Bo.md', group('Groups/Family'));
	core.subscribe(anna, FAMILY);
	core.subscribe(anna, view('Kind == "event"', { id: 'plain' }));
	for (let i = 0; i < 20; i++) move(note(`Notes/${i}.md`, 'Kind: event'), `Other/${i}.md`);
	const { fileId } = note('People/Di.md', group('Groups/Family'));
	for (let i = 0; i < 20; i++) core.widgetCommand(anna, { t: 'set-properties', fileId, set: { Note: String(i) } });
	expect(due()).toBeNull();
	wait();
	expect(looks()).toEqual([]);
	// And one it did ask for makes the one view look, once.
	const family = note('Groups/Family.md');
	move(move(family, 'Family.md'), 'Groups/Family.md');
	wait();
	expect(looks()).toEqual(['view: holders']);
	expect(due()).toBeNull();
	wait();
	expect(looks()).toEqual([]);
});

test('a name a note asks for only since it was saved counts too', () => {
	const { core, anna, note, wait, settle, stands } = vault();
	note('Groups/Family.md');
	core.subscribe(anna, view('Group.asFile().name == "Kin"'));
	note('People/Bo.md', group('Kin'));
	settle();
	note('Groups/Kin.md');
	wait();
	expect(stands('view').paths).toEqual(['People/Bo.md']);
});

test('what somebody may not see makes nobody look, and opening it up does', () => {
	const { core, anna, basia, note, move, remove, wait, stands, looks, due } = vault();
	core.setPathSetting(anna, 'folder', 'Closed', 'hidden');
	note('People/Bo.md', group('Family'));
	wait(3_600_000);
	core.subscribe(basia, FAMILY);
	const before = stands('view', basia);
	expect(before.paths).toEqual(['People/Bo.md']);
	core.subscribe(basia, view('Group.asFile()', { id: 'known' }));
	const none = stands('known', basia);
	expect(none.paths).toEqual([]);

	const family = note('Closed/Family.md');
	const moved = move(family, 'Closed/More/Family.md');
	expect(due()).toBeNull();
	remove(moved);
	expect(due()).toBeNull();
	note('Closed/Family.md');
	wait(3_600_000);
	expect(looks()).toEqual([]);
	expect([stands('view', basia), stands('known', basia)]).toEqual([before, none]);

	// Anna saw it all along: that Basia sees it now is no news to her view.
	core.subscribe(anna, view('Group.asFile()', { id: 'annas' }));
	core.setPathSetting(anna, 'folder', 'Closed', null);
	wait(3_600_000);
	wait();
	expect(stands('known', basia).paths).toEqual(['People/Bo.md']);
	expect(looks()).toEqual(['view: holders', 'known: holders']);
	core.setPathSetting(anna, 'folder', 'Closed', 'hidden');
	wait();
	expect(stands('known', basia).paths).toEqual([]);
});

test('a view from before the names were kept looks once, and knows them from then on', () => {
	const { core, anna, note, wait, settle, stands, looks, fromBeforeNames } = vault();
	note('People/Bo.md', group('Groups/Family'));
	settle();
	core.subscribe(anna, FAMILY);
	fromBeforeNames();
	note('Groups/Family.md');
	wait();
	expect(stands('view').paths).toEqual(['People/Bo.md']);
	looks();
	note('Notes/Else.md');
	wait();
	expect(looks()).toEqual([]);
});

test('a server that starts with a view from before the names were kept looks for what it asks', () => {
	const made = note('Groups/Family.md', '');
	const { core, sql, anna, commit, settle } = vault();
	commit(note('People/Bo.md', group('Groups/Family')));
	settle();
	core.subscribe(anna, FAMILY);
	sql.run('DELETE FROM sub_deps');
	const clock = { now: 1_800_100_000_000 };
	const started = new VaultCore(sql, { conns: () => [], now: () => clock.now, noteLogMs: 0 });
	expect(started.commit(anna, [made], [], null, false, true)).toMatchObject([{ ok: true }]);
	clock.now += NAMES_WAIT_MS;
	started.tick();
	expect(started.subscription(anna, 'view').items.map((item) => item.path)).toEqual(['People/Bo.md']);
});

test('a view that asks for more names than are kept looks at any name’s change, but seldom', () => {
	const { core, sql, anna, note, wait, settle, stands, looks } = vault();
	note('Hub.md');
	note('Bo.md', group('N7'));
	settle();
	core.subscribe(anna, view('file.hasLink("Hub") || Group.asFile()'));
	const each = 100;
	for (let k = 0; k * each <= NAMES_KEPT; k++) note(`Index ${k}.md`, Array.from({ length: each }, (_, i) => `[[N${k * each + i}]]`).join(' '));
	const kept = () => sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM sub_deps WHERE file_id = '' AND dep_id NOT LIKE 'due:%'")[0].n;
	expect(kept()).toBeLessThan(5);
	expect(stands('view').paths).toEqual([]);
	note('Old/N7.md');
	wait();
	expect(looks()).toEqual([]);
	wait(LINKS_WAIT_ALL_MS);
	expect(looks()).toEqual(['view: holders']);
	expect(stands('view').paths).toEqual(['Bo.md']);
	expect(kept()).toBeLessThan(5);
});

test('… and so where the names come from elsewhere: then at every note', () => {
	const { core, anna, note, wait, settle, stands, looks } = vault();
	const { subs } = core as unknown as { subs: { namesKept: number } };
	subs.namesKept = 2;
	for (const name of ['Di', 'Ed', 'Flo']) {
		note(`People/${name}.md`, `---\nBoss: "[[Boss of ${name}]]"\n---\n`);
		note(`People/${name}'s friend.md`, group(name));
	}
	settle();
	core.subscribe(anna, view('Group.asFile().properties.Boss.asFile()'));
	note('People/Boss of Ed.md');
	wait(LINKS_WAIT_ALL_MS);
	expect(looks()).toEqual([]);
	wait(NAMES_WAIT_ALL_MS);
	expect(looks()).toEqual(['view: every note']);
	expect(stands('view').paths).toEqual(["People/Ed's friend.md"]);
});

test('two people’s notes under one name: a link by the name one of them is shown with', () => {
	const { core, anna, basia, note, wait, settle, stands } = vault();
	core.setPathSetting(anna, 'folder', 'Groups', 'hidden');
	note('Groups/Family.md');
	note('People/Bo.md', group('Family (Basia)'));
	settle();
	core.subscribe(anna, view('Group.asFile()'));
	expect(stands('view').paths).toEqual([]);
	note('Groups/Family.md', '', basia);
	settle();
	wait();
	expect(stands('view').paths).toEqual(['People/Bo.md']);
});

test('a filter that goes by the date keeps its midnight, and one that doesn’t gets none', () => {
	const { core, anna, note, wait, due } = vault();
	note('People/Bo.md', group('Groups/Family'));
	core.subscribe(anna, view('Group == link("Family") && Due != today()'));
	const midnight = due();
	expect(midnight).not.toBeNull();
	note('Groups/Family.md');
	expect(due()!).toBeLessThan(midnight!);
	wait();
	expect(due()).toBe(midnight);
	core.unsubscribe(anna, 'view');
	core.subscribe(anna, FAMILY);
	note('Elsewhere/Family.md');
	expect(due()).not.toBeNull();
	wait();
	expect(due()).toBeNull();
});

test('a name that changes just before midnight doesn’t take the midnight’s look away', () => {
	const { core, anna, note, wait, stands, looks, due } = vault();
	core.subscribe(anna, view('Group.asFile() || Due == today()'));
	const midnight = due()!;
	const day = new Date(midnight).toISOString().slice(0, 10);
	note('People/Cy.md', `---\nDue: ${day}\n---\n`);
	note('People/Bo.md', group('Family'));
	const until = midnight - 1_800_000_000_000;
	wait(until - 1000);
	expect(looks()).toEqual([]);
	note('Family.md');
	expect(due()).toBe(midnight);
	wait(1000);
	expect(stands('view').paths).toEqual(['People/Bo.md', 'People/Cy.md']);
	expect(looks()).toEqual(['view: every note']);
	expect(due()).toBe(midnight + 86_400_000);
});

test('a place: its note made, given another alias, or opened up, is there at once', () => {
	const { core, anna, basia, note, wait } = vault();
	note('Calendar/Standup.md', '---\nLocation: "[[Work]]"\n---\n');
	note('Calendar/Visit.md', '---\nLocation: "[[Head Office]]"\n---\n');
	core.setPathSetting(anna, 'folder', 'Closed', 'hidden');
	wait(3_600_000);
	const calendar: SubscriptionSpec = { id: 'cal', filter: 'file.inFolder("Calendar")' };
	for (const who of [anna, basia]) core.subscribe(who, calendar);
	const places = (who = anna) => core.subscription(who, 'cal').items.map((i) => (i as { linkedLocation?: { address: string } }).linkedLocation?.address ?? null);
	const version = core.subscription(basia, 'cal').version;
	expect(places()).toEqual([null, null]);
	const work = note('Closed/Work.md', '---\nLocation: Vestergade 2\n---\n');
	expect(places()).toEqual(['Vestergade 2', null]);
	core.widgetCommand(anna, { t: 'set-properties', fileId: work.fileId, set: { aliases: 'Head Office' } });
	expect(places()).toEqual(['Vestergade 2', 'Vestergade 2']);
	expect([places(basia), core.subscription(basia, 'cal').version]).toEqual([[null, null], version]);
	core.setPathSetting(anna, 'folder', 'Closed', null);
	wait(3_600_000);
	expect(places(basia)).toEqual(['Vestergade 2', 'Vestergade 2']);
	core.setPathSetting(anna, 'folder', 'Closed', 'hidden');
	expect(places(basia)).toEqual([null, null]);
});

test('only the notes that hold the name are looked at, unless a note asked for one it doesn’t hold', () => {
	const { core, anna, note, wait, settle, looks, stands } = vault();
	const boss = note('People/Ada.md', '---\nBoss: "[[Bo]]"\n---\n');
	note('People/Cy.md', group('Ada'));
	settle();
	core.subscribe(anna, view('Group.asFile()', { id: 'own' }));
	// Cy's answer goes by what Ada's note holds.
	core.subscribe(anna, view('Group.asFile().properties.Boss.asFile()', { id: 'far' }));
	looks();
	note('People/Bo.md');
	wait();
	expect(looks()).toEqual(['far: every note']);
	expect([stands('own').paths, stands('far').paths]).toEqual([['People/Cy.md'], ['People/Cy.md']]);
	core.commit(anna, [{ op: 'delete', fileId: boss.fileId, base: boss.version }]);
	wait();
	expect(looks().sort()).toEqual(['far: holders', 'own: holders']);
	expect([stands('own').paths, stands('far').paths]).toEqual([[], []]);
});

test('whatever happens to the notes, a standing view says in the end what a new one says', () => {
	const FILTERS = [
		'Group == link("Family")',
		'Group != link("Groups/Family")',
		'Group == Other',
		'Group == file.asLink()',
		'Group.asFile()',
		'Group.asFile().properties.Group.asFile()',
		'file(Other).folder == "Groups"',
		'file.hasLink("Family")',
		'file.hasLink(Group)',
		'[Group, Other].contains(link("Kin"))'
	];
	const said = new Set<string>();
	for (let seed = 1; seed <= 12; seed++) {
		const { core, anna, basia, wait, stands } = vault();
		let state = seed * 7919;
		const pick = <T>(from: readonly T[]): T => from[(state = (state * 48271) % 2147483647) % from.length];
		const NAMES = ['Family', 'Kin', 'Bo', 'Family (Basia)'];
		const FOLDERS = ['Groups', 'People', 'Closed', 'Closed/Groups'];
		const text = () => `---\nGroup: "[[${pick(['', 'Groups/'])}${pick(NAMES)}]]"\nOther: "${pick(['[[Kin]]', '[[Closed/Groups/Family|x]]', 'Family', '[[Bo#top]]'])}"\n---\n[[${pick(NAMES)}]]\n`;
		core.setPathSetting(anna, 'folder', 'Closed', 'hidden');
		for (const who of [anna, basia]) FILTERS.forEach((filter, i) => core.subscribe(who, view(filter, { id: `v${i}` })));
		const live: { fileId: string; version: number; who: Principal }[] = [];
		const attempt = (op: CommitOp, who: Principal) => {
			const [result] = core.commit(who, [op], [], null, false, true);
			return result.ok ? result : null;
		};
		for (let step = 0; step < 40; step++) {
			const what = pick(['make', 'make', 'move', 'delete', 'edit', 'close', 'wait']);
			const who = pick([anna, basia]);
			const file = live.length ? pick(live) : null;
			const at = `${pick(FOLDERS)}/${pick(NAMES)}.md`;
			if (what === 'make') {
				const made = attempt(note(at, text()), who);
				if (made) live.push({ ...made, who });
			} else if (what === 'close') core.setPathSetting(anna, 'folder', pick(FOLDERS), pick(['hidden', null]));
			else if (what === 'wait') wait(pick([1000, NAMES_WAIT_MS, 600_000]));
			else if (file && what === 'move') file.version = attempt({ op: 'rename', fileId: file.fileId, to: at, base: file.version }, file.who)?.version ?? file.version;
			else if (file && what === 'edit') core.widgetCommand(file.who, { t: 'set-properties', fileId: file.fileId, set: { Group: `[[${pick(NAMES)}]]` } });
			else if (file && attempt({ op: 'delete', fileId: file.fileId, base: file.version }, file.who)) live.splice(live.indexOf(file), 1);
		}
		// Holds end, then what waits is looked at.
		for (let i = 0; i < 3; i++) wait(NAMES_WAIT_ALL_MS);
		for (const who of [anna, basia])
			for (const [i, filter] of FILTERS.entries()) {
				const { paths } = stands(`v${i}`, who);
				const fresh = core.subscribe(who, view(filter, { id: 'new' }));
				said.add(`${filter}: ${fresh.items.length > 0}`);
				expect({ seed, filter, paths }).toEqual({ seed, filter, paths: stands('new', who).paths });
			}
		expect(live.length).toBeGreaterThan(2);
	}
	// Each filter answered, and most of them both ways: with notes, and with none.
	expect(said.size).toBeGreaterThan(FILTERS.length * 1.5);
});

test('views that are due together have as much work each as a new one, some of them a tick later', () => {
	const { core, anna, note, settle, wait, stands, due } = vault();
	const { subs } = core as unknown as { subs: { batchWork: number } };
	for (const folder of ['A', 'B', 'C']) for (let i = 0; i < 20; i++) note(`${folder}/Note ${i}.md`, '[[Family]]\n');
	settle();
	const views = ['A', 'B', 'C'].map((folder) => view(`file.folder == "${folder}" && file("Family").name == "Kin.md"`, { id: folder }));
	const enough = (work: number) => {
		subs.batchWork = work;
		return !core.subscribe(anna, views[0]).skipped!.length;
	};
	// As much as one of them needs, and not much more.
	expect(enough(100_000)).toBe(true);
	let work = 100;
	while (!enough(work)) work = Math.ceil(work * 1.1);
	subs.batchWork = Math.ceil(work * 1.3);
	for (const one of views) core.subscribe(anna, one);
	note('Family.md');
	settle();
	expect(due()).not.toBeNull();
	for (let ticks = 0; due() !== null && ticks < 5; ticks++) wait(0);
	expect(due()).toBeNull();
	for (const { id } of views) expect([stands(id).paths, core.subscription(anna, id).skipped]).toEqual([[], []]);
});

test('a view that asks for each file’s own name looks at the new file alone', () => {
	const { core, anna, note, commit, wait, settle, looks, stands } = vault();
	note('People/Bo.md');
	settle();
	core.subscribe(anna, view('file.asLink() == link("Bo") || file.asLink() == link("Table.base")'));
	looks();
	note('People/Cy.md');
	wait();
	expect(looks()).toEqual(['view: holders']);
	// One that isn't a note holds its own name too.
	commit({ op: 'put', path: 'List.base', base: null, hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', size: 0, mtime: 1, chunks: [] });
	wait();
	expect(looks()).toEqual(['view: holders']);
	expect(stands('view').paths).toEqual(['People/Bo.md']);
});

test('a folder of very many new notes writes down only a few of their names', () => {
	const { core, sql, anna, note, wait, looks } = vault();
	const { subs } = core as unknown as { subs: { namesKept: number } };
	subs.namesKept = 5;
	for (let i = 0; i < 7; i++) note(`People/P${i}.md`, group(`G${i}`));
	core.subscribe(anna, view('Group.asFile()'));
	wait(LINKS_WAIT_ALL_MS * 10);
	looks();
	const due = () => sql.all<{ dep_id: string }>("SELECT dep_id FROM sub_deps WHERE dep_id LIKE 'due:%'").length;
	for (let i = 0; i < NAMES_DUE * 3; i++) note(`New/N${i}.md`);
	expect(due()).toBe(NAMES_DUE + 1);
	wait(LINKS_WAIT_ALL_MS);
	expect([looks(), due()]).toEqual([['view: every note'], 0]);
	// Counted anew.
	note('New/One more.md');
	expect(due()).toBe(1);
});

test('a person is removed: others’ links to their note, by the name it was shown with', () => {
	const { core, anna, basia, note, wait, settle, stands } = vault();
	const { personId, deviceId } = core.claim(core.invite(anna, 'person'), 'Cy', 'Cy', 'CCCC');
	const cy: Principal = { vault: 'v', person: personId, device: deviceId };
	core.setPathSetting(anna, 'folder', 'Groups', 'hidden');
	note('Groups/Family.md');
	note('Groups/Family.md', '', basia);
	note('People/Bo.md', group('Family (Basia)'), cy);
	core.setPathSetting(anna, 'folder', 'Groups', null);
	settle();
	core.subscribe(cy, view('Group.asFile()'));
	expect(stands('view', cy).paths).toEqual(['People/Bo.md']);
	core.removePerson(anna, basia.person);
	wait();
	expect(stands('view', cy).paths).toEqual([]);
});

test('a tick goes through only so many files, whatever the filter, and the next goes on where it stopped', () => {
	const { core, anna, note, wait, settle, looks, due } = vault();
	const { subs } = core as unknown as { subs: { batchWork: number } };
	for (let i = 0; i < 20; i++) note(`Notes/${i}.md`, i ? 'Words' : group('Family'));
	settle();
	const ids = ['a', 'b', 'c', 'd'];
	for (const id of ids) core.subscribe(anna, { id, filter: 'Due == today()' });
	const midnight = due()!;
	looks();
	// Less than one of them takes, so each tick is at one.
	subs.batchWork = 4000;
	const oneByOne = (said: string) => {
		for (const id of ids) {
			expect(looks()).toEqual([`${id}: ${said}`]);
			wait(0);
		}
		expect(looks()).toEqual([]);
	};
	wait(midnight - 1_800_003_600_000);
	expect(due()).toBe(midnight);
	oneByOne('every note');
	expect(due()).toBe(midnight + 86_400_000);

	for (const id of ids) core.subscribe(anna, view('Group.asFile()', { id }));
	note('Family.md');
	wait();
	oneByOne('holders');
	expect(due()).toBeNull();
	// With work enough, all of them at once.
	subs.batchWork = 1_000_000;
	note('Old/Family.md');
	wait();
	expect(looks()).toEqual(ids.map((id) => `${id}: holders`));
});

test('views from before the names were kept have their first look one after another, however many names change', () => {
	const { core, anna, note, wait, looks, due, fromBeforeNames } = vault();
	const ids = ['a', 'b', 'c', 'd'];
	for (const id of ids) core.subscribe(anna, { id, filter: 'Kind == "event"' });
	fromBeforeNames();
	note('Notes/One.md');
	wait();
	for (const id of ids) {
		expect(looks()).toEqual([`${id}: every note`]);
		note(`Notes/After ${id}.md`);
		wait(FIRST_LOOKS_APART_MS);
	}
	expect(looks()).toEqual([]);
	expect(due()).toBeNull();
});

test('a place is found for each view by who asks, the names it reads places from, and the folder of the link', () => {
	const { core, anna, basia, note, wait } = vault();
	const event = note('Calendar/Standup.md', '---\nLocation: "[[Work]]"\n---\n');
	core.setPathSetting(anna, 'folder', 'Closed', 'hidden');
	note('Closed/Work.md', '---\nLocation: Vestergade 2\n---\n');
	wait(3_600_000);
	const calendar: SubscriptionSpec = { id: 'cal', filter: 'file.inFolder("Calendar")' };
	const place = (who: Principal, id = 'cal') => core.subscription(who, id).items.map((i) => (i as { linkedLocation?: { address: string } }).linkedLocation?.address ?? null);
	for (const who of [anna, basia]) core.subscribe(who, calendar);
	// One save, looked at for both.
	core.widgetCommand(anna, { t: 'set-properties', fileId: event.fileId, set: { Note: 'x' } });
	expect([place(anna), place(basia)]).toEqual([['Vestergade 2'], [null]]);

	// Only a note with a place goes by its alias, and this one's is under another name.
	note('Offices.md', '---\naliases: Head Office\nVenue: Nygade 1\n---\n');
	core.subscribe(anna, { ...calendar, id: 'venues', locationProps: ['Venue'] });
	core.widgetCommand(anna, { t: 'set-properties', fileId: event.fileId, set: { Location: '[[Head Office]]' } });
	expect([place(anna, 'venues'), place(anna)]).toEqual([['Nygade 1'], [null]]);

	// Of two notes of one name, the one beside the link.
	for (const town of ['Aarhus', 'Odense']) {
		note(`${town}/Station.md`, `---\nLocation: ${town} C\n---\n`);
		note(`${town}/Trip.md`, '---\nLocation: "[[Station]]"\n---\n');
	}
	core.subscribe(anna, { id: 'trips', filter: 'file.name == "Trip.md" || file.name == "Trip"' });
	expect(place(anna, 'trips').sort()).toEqual(['Aarhus C', 'Odense C']);
});

test('a place whose name has a capital outside A–Z is found, when it’s made and when the link is', () => {
	const { core, anna, note } = vault();
	note('Calendar/Visit.md', '---\nLocation: "[[Århus]]"\n---\n');
	core.subscribe(anna, { id: 'cal', filter: 'file.inFolder("Calendar")' });
	const places = () => core.subscription(anna, 'cal').items.map((i) => (i as { linkedLocation?: { address: string } }).linkedLocation?.address ?? null);
	expect(places()).toEqual([null]);
	note('Towns/Århus.md', '---\nLocation: Banegårdspladsen 1\n---\n');
	expect(places()).toEqual(['Banegårdspladsen 1']);
	note('Calendar/Again.md', '---\nLocation: "[[towns/århus]]"\n---\n');
	expect(places()).toEqual(['Banegårdspladsen 1', 'Banegårdspladsen 1']);
});

test('a note that asks for another name leaves the names of the others kept', () => {
	const { core, anna, note, wait, settle, stands } = vault();
	note('People/Bo.md', group('Family'));
	core.subscribe(anna, view('Group.asFile()'));
	note('People/Cy.md', group('Kin'));
	settle();
	note('Family.md');
	wait();
	expect(stands('view').paths).toEqual(['People/Bo.md']);
});

test('a look that ran out of work keeps the names of the notes it didn’t get to', () => {
	const { core, anna, note, wait, settle, looks, due } = vault();
	const { subs } = core as unknown as { subs: { batchWork: number } };
	for (let i = 0; i < 20; i++) note(`People/${i}.md`, group(`Group ${i}`));
	settle();
	core.subscribe(anna, view('Group.asFile() || Due == today()'));
	const enough = subs.batchWork;
	subs.batchWork = 1;
	wait(due()! - 1_800_003_600_000);
	expect(looks()).toEqual(['view: every note']);
	subs.batchWork = enough;
	for (const name of ['Group 0', 'Group 19']) {
		note(`${name}.md`);
		wait();
		expect(looks()).toEqual(['view: holders']);
	}
});

test('a name that changes just before a midnight at which the clock changes doesn’t take the day’s look away either', () => {
	const { core, anna, note, waitUntil, stands, due } = vault();
	// In Santiago the 5th of September begins at one o'clock.
	waitUntil('2027-09-04T16:00:00Z');
	core.subscribe(anna, view('Group.asFile() || Due == today()', { zone: 'America/Santiago' }));
	note('People/Cy.md', '---\nDue: 2027-09-05\n---\n');
	note('People/Bo.md', group('Family'));
	const midnight = Date.parse('2027-09-05T04:00:00Z');
	waitUntil('2027-09-05T03:30:00Z');
	expect(due()).toBe(midnight);
	note('Family.md');
	waitUntil('2027-09-05T03:31:00Z');
	expect([stands('view').paths, due()]).toEqual([['People/Bo.md'], midnight]);
	waitUntil('2027-09-05T03:59:30Z');
	note('Old/Family.md');
	waitUntil('2027-09-05T04:00:00Z');
	expect(stands('view').paths).toEqual(['People/Bo.md', 'People/Cy.md']);
	expect(due()).toBe(Date.parse('2027-09-06T03:00:00Z'));
});

test.each([
	[
		'a file made beside one they don’t see',
		'Report',
		(v: ReturnType<typeof vault>, isThere: boolean) => {
			const own = v.note(isThere ? 'Notes/Report.md' : 'Notes/Other.md');
			v.core.setPathSetting(v.anna, 'file', own.fileId, 'hidden');
			return () => void v.note('Notes/Report (draft).md');
		}
	],
	[
		'an alias a note gets as it is made Private',
		'Codename',
		(v: ReturnType<typeof vault>, isThere: boolean) => {
			const plan = v.note('Open/Plan.md', 'Words');
			return () => void v.core.widgetCommand(v.anna, { t: 'set-properties', fileId: plan.fileId, set: { Private: true, aliases: isThere ? 'Codename' : 'Else' } });
		}
	]
])('a view is looked at only for files its reader sees: %s', (_, place, change) => {
	const [there, not] = [true, false].map((isThere) => {
		const v = vault();
		v.note('Calendar/E.md', `---\nLocation: "[[${place}]]"\n---\n`, v.basia);
		const then = change(v, isThere);
		v.settle();
		// Whenever the event is looked at after an hour, it has left the view.
		const until = new Date(1_800_003_600_000 + 60_000).toISOString().slice(0, 19).replace('T', ' ');
		v.core.subscribe(v.basia, view(`file.inFolder("Calendar") && now() < date("${until}")`));
		expect(v.stands('view', v.basia).paths).toEqual(['Calendar/E.md']);
		v.wait(180_000);
		then();
		v.settle();
		return v.stands('view', v.basia).version;
	});
	expect(there).toBe(not);
});

test('a place found by an alias ends as its note is made Private, whatever alias it has by then', () => {
	const { core, anna, basia, note, settle } = vault();
	const office = note('Offices.md', '---\naliases: Head Office\nLocation: Nygade 1\n---\n');
	note('Calendar/Visit.md', '---\nLocation: "[[Head Office]]"\n---\n');
	settle();
	core.subscribe(basia, { id: 'cal', filter: 'file.inFolder("Calendar")' });
	const place = () => (core.subscription(basia, 'cal').items[0] as { linkedLocation?: { address: string } }).linkedLocation?.address ?? null;
	expect(place()).toBe('Nygade 1');
	core.widgetCommand(anna, { t: 'set-properties', fileId: office.fileId, set: { Private: true, aliases: 'Old Office' } });
	expect(place()).toBeNull();
});

test('a target that is given the wanted name, or saved, or moved where somebody doesn’t see it', () => {
	const { core, anna, basia, note, move, wait, settle, stands, looks, due } = vault();
	core.setPathSetting(anna, 'folder', 'Closed', 'hidden');
	note('People/Bo.md', group('Family'));
	const kin = note('Groups/Kin.md');
	settle();
	core.subscribe(basia, view('Group.asFile()'));
	const family = move(kin, 'Groups/Family.md');
	wait();
	expect([looks(), stands('view', basia).paths]).toEqual([['view: holders'], ['People/Bo.md']]);

	core.widgetCommand(anna, { t: 'set-properties', fileId: family.fileId, set: { Note: 'x' } });
	expect(due()).toBeNull();

	const { version } = core.commit(anna, [{ op: 'rename', fileId: family.fileId, to: 'Closed/Family.md', base: family.version }], [], null, false, true)[0] as { version: number };
	expect(version).toBeGreaterThan(family.version);
	wait();
	expect(stands('view', basia).paths).toEqual([]);

	// Anna goes on seeing one that is closed to Basia alone.
	const again = note('Groups/Family.md');
	settle();
	wait();
	core.subscribe(anna, view('Group.asFile()', { id: 'annas' }));
	expect(stands('view', basia).paths).toEqual(['People/Bo.md']);
	looks();
	core.setPathSetting(anna, 'file', again.fileId, 'hidden');
	wait();
	expect([looks(), stands('view', basia).paths, stands('annas').paths]).toEqual([['view: holders'], [], ['People/Bo.md']]);
});

test('a note that asks for a name doesn’t make a view from before the names were kept know them all', () => {
	const { core, sql, anna, note, wait, settle, stands, fromBeforeNames } = vault();
	note('People/Bo.md', group('Family'));
	settle();
	core.subscribe(anna, view('Group.asFile()'));
	fromBeforeNames();
	// Its look isn't due yet as this one is saved.
	const { fileId } = note('People/Cy.md');
	core.widgetCommand(anna, { t: 'set-properties', fileId, set: { Group: '[[Kin]]' } });
	sql.run('UPDATE subscriptions SET recheck_at = NULL');
	sql.run("DELETE FROM sub_deps WHERE dep_id LIKE 'due:%'");
	note('Family.md');
	wait();
	expect(stands('view').paths).toEqual(['People/Bo.md']);
});

test('views of heavy filters due together: each has the work of a new one, and what it took counts for the tick', () => {
	const { core, anna, note, settle, wait, stands, looks, due } = vault();
	const { subs } = core as unknown as { subs: { batchWork: number; budgets: Map<string, { left: number }> } };
	const files = 20;
	for (let i = 0; i < files; i++) note(`Notes/${i}.md`, '[[Family]]\n');
	settle();
	const heavy = `file("Family") && [${Array.from({ length: 100 }, (_, i) => i).join(',')}].map(value * 2 + file.name.length).filter(value > 0).length < 0`;
	const ids = ['a', 'b', 'c'];
	for (const id of ids) core.subscribe(anna, view(heavy, { id }));
	note('Family.md');
	settle();
	for (; due() !== null; ) wait(0);
	looks();
	// What one of them takes, far more than its files count for.
	const [{ left }] = subs.budgets.values();
	const took = subs.batchWork - left;
	expect(took).toBeGreaterThan(files * 250 * 4);
	subs.batchWork = Math.ceil(took * 1.5);
	note('Old/Family.md');
	settle();
	expect(looks()).toEqual(['a: holders', 'b: holders']);
	wait(0);
	expect(looks()).toEqual(['c: holders']);
	for (const id of ids) expect([stands(id).paths, core.subscription(anna, id).skipped]).toEqual([[], []]);
});

test('a place by an alias with a slash in it', () => {
	const { core, anna, note } = vault();
	note('Calendar/Visit.md', '---\nLocation: "[[Office North/South]]"\n---\n');
	core.subscribe(anna, { id: 'cal', filter: 'file.inFolder("Calendar")' });
	const place = () => (core.subscription(anna, 'cal').items[0] as { linkedLocation?: { address: string } }).linkedLocation?.address ?? null;
	expect(place()).toBeNull();
	note('Offices.md', '---\naliases: Office North/South\nLocation: Nygade 1\n---\n');
	expect(place()).toBe('Nygade 1');
});

/** What the server says when a look fails, instead of the console. */
function reported(during: () => void): string[] {
	const real = console.error;
	const said: string[] = [];
	console.error = (what: string) => void said.push(what);
	try {
		during();
	} finally {
		console.error = real;
	}
	return said;
}

test('a look that fails shortly before a view’s midnight is made again at midnight', () => {
	const { core, anna, note, wait, waitUntil, settle, due } = vault();
	settle();
	core.subscribe(anna, view('Due == today() || Group.asFile()'));
	note('People/Bo.md', group('Family'));
	waitUntil('2027-01-15T23:40:00Z');
	note('Family.md');
	const { subs } = core as unknown as { subs: { evaluate: (sub: unknown, row: { path: string }) => unknown } };
	const real = subs.evaluate.bind(subs);
	subs.evaluate = (sub, row) => {
		if (row.path === 'People/Bo.md') throw new Error('it fails');
		return real(sub, row);
	};
	expect(reported(() => wait())).toHaveLength(1);
	expect(due()).toBe(Date.parse('2027-01-16T00:00:00Z'));
});

test('a look that fails leaves its view as it was, and it is looked at again later; the others have their turns', () => {
	const { core, sql, anna, note, wait, settle, stands, looks, due } = vault();
	for (let i = 0; i < 6; i++) note(`People/${i}.md`, group('Family'));
	note('Friends.md');
	settle();
	for (const id of ['a', 'b']) core.subscribe(anna, view('Group.asFile()', { id }));
	const { subs } = core as unknown as { subs: { tick: () => void; evaluate: (sub: { row: { sub_id: string } }, row: { path: string }) => unknown; drain: () => { change: { id: string; version: number; added: { path: string }[] } }[] } };
	const told: ReturnType<typeof subs.drain> = [];
	const drain = subs.drain.bind(subs);
	const added = (id: string) => told.filter(({ change }) => change.id === id).map(({ change }) => change.added.map((item) => item.path).sort());
	note('Family.md');
	// Not sent yet as the look fails.
	const tick = subs.tick.bind(subs);
	subs.drain = () => [];
	subs.tick = () => {
		tick();
		subs.drain = () => (told.push(...drain()), []);
	};
	note('People/Di.md', group('Friends'));

	const tables = () => ['sub_items', 'sub_removed', "sub_deps WHERE sub_id = 'a' AND dep_id NOT LIKE 'due:%' --"].map((table) => sql.all(`SELECT * FROM ${table} WHERE sub_id = 'a'`));
	const before = [tables(), stands('a')];
	const real = subs.evaluate.bind(subs);
	let looked = 0;
	subs.evaluate = (sub, row) => {
		if (sub.row.sub_id === 'a' && /\d\.md$/.test(row.path) && ++looked === 4) throw new Error('half-way');
		return real(sub, row);
	};
	expect(reported(() => wait())).toEqual(['[oxidian-server] looking at standing view a again failed']);
	expect(looks()).toEqual(['a: holders', 'b: holders']);
	expect([tables(), stands('a')]).toEqual(before);
	expect([stands('b').paths, stands('b').paths.length]).toEqual([added('b')[0], 7]);
	expect(added('a')).toEqual([['People/Di.md']]);

	// Not at once, or no request would get past it; meanwhile it goes on as ever.
	subs.evaluate = real;
	expect(due()).toBe(1_800_003_600_000 + NAMES_WAIT_MS + NAMES_WAIT_ALL_MS);
	told.splice(0);
	note('People/6.md', group('Family'));
	core.deliverSubs();
	expect(added('a')).toEqual([['People/6.md']]);
	wait(NAMES_WAIT_ALL_MS);
	expect(looks()).toEqual(['a: every note']);
	expect(stands('a').paths).toEqual(stands('b').paths);
	expect(due()).toBeNull();
});

test('a view that can’t be read for a while is right again once it can', () => {
	const { core, sql, anna, note, wait, stands, looks, due, rewrite } = vault();
	note('Friends.md');
	note('People/Al.md', group('Friends'));
	note('People/Bo.md', group('Family'));
	core.subscribe(anna, view('Group.asFile() || Due == today()'));
	core.subscribe(anna, view('Group.asFile()', { id: 'undated' }));
	const names = () => sql.all("SELECT sub_id, dep_id FROM sub_deps WHERE file_id = '' AND dep_id NOT LIKE 'due:%' ORDER BY 1, 2");
	const held = () => sql.all<{ path: string }>('SELECT path FROM sub_items JOIN files USING (file_id)').map(({ path }) => path);
	const midnight = due()!;
	const kept = names();
	expect(kept.length).toBeGreaterThan(2);
	const tooLong = `Group.asFile()${' '.repeat(500_000)}`;
	rewrite('Group.asFile()', tooLong);
	expect(() => stands('view')).toThrow();
	const day = new Date(midnight + 86_400_000).toISOString().slice(0, 10);
	note('People/Cy.md', `---\nDue: ${day}\n---\n`);
	note('People/Di.md', group('Friends'));
	note('Family.md');
	// It keeps what it held, and has nothing to find, however many names change.
	expect(due()).toBe(midnight);
	wait(midnight - 1_800_000_000_000);
	expect(looks().sort()).toEqual(['undated: every note', 'view: every note']);
	expect(held()).toEqual(['People/Al.md', 'People/Al.md']);
	expect([due(), names()]).toEqual([midnight + 86_400_000, kept]);

	rewrite(tooLong, 'Group.asFile()');
	// Whatever comes first, a midnight or a name, it's looked at as a whole.
	core.unsubscribe(anna, 'view');
	note('Old/Family.md');
	wait();
	expect(looks()).toEqual(['undated: every note']);
	expect(stands('undated').paths).toEqual(['People/Al.md', 'People/Bo.md', 'People/Di.md']);
	expect(due()).toBeNull();
});

test('… and one that goes by the date, at the next midnight', () => {
	const { core, anna, note, wait, stands, due, rewrite } = vault();
	core.subscribe(anna, view('Due == today()'));
	const midnight = due()!;
	const tooLong = `Due == today()${' '.repeat(500_000)}`;
	rewrite('Due == today()', tooLong);
	note('People/Cy.md', `---\nDue: ${new Date(midnight + 86_400_000).toISOString().slice(0, 10)}\n---\n`);
	wait(midnight - 1_800_000_000_000);
	rewrite(tooLong, 'Due == today()');
	expect(due()).toBe(midnight + 86_400_000);
	wait(86_400_000);
	expect(stands('view').paths).toEqual(['People/Cy.md']);
	expect(due()).toBe(midnight + 2 * 86_400_000);
});
