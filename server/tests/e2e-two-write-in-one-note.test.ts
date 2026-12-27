import { applyChange, joinTexts } from '@oxidian/notes';
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { joinAgent, makeAgent } from './agent-harness';
import { online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * Programs write in notes that no editor has open, on an AI's machine and on a person's own device, while somebody else writes in the same
 * note. Where both changed one place the caller can't know what was meant, and there is a copy. Nothing is ever lost or doubled.
 *
 * → KEY: a file changed here is read into the note's document before anything from elsewhere is, and then Yjs keeps both. Not so where the
 *   other's change is in the document already, brought by the fetch before a send, and the file is written to once more just then
 *   (`mergeIntoDoc`). These tests make that moment: `Net`.
 */
setDefaultTimeout(30_000);
let world: World;
afterEach(() => world.stop());

const NOTE = 'Work/log.md';
const LOG = '# Log\n\nMonday: rain.\nTuesday: sun.\nWednesday: wind.\n\n- a walk\n- a swim\n';

/** A network that does something once, when the next fetch of a note's changes was answered and before the device hears of it. */
class Net {
	then: (() => Promise<void> | void) | null = null;
	readonly fetch = (async (url: string, init?: RequestInit) => {
		const act = /\/notes\/[^/]+\?sv=/.test(url) ? this.then : null;
		if (act) this.then = null;
		if (!act) return fetch(url, init);
		await this.before?.();
		const answer = await fetch(url, init);
		const body = await answer.arrayBuffer();
		await act();
		return new Response(body, { status: answer.status, headers: answer.headers });
	}) as typeof fetch;
	/** What the other one does right before that fetch. */
	before: (() => Promise<void>) | null = null;
}

const WHO = { 'an AI’s machine': true, 'a person’s own device': false };

/** Another device of the vault, over `net`, that has the note. */
async function another(laptop: TestDevice, isAI: boolean, net: Net, name = 'Desk'): Promise<Pick<TestDevice, 'fs' | 'engine'>> {
	const options = { fetch: net.fetch } as JoinOptions;
	if (isAI) {
		const agent = await joinAgent(world, await makeAgent(laptop, name, [{ path: 'Work', level: 'edit' }], {}), ['Work'], options);
		await agent.engine.syncNow();
		return agent;
	}
	const device = await world.join(await laptop.engine.api.invite('device'), 'Ada', name, undefined, options);
	await online(device);
	await world.settle(2);
	return device;
}

/** A program writes the note anew, from what it holds. */
function write({ fs, engine }: Pick<TestDevice, 'fs' | 'engine'>, change: (text: string) => string): void {
	fs.put(NOTE, change(fs.text(NOTE)!));
	engine.fileChanged(NOTE);
}
const copiesIn = ({ fs }: Pick<TestDevice, 'fs'>) => [...fs.files.keys()].filter((path) => path.includes('(conflict ')).sort();
/** How often `word` is in a text. */
const times = (text: string, word: string) => text.split(word).length - 1;

async function start(text = LOG): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	laptop.fs.put(NOTE, text);
	laptop.fs.put('Work/other.md', 'other\n');
	await world.settle(2);
	return laptop;
}

for (const [who, isAI] of Object.entries(WHO))
	describe(who, () => {
		const add = (line: string) => (text: string) => `${text}${line}\n`;
		const change = (from: string, to: string) => (text: string) => text.replace(from, to);
		for (const [what, mine, hers] of [
			['both add an item to the list at the end', add('- Mine too'), add('- Hers too')],
			['both add a sentence at the end of a text', change('Wednesday: wind.\n', 'Wednesday: wind.\nThursday was all Mine.\n'), change('Wednesday: wind.\n', 'Wednesday: wind.\nThursday was all Hers.\n')],
			['neighbouring lines', change('Tuesday: sun.', 'Tuesday: Mine.'), change('Wednesday: wind.', 'Wednesday: Hers.')],
			['one line that both change', change('Tuesday: sun.', 'Tuesday: Mine.'), change('Tuesday: sun.', 'Tuesday: Hers.')],
			['a line that one deletes and the other changes', change('Tuesday: sun.\n', ''), change('Tuesday: sun.', 'Tuesday: Hers.')]
		] as const)
			test(`${what}: hers stays, and there is a copy with the other`, async () => {
				const go = async () => {
					const laptop = await start();
					const net = new Net();
					const desk = await another(laptop, isAI, net);
					net.before = async () => {
						write(laptop, hers);
						await laptop.engine.idle();
					};
					// (Not told of: the next look finds it.)
					let read = '';
					net.then = () => void desk.fs.put(NOTE, mine((read = desk.fs.text(NOTE)!)));
					write(desk, change('# Log', '# Book'));
					await desk.engine.idle();
					expect(net.then).toBeNull();
					return { laptop, desk, isInTime: !read.includes('Hers') };
				};
				// (On a busy machine hers may be in the file before the program reads it. Then it wrote after her, and there is nothing to settle.)
				let made = await go();
				for (let again = 0; !made.isInTime && again < 5; again++) {
					await world.stop();
					made = await go();
				}
				expect(made.isInTime).toBe(true);
				const { laptop, desk } = made;
				desk.engine.fileChanged(NOTE);
				await world.settle(3);
				await desk.engine.syncNow();

				const text = desk.fs.text(NOTE)!;
				expect(copiesIn(desk)).toHaveLength(1);
				expect(laptop.fs.text(NOTE)).toBe(text);
				expect(text).toStartWith('# Book\n');
				expect(times(text, 'Hers')).toBe(1);
				expect(desk.fs.text(copiesIn(desk)[0])).toBe(mine(change('# Log', '# Book')(LOG)));
			});
	});

for (const end of ['\n', ''])
	test(`two devices that settle the same clash at once${end ? '' : ', in a note without a line ending at its end'}: each line is there once, in the note or in a copy, and both have the same text`, async () => {
		const laptop = await start(LOG.slice(0, -1) + end);
		const adds = (line: string) => (text: string) => (end ? `${text}${line}\n` : `${text}\n${line}`);
		const nets = [new Net(), new Net()];
		const desks = [await another(laptop, false, nets[0], 'Desk'), await another(laptop, true, nets[1], 'Helper')];
		// Each has hers in its document, and a line of its own in its file at the same place, before either has settled that.
		const hers = async () => {
			write(laptop, adds('- This one is Hers'));
			await laptop.engine.idle();
		};
		let written: Promise<void> | null = null;
		let here = 0;
		let go!: () => void;
		const both = new Promise<void>((resolve) => (go = resolve));
		for (const [i, net] of nets.entries()) {
			net.before = () => (written ??= hers());
			net.then = async () => {
				if (++here === 2) go();
				await Promise.race([both, Bun.sleep(1_000)]);
				desks[i].fs.put(NOTE, adds(`- This one is own${i}`)(desks[i].fs.text(NOTE)!));
			};
		}
		for (const [i, desk] of desks.entries()) write(desk, (text) => text.replace(i ? 'rain' : '# Log', i ? 'fog' : '# Book'));
		await Promise.all(desks.map((desk) => desk.engine.idle()));
		expect(here).toBe(2);
		for (const desk of desks) desk.engine.fileChanged(NOTE);
		await world.settle(4);
		await Promise.all(desks.map((desk) => desk.engine.syncNow()));
		await world.settle(2);

		const text = laptop.fs.text(NOTE)!;
		for (const desk of desks) expect(desk.fs.text(NOTE)).toBe(text);
		const copies = desks.flatMap((desk) => copiesIn(desk).map((path) => desk.fs.text(path)!));
		for (const word of ['Book', 'fog', 'Hers']) expect([word, times(text, word)]).toEqual([word, 1]);
		for (const word of ['own0', 'own1']) {
			expect([word, times(text, word) + (copies.some((copy) => copy.includes(word)) ? 1 : 0)]).toEqual([word, 1]);
		}
		});

/** Days of an AI's machine and a person's device whose programs write, and an open editor. Each line has a word of its own. */
const DAYS = 6;
describe('days as they come', () => {
for (let day = 1; day <= DAYS; day++)
	test(`day ${day}: nothing lost, nothing doubled, and the same text everywhere`, async () => {
		let seed = day * 7919;
		const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		const laptop = await start(`# Day\n\n- one\n- two\n\n## Later\n\nsome text${day % 2 ? '\n' : ''}`);
		const nets = [new Net(), new Net()];
		const desks = [await another(laptop, false, nets[0], 'Desk'), await another(laptop, true, nets[1], 'Helper')];
		const live = (await laptop.engine.openNote(NOTE))!;
		const words: string[] = [];
		const line = (who: string) => {
			words.push(`${who}w${words.length}w`);
			return upTo(3) ? `- so ${words.at(-1)}` : `So it says ${words.at(-1)}.`;
		};
		/** A program adds a line somewhere, often at the end. */
		const adds = (who: string) => (text: string) => {
			const lines = text.split('\n');
			lines.splice(upTo(2) ? lines.length - 1 : 2 + upTo(lines.length - 2), 0, line(who));
			return lines.join('\n');
		};
		for (let step = 0; step < 14; step++) {
			const i = upTo(2);
			if (upTo(2)) nets[i].then = () => void desks[i].fs.put(NOTE, adds(`d${i}`)(desks[i].fs.text(NOTE)!));
			const who = upTo(3);
			if (who === 2) {
				const at = upTo(2) ? joinTexts(live.segments()).length : joinTexts(live.segments()).indexOf('\n') + 1;
				applyChange(live.segments(), at, at, `${line('open')}\n`, 'editor');
			} else write(desks[who], adds(`d${who}`));
			if (upTo(3)) await Bun.sleep(upTo(12));
		}
		for (const net of nets) net.then = null;
		for (const desk of desks) {
			await desk.engine.idle();
			desk.engine.fileChanged(NOTE);
		}
		await world.settle(4);
			// (After three copies of one note a day its device waits until somebody allows more.)
			await until(() => {
				for (const { engine } of desks) if (engine.progress.conflictCap) engine.allowConflicts();
				return desks.every(({ fs }) => fs.text(NOTE) === joinTexts(live.segments()));
			}, 10_000);
		live.close();
		await world.settle(3);

		const text = laptop.fs.text(NOTE)!;
		for (const desk of desks) expect(desk.fs.text(NOTE)).toBe(text);
		const copies = [laptop, ...desks].flatMap((d) => copiesIn(d).map((path) => d.fs.text(path)!));
		for (const word of words) {
			expect([word, times(text, word) <= 1]).toEqual([word, true]);
			expect([word, [text, ...copies].some((one) => one.includes(word))]).toEqual([word, true]);
		}
		if (process.env.COUNT) console.log(`COPIES ${new Set(desks.flatMap(copiesIn)).size} words ${words.length}`);
	});
});
