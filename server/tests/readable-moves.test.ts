import { expect, test } from 'bun:test';
import type { Principal } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';

/**
 * A move that no device saw, or that was made by one that hadn't caught up, is no word of its owner's to open a file to whoever couldn't
 * see it (left-closed.ts). To whoever could, only to read it perhaps, it's a move like any other. A move of somebody else's file is that one's change,
 * seen or not.
 */

type Level = 'hidden' | 'read' | 'edit';
type How = 'seen' | 'unseen' | 'behind';

function vault() {
	const sql = bunSql();
	const clock = { now: 1_800_000_000_000 };
	const core = new VaultCore(sql, { conns: () => [], now: () => clock.now, noteLogMs: 0 });
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const anna = as(core.setup('Anna', 'Laptop', 'key of Anna'));
	const join = (name: string) => as(core.claim(core.invite(anna, 'person'), name, name, `key of ${name}`));
	const v = {
		core,
		anna,
		join,
		wait(ms = 31_000) {
			clock.now += ms;
			core.tick();
		},
		/** Anna's rules: a folder, for whom, and what they may do there. */
		rules: (...rules: [folder: string, who: 'everyone' | string[], level: Level][]) => v.rulesOf(anna, ...rules),
		rulesOf: (who: Principal, ...rules: [folder: string, who: 'everyone' | string[], level: Level][]) =>
			core.setRules(who, rules.map(([folder, who, level], i) => ({ id: `r${i}`, filter: `file.inFolder("${folder}")`, who, level }))),
		note(path: string, text = path, by = anna) {
			expect(core.commit(by, [{ op: 'note', path, update: noteOf(`${text}\n`), mtime: 1 }], [], null, false, true)[0]).toMatchObject({ ok: true });
			v.wait();
			v.wait();
		},
		/** As a program does that was given an access to the vault. */
		helper(): Principal {
			const { agentId } = core.agentCreate(anna, { name: 'Helper', folders: [{ path: '', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 30 }, 'key of Helper');
			const { person, device } = core.agentSignIn(agentId, 'key of Helper', { name: 'machine' });
			return { vault: 'v', person, device };
		},
		write(who: Principal, path: string, text: string) {
			(core as unknown as { setNoteText(p: Principal, id: string, text: string): void }).setNoteText(who, v.file(path).fileId, `${text}\n`);
			v.wait();
			v.wait();
		},
		picture(path: string, by = anna) {
			const hash = path.length.toString(16).padStart(64, 'a');
			core.chunkPresent(by, hash, 5);
			expect(core.commit(by, [{ op: 'put', path, base: null, hash, size: 5, mtime: 1, chunks: [{ hash, size: 5 }] }], [], null, false, true)[0]).toMatchObject({ ok: true });
			v.wait();
		},
		file: (path: string) => core.snapshot(anna).files.find((file) => file.path === path)!,
		move: (from: string, to: string, how: How = 'seen', by = anna) => v.moveAll([[from, to]], how, by),
		moveAll(files: [from: string, to: string][], how: How, by = anna) {
			const said = how === 'unseen' ? { unseen: true } : { read: how === 'seen' ? core.changes(by, 0).next : 0 };
			const ops = files.map(([from, to]) => ({ op: 'rename' as const, fileId: v.file(from).fileId, to, base: v.file(from).version, ...said }));
			expect(core.commit(by, ops, [], null, false, true).map((r) => r.ok)).toEqual(files.map(() => true));
		},
		/** What somebody may do with each file. */
		has: (who: Principal) => Object.fromEntries(core.snapshot(who).files.map(({ path, level }) => [path, level]).sort()),
		held: (who = anna) => core.heldFiles(who).map(({ path, reason }) => [path, reason])
	};
	return v;
}

const MOVES = [
	['a move by a device that knows all there is', 'seen'],
	['one that no device saw', 'unseen'],
	['one by a device that hadn’t caught up', 'behind']
] as const;

for (const [name, how] of MOVES) {
	test(`${name}, of a file that others could only read: they may write in it after the wait, nobody waits for more`, () => {
		const v = vault();
		const basia = v.join('Basia');
		v.rules(['Handbook', 'everyone', 'read']);
		v.note('Handbook/one.md');
		expect(v.has(basia)).toEqual({ 'Handbook/one.md': 'read' });
		v.move('Handbook/one.md', 'Open/one.md', how);
		expect([v.has(basia), v.held()]).toEqual([{ 'Open/one.md': 'read' }, []]);
		v.wait();
		expect([v.has(basia), v.has(v.join('Cleo')), v.held()]).toEqual([{ 'Open/one.md': 'edit' }, { 'Open/one.md': 'edit' }, []]);
	});

	test(`${name}, in a vault that nobody else is in yet: whoever is invited next gets it as they would have`, () => {
		const v = vault();
		v.rules(['Handbook', 'everyone', 'read']);
		v.note('Handbook/one.md');
		v.move('Handbook/one.md', 'Open/one.md', how);
		v.wait();
		expect([v.has(v.join('Basia')), v.held()]).toEqual([{ 'Open/one.md': 'edit' }, []]);
	});

	test(`${name}, of a picture and of the note that shows it`, () => {
		const v = vault();
		const basia = v.join('Basia');
		v.rules(['Handbook', 'everyone', 'read']);
		v.picture('Handbook/plan.png');
		v.note('Handbook/one.md', 'the plan ![[plan.png]]');
		expect(v.has(basia)).toEqual({ 'Handbook/one.md': 'read', 'Handbook/plan.png': 'read' });
		for (const file of ['one.md', 'plan.png']) {
			v.move(`Handbook/${file}`, `Open/${file}`, how);
			v.wait();
			v.wait();
		}
		const all = { 'Open/one.md': 'edit', 'Open/plan.png': 'edit' };
		expect([v.has(basia), v.has(v.join('Cleo')), v.held()]).toEqual([all, all, []]);
	});
}

for (const [name, how] of MOVES) {
	test(`${name}, of a picture that they could only read to where a note that they may write in shows it`, () => {
		const v = vault();
		const basia = v.join('Basia');
		v.rules(['Handbook', 'everyone', 'read']);
		v.picture('Pictures/Old/plan.png');
		v.picture('Pictures/plan.png');
		v.note('Open/two.md', 'the plan ![[plan.png]]');
		v.note('Handbook/one.md', 'the old plan ![[Pictures/Old/plan.png]]');
		expect(v.has(basia)).toMatchObject({ 'Pictures/Old/plan.png': 'read', 'Pictures/plan.png': 'edit' });
		v.move('Pictures/Old/plan.png', 'plan.png', how);
		v.wait();
		expect([v.has(basia)['plan.png'], v.has(v.join('Cleo'))['plan.png'], v.held()]).toEqual(['edit', 'edit', []]);
	});
}

for (const [name, how] of MOVES.slice(1)) {
	test(`${name}, of a picture that nobody could see to where a note that they can read shows it: it waits`, () => {
		const v = vault();
		const basia = v.join('Basia');
		v.rules(['Diary', 'everyone', 'hidden']);
		v.picture('Pictures/Old/plan.png');
		v.picture('Pictures/plan.png');
		v.note('Open/two.md', 'the plan ![[plan.png]]');
		v.note('Diary/one.md', 'the old plan ![[Pictures/Old/plan.png]]');
		const before = { 'Open/two.md': 'edit', 'Pictures/plan.png': 'edit' };
		expect(v.has(basia)).toEqual(before);
		v.move('Pictures/Old/plan.png', 'plan.png', how);
		v.wait();
		v.wait();
		expect(v.has(basia)).not.toHaveProperty(['plan.png']);
		expect(v.held()).toContainEqual(['plan.png', 'held']);
		expect(v.has(v.join('Cleo'))).not.toHaveProperty(['plan.png']);
	});

	test(`${name}, in a vault that nobody else is in yet, from where they couldn’t have seen it: whoever is invited next doesn’t get it`, () => {
		const v = vault();
		v.rules(['Diary', 'everyone', 'hidden']);
		v.note('Diary/one.md');
		v.move('Diary/one.md', 'Open/one.md', how);
		v.wait();
		expect([v.has(v.join('Basia')), v.held()]).toEqual([{}, [['Open/one.md', 'was-closed']]]);
	});

	test(`${name}, of a file that one can read and another can’t see: that one waits`, () => {
		const v = vault();
		const [basia, cleo] = [v.join('Basia'), v.join('Cleo')];
		v.rules(['Handbook', 'everyone', 'read'], ['Handbook', [cleo.person], 'hidden']);
		v.note('Handbook/one.md');
		v.move('Handbook/one.md', 'Open/one.md', how);
		v.wait();
		expect([v.has(basia), v.has(cleo), v.held()]).toEqual([{ 'Open/one.md': 'edit' }, {}, [['Open/one.md', 'was-closed']]]);
		// It goes on waiting for her, whatever else is done with it.
		v.move('Open/one.md', 'Work/one.md');
		v.wait();
		expect([v.has(basia), v.has(cleo), v.held()]).toEqual([{ 'Work/one.md': 'edit' }, {}, [['Work/one.md', 'was-closed']]]);
		v.core.release(v.anna, v.file('Work/one.md').fileId);
		v.wait();
		expect([v.has(basia), v.has(cleo), v.held()]).toEqual([{ 'Work/one.md': 'edit' }, { 'Work/one.md': 'edit' }, []]);
	});

	test(`${name}, from where nobody could see it to where they can read it: everybody waits, for all of it`, () => {
		const v = vault();
		const basia = v.join('Basia');
		v.rules(['Handbook', 'everyone', 'read'], ['Diary', 'everyone', 'hidden']);
		v.note('Diary/one.md');
		for (const [from, to] of [['Diary', 'Handbook'], ['Handbook', 'Open']]) {
			v.move(`${from}/one.md`, `${to}/one.md`, how);
			v.wait();
			expect([v.has(basia), v.held()]).toEqual([{}, [[`${to}/one.md`, 'was-closed']]]);
		}
		expect(v.has(v.join('Cleo'))).toEqual({});
	});
}

for (const [name, how] of MOVES) {
	test(`${name}, of a file that is about to open to them, to read: it opens then, as its new place has it`, () => {
		const v = vault();
		const basia = v.join('Basia');
		v.rules(['Handbook', 'everyone', 'hidden']);
		v.note('Handbook/one.md');
		v.rules(['Handbook', 'everyone', 'read']);
		v.wait(5_000);
		v.move('Handbook/one.md', 'Open/one.md', how);
		expect(v.has(basia)).toEqual({});
		v.wait();
		expect([v.has(basia), v.has(v.join('Cleo')), v.held()]).toEqual([{ 'Open/one.md': 'edit' }, { 'Open/one.md': 'edit' }, []]);
	});

	test(`${name}, by somebody else: it goes by their own rights, and what more it would let others do waits for the owner`, () => {
		const v = vault();
		const [basia, cleo] = [v.join('Basia'), v.join('Cleo')];
		v.rules(['Handbook', [cleo.person], 'read'], ['Team', 'everyone', 'read']);
		v.picture('Handbook/plan.png');
		v.note('Handbook/one.md');
		v.move('Handbook/plan.png', 'Open/plan.png', how, basia);
		v.move('Handbook/one.md', 'Open/one.md', how, basia);
		v.wait();
		expect(v.has(cleo)).toEqual({ 'Open/one.md': 'read', 'Open/plan.png': 'read' });
		expect(v.held().map(([path]) => path)).toEqual(['Open/one.md', 'Open/plan.png']);
		// Less, they get at once.
		v.move('Open/one.md', 'Team/one.md', how, basia);
		expect(v.has(basia)).toMatchObject({ 'Team/one.md': 'read' });
	});

	test(`${name}, by somebody else, of a file that is about to open: it opens as its owner has it`, () => {
		const v = vault();
		const [basia, cleo] = [v.join('Basia'), v.join('Cleo')];
		v.rules(['Handbook', [cleo.person], 'hidden']);
		v.note('Handbook/one.md');
		v.rules(['Handbook', [cleo.person], 'read']);
		v.wait(5_000);
		v.move('Handbook/one.md', 'Open/one.md', how, basia);
		expect(v.has(cleo)).toEqual({});
		v.wait();
		v.wait();
		expect(v.has(cleo)).toEqual({ 'Open/one.md': 'read' });
	});

	test(`${name}, by a program: whoever is invited next waits for the owner too`, () => {
		const v = vault();
		const helper = v.helper();
		v.rules(['Handbook', 'everyone', 'read']);
		v.note('Handbook/one.md');
		v.move('Handbook/one.md', 'Open/one.md', how, helper);
		v.wait();
		expect(v.held().map(([path]) => path)).toEqual(['Open/one.md']);
		expect(v.has(v.join('Cleo'))).toEqual({});
	});

	test(`${name}, by somebody else, of a note that shows a picture: that stays as its owner has it`, () => {
		const v = vault();
		const basia = v.join('Basia');
		v.rules(['Handbook/Fixed', 'everyone', 'read']);
		v.picture('Handbook/plan.png');
		v.picture('Open/plan.png');
		v.note('Handbook/Fixed/one.md', 'the plan ![[../plan.png]]');
		v.note('Open/two.md', 'the plan ![[plan.png]]');
		const has = v.has(basia)['Handbook/plan.png'];
		v.move('Open/two.md', 'Handbook/two.md', how, basia);
		v.wait();
		expect([has, v.has(basia)['Handbook/plan.png'], v.held()]).toEqual(['read', 'read', [['Handbook/plan.png', 'held']]]);
	});

	test(`${name}, of files of several people at once: each goes by whose it is`, () => {
		const v = vault();
		const [basia, cleo] = [v.join('Basia'), v.join('Cleo')];
		v.rules(['Handbook', [cleo.person], 'read']);
		v.rulesOf(basia, ['Handbook', [cleo.person], 'read']);
		v.note('Handbook/one.md');
		v.note('Handbook/two.md', 'two', basia);
		expect(v.has(cleo)).toEqual({ 'Handbook/one.md': 'read', 'Handbook/two.md': 'read' });
		v.moveAll([['Handbook/one.md', 'Open/one.md'], ['Handbook/two.md', 'Open/two.md']], how);
		v.wait();
		expect([v.has(cleo), v.held(), v.held(basia).map(([path]) => path)]).toEqual([{ 'Open/one.md': 'edit', 'Open/two.md': 'read' }, [], ['Open/two.md']]);
	});
}

test('one that no device saw, of somebody else’s picture with the name of one of hers: whoever is invited next waits for hers', () => {
	const v = vault();
	const basia = v.join('Basia');
	v.rules(['Diary', 'everyone', 'hidden']);
	v.picture('Pictures/plan.png');
	v.picture('Open/plan.png', basia);
	v.note('Diary/one.md', 'the plan ![[plan.png]]');
	v.note('Open/two.md', 'the plan ![[plan.png]]');
	v.move('Open/plan.png', 'Open/other.png', 'unseen');
	v.wait();
	expect(v.held()).toEqual([['Pictures/plan.png', 'held']]);
	expect(v.has(v.join('Cleo'))).toEqual({ 'Open/other.png': 'edit', 'Open/two.md': 'edit' });
});

const FIXED = [{ id: 'r', filter: 'file.hasTag("fixed")', who: 'everyone' as const, level: 'read' as const }];

test('what somebody else’s change would let them do still waits for the owner', () => {
	const v = vault();
	const [basia, helper] = [v.join('Basia'), v.helper()];
	v.core.setRules(v.anna, FIXED);
	v.picture('Pictures/Old/plan.png');
	v.picture('Pictures/plan.png');
	v.note('Open/one.md', 'the old plan ![[Pictures/Old/plan.png]] #fixed');
	v.note('Open/two.md', 'the plan ![[plan.png]]');
	const has = { 'Open/one.md': 'read', 'Open/two.md': 'edit', 'Pictures/Old/plan.png': 'read', 'Pictures/plan.png': 'edit' };
	expect(v.has(basia)).toEqual(has);
	v.write(helper, 'Open/two.md', 'the plan ![[plan.png]], and the old one ![[Pictures/Old/plan.png]]');
	expect(v.has(basia)).toEqual(has);
	v.write(helper, 'Open/one.md', 'the old plan ![[Pictures/Old/plan.png]]');
	expect([v.has(basia), v.has(v.join('Cleo'))]).toEqual([has, { 'Open/two.md': 'edit', 'Pictures/Old/plan.png': 'read', 'Pictures/plan.png': 'edit' }]);
	expect(v.held()).toEqual([['Open/one.md', 'held'], ['Pictures/Old/plan.png', 'held']]);
});

test('so it does for whoever is invited next, in a vault that nobody else is in yet', () => {
	const v = vault();
	const helper = v.helper();
	v.core.setRules(v.anna, FIXED);
	v.note('Open/one.md', 'one #fixed');
	v.write(helper, 'Open/one.md', 'one');
	expect([v.held(), v.has(v.join('Basia'))]).toEqual([[['Open/one.md', 'held']], {}]);
});
