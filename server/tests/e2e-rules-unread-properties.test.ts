import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import type { VaultCore } from '../src/core/vault';
import { joinAgent, makeAgent } from './agent-harness';
import { online, sentText, until, World, type TestDevice } from './harness';

/**
 * Sharing rules and notes whose properties can't be read. A rule that can be answered without them is asked as ever. One that can't counts as
 * hiding the note when it is saved, or the note gets another place; while its properties are typed it doesn't, so the note doesn't
 * come and go for the others. Two people, each at their own device.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let core: VaultCore;

type Db = { all<T>(q: string, ...a: unknown[]): T[] };
const db = () => (core as unknown as { sql: Db }).sql;
const fileId = (path: string) => db().all<{ file_id: string }>('SELECT file_id FROM files WHERE path = ? AND deleted = 0', path)[0]!.file_id;
const isUnread = (id: string) => 'error' in JSON.parse(db().all<{ facts: string | null }>('SELECT facts FROM files WHERE file_id = ?', id)[0]!.facts ?? '{}');
const levelOf = (path: string, d = basia) => db().all<{ level: string }>('SELECT level FROM access WHERE file_id = ? AND person_id = ?', fileId(path), d.info.personId)[0]?.level;
const has = (path: string, d = basia) => d.fs.files.has(path);

type Rules = Parameters<TestDevice['engine']['api']['setRules']>[0];
const hides = (filter: unknown, id = 'r1') => ({ id, filter, who: 'everyone', level: 'hidden' }) as Rules[number];
const setRules = async (...rules: Rules) => {
	await arthur.engine.api.setRules(rules);
	await world.settle(2, false);
};
/** The quiet time after which what its owner opens is open to others. */
async function quiet(): Promise<void> {
	world.server.advance(LIMITS.loosenQuietMs + 1000);
	await world.settle();
}
/** Why the list of what others don't get names a note, and what the Sharing view says of it, for its owner. */
async function saidOf(path: string) {
	const { entries } = await arthur.engine.api.sharingTree();
	const mine = entries.find((file) => file.path === path)?.mine;
	return { listed: (await arthur.engine.api.held()).unread.find((note) => note.path === path)?.why, unreadable: mine?.unreadable, rules: mine?.rules };
}
/** Counts how often a device hears that something waits for its person. */
const hears = (d: TestDevice) => {
	const heard = { times: 0, end: d.engine.on('waits-to-be-shared', () => void heard.times++) };
	return heard;
};
/** Counts how often files go from Basia's vault, and how often they come back. */
function watch() {
	const { files } = basia.fs;
	const seen = new Map<string, { gone: number; came: number }>();
	const of = (path: string) => seen.get(path) ?? seen.set(path, { gone: 0, came: 0 }).get(path)!;
	files.delete = (path) => {
		if (files.has(path)) of(path).gone++;
		return Map.prototype.delete.call(files, path);
	};
	files.set = (path, file) => {
		if (!files.has(path)) of(path).came++;
		return Map.prototype.set.call(files, path, file);
	};
	const end = () => {
		files.delete = Map.prototype.delete;
		files.set = Map.prototype.set;
	};
	return { of, end };
}

const TWICE = '---\nstatus: a\nstatus: b\n---\n';
/** Properties as they stand where the next line is typed: Enter, and then the line. */
const START = '---\ntitle: Trip';
/** A note's text. (Each has its own: one that is written over with the text of a closed note is held.) */
const textOf = (path: string) => `for both: ${path}\n`;
/** A note that both have, and whose properties can't be read since. */
async function broken(path: string, body = textOf(path), block = TWICE): Promise<void> {
	arthur.fs.put(path, body);
	await world.settle();
	arthur.fs.put(path, block + body);
	await world.settle();
	expect([path, isUnread(fileId(path)), levelOf(path), has(path)]).toEqual([path, true, 'edit', true]);
}

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => world.devices.every((d) => d.engine.connected));
	core = world.server.core(world.vault);
	await world.settle();
});
beforeEach(() => setRules());
afterAll(() => world.stop());

describe("a rule that is saved while a note can't be read", () => {
	test('one by the place or the name closes it, and the view names the rule', async () => {
		const long = `[[${'z'.repeat(5000)}]]\n`;
		await broken('Family/Block.md');
		await broken('Family/Link.md', textOf('Family/Link.md'), long);
		await broken('Plans of mine.md');
		await broken('Open.md');
		await setRules(hides('file.inFolder("Family")', 'folder'), hides('file.name.contains("plans")', 'name'));
		for (const [path, rule] of [['Family/Block.md', 'folder'], ['Family/Link.md', 'folder'], ['Plans of mine.md', 'name']]) {
			expect([path, levelOf(path), has(path)]).toEqual([path, 'hidden', false]);
			expect(await saidOf(path)).toEqual({ listed: undefined, unreadable: undefined, rules: [rule] });
		}
		expect([levelOf('Open.md'), has('Open.md')]).toEqual(['edit', true]);

		arthur.fs.put('Family/Block.md', `${TWICE}the word is zzmedlar\n`);
		await world.settle();
		expect(sentText(world, basia)).not.toContain('zzmedlar');
	});

	test('without the rule it stays closed until it can be read, its owner is told, and then it opens after the usual wait', async () => {
		await broken('Rooms/Attic.md');
		await setRules(hides('file.inFolder("Rooms")'));
		const heard = hears(arthur);
		await setRules();
		await quiet();
		expect(levelOf('Rooms/Attic.md')).toBe('hidden');
		await until(() => heard.times === 1);
		expect(await saidOf('Rooms/Attic.md')).toEqual({ listed: 'as-it-was', unreadable: 'as-it-was', rules: [] });
		heard.end();

		arthur.fs.put('Rooms/Attic.md', `---\nstatus: b\n---\n${textOf('Rooms/Attic.md')}`);
		await world.settle(2, false);
		expect([levelOf('Rooms/Attic.md'), has('Rooms/Attic.md')]).toEqual(['hidden', false]);
		await quiet();
		expect([levelOf('Rooms/Attic.md'), has('Rooms/Attic.md')]).toEqual(['edit', true]);
		expect(await saidOf('Rooms/Attic.md')).toEqual({ listed: undefined, unreadable: undefined, rules: [] });
	});

	test('one by a property closes it, and its owner alone is told; it opens again once it can be read and says something else', async () => {
		await broken('Told.md');
		await broken('Secret.md');
		arthur.fs.put('Whole.md', `---\nstatus: open\n---\n${textOf('Whole.md')}`);
		await world.settle();
		const [his, hers] = [hears(arthur), hears(basia)];
		const seen = watch();
		await setRules(hides('status == "secret"'));
		await until(() => his.times > 0);
		for (const path of ['Told.md', 'Secret.md']) {
			expect([path, levelOf(path), has(path)]).toEqual([path, 'hidden', false]);
			expect(await saidOf(path)).toEqual({ listed: 'as-it-was', unreadable: 'as-it-was', rules: [] });
		}
		expect((await basia.engine.api.held()).unread).toEqual([]);
		expect(hers.times).toBe(0);

		arthur.fs.put('Told.md', `---\nstatus: a\n---\n${textOf('Told.md')}`);
		arthur.fs.put('Secret.md', '---\nstatus: secret\n---\nmine\n');
		await world.settle(2, false);
		expect(levelOf('Told.md')).toBe('hidden');
		await quiet();
		expect(['Told.md', 'Secret.md'].map((path) => [levelOf(path), has(path)])).toEqual([['edit', true], ['hidden', false]]);
		expect((await saidOf('Told.md')).listed).toBeUndefined();
		expect(await saidOf('Secret.md')).toEqual({ listed: undefined, unreadable: undefined, rules: ['r1'] });
		expect([seen.of('Told.md'), seen.of('Secret.md'), seen.of('Whole.md')]).toEqual([{ gone: 1, came: 1 }, { gone: 1, came: 0 }, { gone: 0, came: 0 }]);
		for (const { end } of [his, hers, seen]) end();
	});

	test('one that hides what lacks a property, too: its owner is told of that as well', async () => {
		await broken('Lacks.md');
		await setRules(hides('!file.hasProperty("public")'));
		expect(levelOf('Lacks.md')).toBe('hidden');
		expect((await saidOf('Lacks.md')).listed).toBe('as-it-was');
	});

	test("one that the properties can't make match leaves it", async () => {
		await broken('Elsewhere.md');
		await setRules(hides({ and: ['file.inFolder("Clients")', 'status == "draft"'] }), hides('status == "draft" && file.name == "x.md"', 'r2'));
		expect([levelOf('Elsewhere.md'), has('Elsewhere.md')]).toEqual(['edit', true]);
		await setRules({ ...hides('file.inFolder("Clients") && file.hasTag("a")'), level: 'read' });
		expect(levelOf('Elsewhere.md')).toBe('edit');
	});

	test('a picture goes with the only note that shows it, and comes with it', async () => {
		arthur.fs.put('Album.md', '![[pics/fig.png]] ![[pics/pear.png]]\n');
		arthur.fs.put('Page.md', 'for both ![[pics/pear.png]]\n');
		await world.settle();
		arthur.fs.put('pics/fig.png', 'PNG fig-bytes');
		arthur.fs.put('pics/pear.png', 'PNG pear-bytes');
		await world.settle();
		arthur.fs.put('Album.md', `${TWICE}![[pics/fig.png]] ![[pics/pear.png]]\n`);
		await world.settle();
		const here = () => ['Album.md', 'pics/fig.png', 'pics/pear.png'].map((path) => has(path));
		expect(here()).toEqual([true, true, true]);
		await setRules(hides('status == "secret"'));
		expect(here()).toEqual([false, false, true]);
		arthur.fs.put('Album.md', '---\nstatus: a\n---\n![[pics/fig.png]] ![[pics/pear.png]]\n');
		await world.settle(2, false);
		expect(here()).toEqual([false, false, true]);
		await quiet();
		expect(here()).toEqual([true, true, true]);
	});
});

describe('a rule that was there', () => {
	/** Types into a note key by key through the live connection, and says after each how open it was to Basia and whether it could be read. */
	async function typed(path: string, at: number, keys: string, by = arthur) {
		const note = (await by.engine.openNote(path))!;
		const id = fileId(path);
		const states: { text: string; level: string | undefined; unread: boolean }[] = [];
		for (const [i, key] of [...keys].entries()) {
			note.text.insert(at + i, key);
			const text = note.text.toString();
			await until(() => core.segments.text(id) === text);
			states.push({ text, level: levelOf(path), unread: isUnread(id) });
		}
		await world.settle(1, false);
		note.close();
		return states;
	}
	test('typing properties that it has nothing to do with never takes the note from the others, and nobody is told anything', async () => {
		await setRules(hides('status == "secret"'), hides('file.hasTag("secret")', 'r2'));
		arthur.fs.put('Typed.md', `${START}\n---\nfor both\n`);
		await world.settle();
		const [heard, seen] = [hears(arthur), watch()];
		let unread = 0;
		let at = START.length;
		for (const line of ['\ntags: [a, "b"]', '\nabout: {of: "x", by: [y]}', '\n"and": \'c\'', '\nstatus: open']) {
			const states = await typed('Typed.md', at, line);
			expect(new Set(states.map((state) => state.level))).toEqual(new Set(['edit']));
			unread += states.filter((state) => state.unread).length;
			at += line.length;
			// (A pause as long as the wait after which others get a note back.)
			await quiet();
		}
		expect(unread).toBeGreaterThan(30);
		expect([seen.of('Typed.md'), heard.times]).toEqual([{ gone: 0, came: 0 }, 0]);
		expect(basia.fs.text('Typed.md')).toBe(arthur.fs.text('Typed.md'));
		for (const { end } of [heard, seen]) end();
	});

	test('the property it asks for closes the note once, as soon as it can be read', async () => {
		await setRules(hides('status == "secret"'));
		arthur.fs.put('Closing.md', `${START}\n---\nfor both\n`);
		await world.settle();
		const seen = watch();
		const states = await typed('Closing.md', START.length, '\nstatus: secret\nby: [me]');
		const closed = states.findIndex((state) => state.level === 'hidden');
		expect(states[closed]!.text).toContain('\nstatus: secret\n---\n');
		expect(new Set(states.slice(closed).map((state) => state.level))).toEqual(new Set(['hidden']));
		expect(states.slice(closed).some((state) => state.unread)).toBe(true);
		await quiet();
		expect([levelOf('Closing.md'), seen.of('Closing.md')]).toEqual(['hidden', { gone: 1, came: 0 }]);
		seen.end();
	});

	test("a tag in the text closes a note whose properties can't be read", async () => {
		await setRules(hides('file.hasTag("secret")'));
		await broken('Tagged.md');
		arthur.fs.put('Tagged.md', `${TWICE}${textOf('Tagged.md')}#secret/plan\n`);
		await world.settle(2, false);
		expect([levelOf('Tagged.md'), has('Tagged.md')]).toEqual(['hidden', false]);
		expect(await saidOf('Tagged.md')).toEqual({ listed: undefined, unreadable: undefined, rules: ['r1'] });
	});

	test('opening a block in a long note, or typing below an open line of it, never takes the note from the others, whoever types', async () => {
		await setRules(hides('status == "secret"'), hides('file.hasTag("secret")', 'r2'));
		const body = 'a line of a long note\n'.repeat(4000);
		arthur.fs.put('Long note.md', body);
		arthur.fs.put('Long and closed.md', `#secret\n${body}`);
		await world.settle();
		expect([has('Long note.md'), has('Long and closed.md')]).toEqual([true, false]);
		const [heard, seen] = [hears(arthur), watch()];
		for (const by of [arthur, basia]) {
			let at = 0;
			for (const [keys, unread] of [['---\n', true], ['status: open\n', true], ['---\n', false]] as const) {
				const states = await typed('Long note.md', at, keys, by);
				at += keys.length;
				expect([states.at(-1)!.unread, new Set(states.map((state) => state.level))]).toEqual([unread, new Set(['edit'])]);
			}
			// Before the line that closes the block.
			expect(await typed('Long note.md', at - '---\n'.length, 'b', by)).toMatchObject([{ unread: true, level: 'edit' }]);
			await quiet();
			expect([seen.of('Long note.md'), heard.times]).toEqual([{ gone: 0, came: 0 }, 0]);
			arthur.fs.put('Long note.md', body);
			await world.settle();
		}
		const states = await typed('Long and closed.md', 0, '---\nstatus: open\n');
		await quiet();
		expect([states.some((state) => state.unread), new Set(states.map((state) => state.level)), levelOf('Long and closed.md'), has('Long and closed.md')]).toEqual([true, new Set(['hidden']), 'hidden', false]);
		for (const { end } of [heard, seen]) end();
	});

	test("a link with no address yet leaves a note no tags in Obsidian: typing it doesn't take the note away, and a tag in the text closes it as ever", async () => {
		await setRules(hides('status == "secret"'), hides('file.hasTag("secret")', 'r2'));
		arthur.fs.put('Linked.md', `${START}\n---\nfor both #plan\n`);
		await world.settle();
		const seen = watch();
		const line = '\nsite: "[x]()"';
		const states = [...(await typed('Linked.md', START.length, line)), ...(await typed('Linked.md', START.length + line.length - 2, 'y'))];
		expect(new Set(states.map((state) => state.level))).toEqual(new Set(['edit']));
		expect(states.slice(-2).map((state) => state.unread)).toEqual([true, false]);
		expect(seen.of('Linked.md')).toEqual({ gone: 0, came: 0 });
		seen.end();

		const block = `${START}${line}\n---\n`;
		await broken('Linked too.md', '#plan\n', block);
		arthur.fs.put('Linked too.md', `${block}#plan #secret\n`);
		await world.settle(2, false);
		expect([levelOf('Linked too.md'), has('Linked too.md')]).toEqual(['hidden', false]);
		expect(await saidOf('Linked too.md')).toEqual({ listed: undefined, unreadable: undefined, rules: ['r2'] });
	});

	test("a link too long to read closes a note, as not even its text is known then, and its owner is told; it opens again once it can be read", async () => {
		await setRules(hides('status == "secret"'));
		const body = `---\nstatus: open\n---\n${textOf('Long.md')}`;
		arthur.fs.put('Long.md', body);
		await world.settle();
		expect(has('Long.md')).toBe(true);
		const heard = hears(arthur);
		arthur.fs.put('Long.md', `${body}[[${'z'.repeat(5000)}]]\n`);
		await world.settle(2, false);
		expect([levelOf('Long.md'), has('Long.md')]).toEqual(['hidden', false]);
		await until(() => heard.times === 1);
		expect((await saidOf('Long.md')).listed).toBe('long-link');
		heard.end();
		arthur.fs.put('Long.md', body);
		await world.settle(2, false);
		await quiet();
		expect([levelOf('Long.md'), has('Long.md')]).toEqual(['edit', true]);
	});

	test('a note that is moved to where only its properties could tell is closed, and its owner is told', async () => {
		await setRules(hides({ and: ['file.inFolder("Clients")', 'status == "draft"'] }));
		await broken('Offer.md');
		const heard = hears(arthur);
		await arthur.fs.rename('Offer.md', 'Clients/Offer.md');
		await arthur.engine.fileRenamed('Offer.md', 'Clients/Offer.md');
		await world.settle(2, false);
		expect([levelOf('Clients/Offer.md'), has('Offer.md'), has('Clients/Offer.md')]).toEqual(['hidden', false, false]);
		await until(() => heard.times === 1);
		expect((await saidOf('Clients/Offer.md')).listed).toBe('as-it-was');
		expect(sentText(world, basia)).not.toContain('Clients/Offer.md');
		heard.end();
	});

	test('"Share now" leaves it as open as it was', async () => {
		await setRules(hides('status == "secret"'));
		await broken('Released.md');
		await arthur.engine.api.release(fileId('Released.md'));
		await world.settle(2, false);
		expect([levelOf('Released.md'), has('Released.md')]).toEqual(['edit', true]);
	});
});

describe('after the update', () => {
	type Asking = { rulesAgain: object; factsReread: object; sharing: { recompute(id: string, ...rest: unknown[]): string[] }; sql: Db & { run(q: string, ...a: unknown[]): void } };
	const inside = () => core as unknown as Asking;
	/** The server starts anew on the same vault. */
	const restart = () => {
		Object.assign(inside().rulesAgain, { left: null });
		Object.assign(inside().factsReread, { finished: null, retried: false });
	};

	test('who gets such notes is worked out once more, and their owner is told; no later start takes one whose properties are being typed', async () => {
		await broken('Before/Block.md');
		await broken('Before.md');
		arthur.fs.put('Meanwhile.md', `${START}\n---\nfor both\n`);
		await world.settle();
		const { sharing, sql } = inside();
		const { recompute } = sharing;
		sharing.recompute = (id, ...rest) => (isUnread(id) ? [] : recompute.call(sharing, id, ...rest));
		try {
			await setRules(hides('file.inFolder("Before")'), hides('status == "secret"', 'r2'));
		} finally {
			sharing.recompute = recompute;
		}
		expect([has('Before/Block.md'), has('Before.md')]).toEqual([true, true]);

		const heard = hears(arthur);
		sql.run("UPDATE meta SET value = json_set(value, '$.knows', 1) WHERE key = 'older_runs'");
		restart();
		// (Nobody asks: her device hears of it.)
		world.server.advance(1);
		await until(() => !has('Before/Block.md') && !has('Before.md'));
		expect(has('Meanwhile.md')).toBe(true);
		await until(() => heard.times === 1);
		heard.end();
		expect([await saidOf('Before/Block.md'), await saidOf('Before.md')]).toEqual([
			{ listed: undefined, unreadable: undefined, rules: ['r1'] },
			{ listed: 'as-it-was', unreadable: 'as-it-was', rules: [] }
		]);

		const seen = watch();
		for (const line of ['\nby: [', '\nby: [m', '\nby: [me']) {
			arthur.fs.put('Meanwhile.md', `${START}${line}\n---\nfor both\n`);
			await world.settle(1, false);
			expect(isUnread(fileId('Meanwhile.md'))).toBe(true);
			restart();
			await world.settle(1, false);
		}
		expect([levelOf('Meanwhile.md'), seen.of('Meanwhile.md')]).toEqual(['edit', { gone: 0, came: 0 }]);
		seen.end();
	});
});

describe('others than its owner and the people', () => {
	test('an access keeps the note it made while the people wait for its properties', async () => {
		arthur.fs.put('Work/Plan.md', 'for all\n');
		await quiet();
		const agent = await joinAgent(world, await makeAgent(arthur, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work']);
		await world.settle();
		agent.fs.put('Work/Report.md', textOf('Work/Report.md'));
		await quiet();
		agent.fs.put('Work/Report.md', TWICE + textOf('Work/Report.md'));
		await broken('Work/Notes.md');
		const agentHas = (path: string) => agent.fs.files.has(path);
		expect(['Work/Report.md', 'Work/Notes.md'].map((path) => [has(path), agentHas(path)])).toEqual([[true, true], [true, false]]);
		await setRules(hides('status == "secret"'));
		expect(['Work/Report.md', 'Work/Notes.md'].map((path) => [has(path), agentHas(path)])).toEqual([[false, true], [false, false]]);
	});

	test('an access gets no note that a tag or a link in its text closes, nor does anybody while a block is open in it that is too large to read', async () => {
		arthur.fs.put('Work/Plan.md', 'for all\n');
		await quiet();
		const agent = await joinAgent(world, await makeAgent(arthur, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work']);
		await setRules(hides('file.hasTag("secret")'), hides('file.links.contains("Plan")', 'r2'));
		const body = 'a line of a long note\n'.repeat(4000);
		const closed = { 'Work/Tag.md': '#secret\n', 'Work/Link.md': '[[Plan]]\n' };
		for (const block of ['', '---\n', '---\nstatus: open\n']) {
			for (const [path, line] of Object.entries(closed)) arthur.fs.put(path, block + line + body);
			await quiet();
			for (const path of Object.keys(closed)) expect([block, isUnread(fileId(path)), levelOf(path), has(path), agent.fs.files.has(path)]).toEqual([block, block !== '', 'hidden', false, false]);
		}
		expect([has('Work/Plan.md'), agent.fs.files.has('Work/Plan.md')]).toEqual([true, true]);
	});

	test('the notes of somebody who is removed go by the rules of whoever has them now', async () => {
		const carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		await quiet();
		await setRules(hides('status == "secret"'));
		carl.fs.put('From Carl.md', textOf('From Carl.md'));
		await quiet();
		carl.fs.put('From Carl.md', TWICE + textOf('From Carl.md'));
		await quiet();
		expect([levelOf('From Carl.md'), has('From Carl.md')]).toEqual(['edit', true]);
		await arthur.engine.api.removePerson(carl.info.personId);
		await world.settle(2, false);
		expect([levelOf('From Carl.md'), has('From Carl.md')]).toEqual(['hidden', false]);
		expect((await saidOf('From Carl.md')).listed).toBe('as-it-was');
	});
});

test('to somebody who is alone, the view says it of the notes that whoever is invited next would not get for this, and not of those a rule closes anyway', async () => {
	const alone = new World();
	try {
		const dora = await alone.setup('Dora');
		await online(dora);
		await dora.engine.api.setRules([hides('!file.hasProperty("public") && !file.inFolder("Family")'), hides('file.hasTag("secret")', 'r2'), hides('date("2026-12-01") + every > date("2026-12-24")', 'r3')]);
		dora.fs.put('Lacks.md', `${TWICE}mine\n`);
		dora.fs.put('Family/Open.md', `${TWICE}ours\n`);
		dora.fs.put('Tagged.md', `${TWICE}#secret\n`);
		// (One that can be read, and for which a rule can't be worked out.)
		dora.fs.put('Family/Every.md', '---\nevery: so often\n---\nours\n');
		await alone.settle();
		const { entries } = await dora.engine.api.sharingTree();
		const saidOfIt = ['Lacks.md', 'Family/Open.md', 'Tagged.md', 'Family/Every.md'].map((path) => entries.find((file) => file.path === path)!.mine).map((mine) => [mine?.unreadable, mine?.rules]);
		expect(saidOfIt).toEqual([['as-it-was', []], ['as-it-was', []], [undefined, ['r2']], [undefined, ['r3']]]);
	} finally {
		await alone.stop();
	}
});
