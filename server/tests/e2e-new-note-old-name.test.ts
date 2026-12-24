import { afterEach, describe, expect, test } from 'bun:test';
import { joinTexts } from '@oxidian/notes';
import type { LiveNote, SocketLike } from '@oxidian/sync-client';
import { online, World, type TestDevice } from './harness';

/**
 * A note renamed on a device whose server doesn't know of it yet (no connection, or a slow one), and a new one made with the name it
 * had, as "New note" does after "Untitled" got its title. Each keeps its own text, for everybody, and at every moment.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
/** The phone's connection: gone, gone without a word (nothing is answered), slow, or as good as they get (an answer takes 100 ms). */
type Net = 'up' | 'cut' | 'dead' | 'slow' | 'good';
let net: Net = 'up';
let hung: (() => void)[] = [];
/** What becomes of a request of the phone's instead of being sent, by its body (undefined: sent as ever). */
let meddle: ((body: string, send: () => Promise<Response>) => Promise<Response> | undefined) | null = null;
const sockets = new Set<WebSocket>();
afterEach(() => world.stop());

const OLD = 'Untitled.md';
const NEW = 'Trip.md';
const TEXT = 'Day one: the harbour.\nDay two: the old town.\n';
const WORDS = 'written on the train\n';
const TYPED = 'milk, eggs\n';

/** A Markdown tab of the phone's, as the plugin's bindings and Obsidian treat it. */
class Tab {
	text: string;
	private saved: string;
	live: LiveNote | null = null;
	constructor(public path: string) {
		this.text = this.saved = phone.fs.text(path)!;
	}
	/** What `EditorBindings.refresh` does, for this tab. */
	async refresh(): Promise<void> {
		// (Obsidian loads what is written into a file whose tab holds no typing of its own.)
		if (!this.live && this.text === this.saved) this.text = this.saved = phone.fs.text(this.path) ?? this.text;
		if (this.live || phone.fs.text(this.path) !== this.text) return;
		const live = await phone.engine.openNote(this.path);
		if (!live) return;
		this.live = live;
		const take = () => void (this.text = joinTexts(live.segments()));
		take();
		for (const text of live.segments()) text.observe(() => this.live === live && take());
	}
	type(words: string): void {
		const last = this.live?.segments().at(-1);
		if (last) last.insert(last.length, words);
		else this.text += words;
	}
	/** Obsidian's save, a moment after any change of the editor's. */
	save(): void {
		if (this.text === phone.fs.text(this.path)) return;
		phone.fs.put(this.path, this.text);
		this.saved = this.text;
		phone.engine.fileChanged(this.path);
	}
	close(): void {
		this.save();
		this.live?.close(() => this.saved);
		this.live = null;
	}
	/** Obsidian ends with the tab open. */
	end(): void {
		this.live?.release(this.saved);
		this.live = null;
	}
}

function phonesSocket(url: string): SocketLike {
	const real = new WebSocket(net === 'cut' || net === 'dead' ? 'ws://127.0.0.1:9' : url);
	real.binaryType = 'arraybuffer';
	sockets.add(real);
	const own: SocketLike = {
		binaryType: 'arraybuffer',
		get readyState() {
			return real.readyState;
		},
		send: (data) => void (net !== 'dead' && real.send(data as never)),
		close: (code, reason) => real.close(code, reason),
		onopen: null,
		onmessage: null,
		onclose: null,
		onerror: null
	};
	real.onopen = (e) => own.onopen?.(e);
	real.onmessage = (e) => net !== 'dead' && own.onmessage?.(e);
	real.onclose = (e) => own.onclose?.(e);
	real.onerror = (e) => own.onerror?.(e);
	return own;
}

const listed = async () => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted && !f.path.startsWith('Other/') && !f.path.startsWith('.'));
const idOf = async (path: string) => (await listed()).find((f) => f.path === path)?.fileId;
const notes = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((p) => !p.startsWith('Other/') && !p.startsWith('.')).sort().map((p) => [p, d.fs.text(p)!]));

/** @returns the id of the note at `OLD` */
async function start(files: Record<string, string> = { [OLD]: TEXT }): Promise<string> {
	net = 'up';
	hung = [];
	meddle = null;
	sockets.clear();
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, {
		fetch: (async (...request: Parameters<typeof fetch>) => {
			if (net === 'cut') throw new TypeError('no connection');
			if (net === 'dead') {
				await new Promise<void>((resolve) => hung.push(resolve));
				throw new TypeError('no answer');
			}
			const wait = net === 'slow' ? 300 : net === 'good' ? 50 : 0;
			await Bun.sleep(wait);
			const body = request[1]?.body;
			const answer = await ((typeof body === 'string' && meddle?.(body, () => fetch(...request))) || fetch(...request));
			await Bun.sleep(wait);
			return answer;
		}) as typeof fetch,
		socket: phonesSocket
	});
	await online(phone);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	for (let i = 0; i < 12; i++) laptop.fs.put(`Other/${i}.md`, `${i}\n`);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle();
	return (await idOf(OLD))!;
}

function lose(how: Net): void {
	net = how;
	if (how === 'cut') for (const socket of sockets) socket.close();
}
function back(): void {
	// (What was sent into a dead connection is lost with it.)
	if (net === 'dead') for (const socket of sockets) socket.close();
	net = 'up';
	for (const go of hung.splice(0)) go();
}

// ── What is done on the phone, as Obsidian tells of it ──
const move = async (from: string, to: string) => (await phone.fs.rename(from, to), phone.engine.fileRenamed(from, to));
const make = (path: string, text = '') => (phone.fs.put(path, text), phone.engine.fileCreated(path, text.length));
const gone = (path: string) => (phone.fs.files.delete(path), phone.engine.fileDeleted(path));
/** Sync has had its turn, as far as the connection lets it. */
const pause = () => (net === 'cut' ? phone.engine.idle() : Bun.sleep(50));

/** Everybody has these notes and no others, and the phone too. */
function everybodyHas(expected: Record<string, string>): void {
	for (const d of [phone, laptop, basia]) expect(notes(d)).toEqual(expected);
}

interface Case {
	/** The renamed note is open in a tab of its own, or in the one the new note opens in. */
	trip?: 'its own tab' | 'the same tab';
	/** The new note is typed into: before the connection is back, or after. (None: it isn't opened, or left empty.) */
	typed?: 'before' | 'after';
	opened?: false;
	closed?: true;
	title?: 'before' | 'after';
	wrote?: true;
	ended?: true;
	atOnce?: true;
	then?: 'opened here';
}

const CASES: Record<string, Case> = {
	'not opened': { opened: false },
	'left empty': {},
	'left empty, all in one go': { atOnce: true },
	'typed into': { typed: 'before' },
	'typed into, all in one go': { typed: 'before', atOnce: true },
	'typed into later': { typed: 'after' },
	'typed into and closed': { typed: 'before', closed: true },
	'given its title': { typed: 'before', title: 'before' },
	'given its title, all in one go': { typed: 'before', title: 'before', atOnce: true },
	'given its title later': { typed: 'before', title: 'after' },
	'the renamed one open in its own tab': { trip: 'its own tab', typed: 'before' },
	'in the tab of the renamed one': { trip: 'the same tab', typed: 'before' },
	'in the tab of the renamed one, left empty': { trip: 'the same tab' },
	'the renamed one written into before': { wrote: true, typed: 'before' },
	'the renamed one written into before, in its own tab': { wrote: true, trip: 'its own tab', typed: 'before' },
	'the renamed one written into before, in the same tab': { wrote: true, trip: 'the same tab', typed: 'before' },
	'the renamed one opened later': { typed: 'before', then: 'opened here' },
	'Obsidian ended meanwhile': { typed: 'before', ended: true },
	'Obsidian ended meanwhile, left empty': { ended: true }
};

async function run(how: Net, c: Case): Promise<void> {
	const was = await start();
	/** What others have at the renamed note, at any moment. */
	const seen = new Set<string>();
	const watch = () => {
		for (const d of [laptop, basia]) for (const path of [OLD, NEW]) if (d.engine.fileIdOf(path) === was) seen.add(d.fs.text(path) ?? '(gone)');
	};
	const looking = setInterval(watch, 5);
	try {
		const step = () => (c.atOnce ? Promise.resolve() : pause());
		const tabs: Tab[] = [];
		const trip = c.trip ? new Tab(OLD) : null;
		await trip?.refresh();
		if (trip) tabs.push(trip);

		lose(how);
		if (c.wrote) {
			if (trip) {
				trip.type(WORDS);
				trip.save();
			} else {
				phone.fs.put(OLD, TEXT + WORDS);
				phone.engine.fileChanged(OLD);
			}
			await step();
		}
		await move(OLD, NEW);
		if (trip) trip.path = NEW;
		await step();
		make(OLD);
		if (c.trip === 'the same tab') tabs.pop()!.close();
		const fresh = c.opened === false ? null : new Tab(OLD);
		if (fresh) {
			tabs.push(fresh);
			await fresh.refresh();
			expect(fresh.live?.fileId).not.toBe(was);
			expect(fresh.text).toBe('');
		}
		await step();
		if (c.typed === 'before') {
			fresh!.type(TYPED);
			fresh!.save();
			await step();
		}
		const title = async () => {
			await move(OLD, 'Shopping.md');
			fresh!.path = 'Shopping.md';
			await step();
		};
		if (c.title === 'before') await title();
		if (c.closed) tabs.pop()!.close();
		await step();

		if (c.ended) {
			for (const tab of tabs) tab.end();
			await phone.engine.stop();
		}
		back();
		if (c.ended) await phone.engine.start();
		const turns = async (n = 3) => {
			for (let i = 0; i < n; i++) {
				for (const tab of tabs) await tab.refresh();
				await world.settle(1);
				for (const tab of tabs) tab.save();
				await world.settle(1);
			}
		};
		await turns();
		if (c.typed === 'after') fresh!.type(TYPED);
		if (c.title === 'after') await title();
		if (c.then) tabs.push(new Tab(NEW));
		await turns();

		const expected = { [NEW]: TEXT + (c.wrote ? WORDS : ''), [c.title ? 'Shopping.md' : OLD]: c.typed ? TYPED : '' };
		everybodyHas(expected);
		if (fresh && !c.closed) expect(fresh.live?.fileId).toBe((await idOf(fresh.path))!);
		for (const tab of tabs) tab.close();
		await world.settle();
		everybodyHas(expected);
		expect(await idOf(NEW)).toBe(was);
		watch();
		expect([...seen].filter((text) => text !== TEXT && text !== TEXT + WORDS)).toEqual([]);
	} finally {
		clearInterval(looking);
	}
}

for (const [how, name] of [['cut', 'without a connection'], ['dead', 'in a connection that died unnoticed'], ['slow', 'in a slow connection'], ['good', 'in a good connection']] as const)
	describe(`${name}, the new note`, () => {
		for (const [what, c] of Object.entries(CASES)) {
			// (Ended with a move on its way, the vault wasn't told of it: another matter.)
			if (c.ended && how !== 'cut') continue;
			test(what, () => run(how, c), 60_000);
		}
	});

describe('the connection is back, and the move not sent yet, when', () => {
	/** The renamed note's move couldn't go. The next request can. */
	async function moved(): Promise<string> {
		const was = await start();
		net = 'cut';
		await move(OLD, NEW);
		await phone.engine.idle();
		make(OLD, 'new\n');
		await phone.engine.idle();
		net = 'up';
		return was;
	}

	test('the new note gets a title', async () => {
		const was = await moved();
		await move(OLD, 'Shopping.md');
		await world.settle();
		everybodyHas({ [NEW]: TEXT, 'Shopping.md': 'new\n' });
		expect(await idOf(NEW)).toBe(was);
	});

	test('the new note is written into', async () => {
		const was = await moved();
		phone.fs.put(OLD, 'new\nand more\n');
		phone.engine.fileChanged(OLD);
		await world.settle();
		everybodyHas({ [NEW]: TEXT, [OLD]: 'new\nand more\n' });
		expect(await idOf(NEW)).toBe(was);
	});

	test('another note gets the old name', async () => {
		await start({ [OLD]: TEXT, 'Other trip.md': 'another\n' });
		const [was, other] = [await idOf(OLD), await idOf('Other trip.md')];
		net = 'cut';
		await move(OLD, NEW);
		await phone.engine.idle();
		net = 'up';
		await move('Other trip.md', OLD);
		await world.settle();
		everybodyHas({ [NEW]: TEXT, [OLD]: 'another\n' });
		expect([await idOf(NEW), await idOf(OLD)]).toEqual([was, other]);
	});

	test('the new note is deleted', async () => {
		const was = await moved();
		gone(OLD);
		await world.settle();
		everybodyHas({ [NEW]: TEXT });
		expect(await idOf(NEW)).toBe(was);
	});

	test('the renamed one is written into', async () => {
		const was = await moved();
		phone.fs.put(NEW, TEXT + WORDS);
		phone.engine.fileChanged(NEW);
		await world.settle();
		everybodyHas({ [NEW]: TEXT + WORDS, [OLD]: 'new\n' });
		expect(await idOf(NEW)).toBe(was);
	});
});

test('written into elsewhere meanwhile: the renamed note has that, the new one not', async () => {
	const was = await start();
	lose('cut');
	await move(OLD, NEW);
	await pause();
	make(OLD, 'new\n');
	await pause();
	laptop.fs.put(OLD, TEXT + 'from the laptop\n');
	await laptop.engine.syncNow();
	back();
	await world.settle();
	everybodyHas({ [NEW]: `${TEXT}from the laptop\n`, [OLD]: 'new\n' });
	expect(await idOf(NEW)).toBe(was);
});

test('a change from elsewhere is read while the rename waits behind something large', async () => {
	const was = await start();
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	meddle = (body, send) => (body.includes('"path":"large.md"') ? held.then(send) : undefined);
	make('large.md', 'large\n');
	await Bun.sleep(50);
	laptop.fs.put(OLD, `${TEXT}from the laptop\n`);
	await laptop.engine.syncNow();
	const pass = phone.engine.syncNow();
	await move(OLD, NEW);
	make(OLD, 'new\n');
	release();
	await pass;
	await world.settle();
	everybodyHas({ 'large.md': 'large\n', [NEW]: `${TEXT}from the laptop\n`, [OLD]: 'new\n' });
	expect(await idOf(NEW)).toBe(was);
});

test('a folder renamed, and a new one made with its old name', async () => {
	await start({ [OLD]: TEXT, 'Trips/Rome.md': TEXT, 'Trips/costs.csv': 'a,1\n' });
	const [rome, costs] = [await idOf('Trips/Rome.md'), await idOf('Trips/costs.csv')];
	lose('cut');
	for (const name of ['Rome.md', 'costs.csv']) await phone.fs.rename(`Trips/${name}`, `Old trips/${name}`);
	phone.engine.folderRenamed('Trips', 'Old trips');
	for (const name of ['Rome.md', 'costs.csv']) phone.engine.fileRenamed(`Trips/${name}`, `Old trips/${name}`);
	await pause();
	make('Trips/Rome.md', 'new\n');
	make('Trips/costs.csv', 'b,2\n');
	await pause();
	const tab = new Tab('Trips/Rome.md');
	await tab.refresh();
	expect(tab.text).toBe('new\n');
	back();
	await world.settle();
	everybodyHas({ 'Old trips/Rome.md': TEXT, 'Old trips/costs.csv': 'a,1\n', 'Trips/Rome.md': 'new\n', 'Trips/costs.csv': 'b,2\n', [OLD]: TEXT });
	expect([await idOf('Old trips/Rome.md'), await idOf('Old trips/costs.csv')]).toEqual([rome, costs]);
	tab.close();
});

test('its new name was given to a note elsewhere meanwhile: every text is there, for everybody', async () => {
	await start();
	lose('cut');
	await move(OLD, NEW);
	await pause();
	make(OLD, 'new\n');
	await pause();
	const tab = new Tab(OLD);
	await tab.refresh();
	laptop.fs.put(NEW, 'another trip\n');
	await laptop.engine.syncNow();
	back();
	for (let i = 0; i < 3; i++) {
		await tab.refresh();
		await world.settle(2);
	}
	tab.close();
	await world.settle();
	for (const d of [phone, laptop, basia]) expect([...new Set(Object.values(notes(d)))].sort()).toEqual([TEXT, 'another trip\n', 'new\n'].sort());
});

for (const how of ['cut', 'slow'] as const)
	test(`renamed elsewhere too (${how}): that one keeps its text, and the new note is another one`, async () => {
		const was = await start();
		lose(how);
		await laptop.fs.rename(OLD, 'Holiday.md');
		laptop.engine.fileRenamed(OLD, 'Holiday.md');
		await laptop.engine.idle();
		await move(OLD, NEW);
		await pause();
		make(OLD, 'new\n');
		await pause();
		back();
		await world.settle();
		for (const d of [phone, laptop, basia]) expect(notes(d)).toMatchObject({ 'Holiday.md': TEXT, [OLD]: 'new\n' });
		expect(await idOf('Holiday.md')).toBe(was);
	});

test('renamed back again: it is the note it was, and opens as ever', async () => {
	const was = await start();
	lose('cut');
	await move(OLD, NEW);
	await pause();
	await move(NEW, OLD);
	await pause();
	const tab = new Tab(OLD);
	await tab.refresh();
	expect(tab.live?.fileId).toBe(was);
	tab.type(TYPED);
	tab.save();
	back();
	await world.settle();
	tab.close();
	await world.settle();
	everybodyHas({ [OLD]: TEXT + TYPED });
	expect(await idOf(OLD)).toBe(was);
});
