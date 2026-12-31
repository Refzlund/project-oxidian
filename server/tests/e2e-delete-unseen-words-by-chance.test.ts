import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { joinAgent, makeAgent } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/*
	Two devices of a person and an access's machine write in a few notes and delete them, as it comes, with the server telling of what is written as seldom
	as a real one does. Each writing has a letter that nothing else has, and nobody takes one out. (Not the whole line is looked for: two who write at the same
	place may each split what the other wrote.) So at the end a letter is in a file, or it was in the file that somebody deleted: whoever had it before their
	eyes may delete it, and nobody else.

	→ NOTE: one more way is left, which no server hears of: a delete by somebody else arrives, the program reads the file, finds all of it at the server, and
	  puts it into the trash, and in that instant (a millisecond or so) something is written in it. It is in the trash there.
*/
setDefaultTimeout(110_000);
let world: World;
afterEach(() => world?.stop());

/** `SEEDS` and `FROM` try others. */
const SEEDS = Number(process.env.SEEDS ?? 6);
const FROM = Number(process.env.FROM ?? 1);
const STEPS = 60;
const NOTES = Array.from({ length: 4 }, (_, i) => `Work/${i}.md`);

/** The letter of a step. */
const mark = (step: number) => String.fromCharCode(0x4e00 + step);

/** Numbers by chance, the same for the same seed. */
function chance(seed: number) {
	let a = seed * 0x9e3779b9;
	return (below: number) => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) % below;
	};
}

for (let seed = FROM; seed < FROM + SEEDS; seed++)
	test(`no line is gone that whoever deleted the note hadn’t got (${seed})`, async () => {
		const below = chance(seed);
		world = new World(undefined, false, { noteLogMs: undefined });
		const laptop = await world.setup('Ada');
		for (const path of [...NOTES, ...NOTES.map((p) => p.replace('.md', ' stays.md'))]) laptop.fs.put(path, 'first\n');
		await online(laptop);
		await world.settle(2);
		const desk = await world.join(await laptop.engine.api.invite('device'), 'Ada', 'desk');
		await online(desk);
		const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work']);
		await world.settle(3);
		const all: TestDevice[] = [laptop, desk, agent];
		const done: string[] = [];
		/** What a device's own program put into the trash without having read it (see above). */
		const unread = new Set<string>();
		for (const { fs } of all) {
			const seen = new Map<string, string>();
			const [readText, remove] = [fs.readText.bind(fs), fs.remove.bind(fs)];
			fs.readText = (path) => (seen.set(path, fs.text(path) ?? ''), readText(path));
			fs.remove = (path, toTrash) => {
				if (toTrash) for (const letter of fs.text(path) ?? '') if (!seen.get(path)?.includes(letter)) unread.add(letter);
				return remove(path, toTrash);
			};
		}
		const written = new Set<string>();
		/** The letters that were in a file as somebody deleted it. */
		const deleted = new Set<string>();
		const passes = (d: TestDevice) => (d.engine.api.forAgent ? d.engine.flush({ allowDeletes: true }) : d.engine.syncNow());

		for (let step = 0; step < STEPS; step++) {
			const d = all[below(all.length)];
			const path = NOTES[below(NOTES.length)];
			const now = d.fs.text(path);
			const what = below(10);
			if (what < 5) {
				const line = `line ${step} of ${d.name} ${mark(step)}`;
				written.add(mark(step));
				// (Written while that comes down: what is there then is what it's added to.)
				d.fs.put(path, `${d.fs.text(path) ?? ''}${line}\n`);
				if (!d.engine.api.forAgent) d.engine.fileChanged(path);
				done.push(`${d.name} writes ${step} in ${path}`);
			} else if (what < 7 && now !== undefined) {
				for (const letter of now) deleted.add(letter);
				d.fs.files.delete(path);
				if (!d.engine.api.forAgent) d.engine.fileDeleted(path);
				done.push(`${d.name} deletes ${path} with ${JSON.stringify(now)}`);
			} else if (what === 7) {
				const ms = 1_000 * (1 + below(40));
				world.server.advance(ms);
				done.push(`${ms} ms go by`);
			}
			// (Mostly at once, and now and then not before the next step, or together with somebody else's.)
			const how = below(4);
			if (how === 0) continue;
			if (how === 1) await Promise.all([passes(d), passes(all[below(all.length)])]);
			else await passes(d);
			done.push(`${d.name} is through`);
		}
		for (let i = 0; i < 4; i++) {
			world.server.advance(31_000);
			for (const d of all) await passes(d);
		}
		await world.settle(3);

		// (An access's edit of a note that was deleted before is kept beside, in `.oxidian/unsaved/`, and its machine is told so.)
		const there = all.map((d) => [...d.fs.files.keys()].map((path) => d.fs.text(path)!).join('\n')).join('\n');
		const lost = [...written].filter((letter) => !deleted.has(letter) && !unread.has(letter) && !there.includes(letter)).map((letter) => `step ${letter.charCodeAt(0) - 0x4e00}`);
		if (lost.length) console.log(`seed ${seed}\n${done.join('\n')}`);
		expect(lost).toEqual([]);
	});
