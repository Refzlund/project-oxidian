import { afterEach, expect, test } from 'bun:test';
import { applyChange } from '@oxidian/notes';
import { decodeFrame, FRAME } from '@oxidian/protocol';
import type { SocketLike } from '@oxidian/sync-client';
import { offline, online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A note that lost words once carries that deletion for ever, and Yjs puts every deletion a document knows into every
 * update it makes, also when the other side has them all. A device that may only read the note must not take that for an
 * edit of its own to send: the server refuses it, and the note then never came down at all, or stayed not sent for good.
 * What the server really lacks must go up all the same, a deletion alone included, which no state vector shows.
 */
let world: World;
afterEach(() => world.stop());

const LONG_NOTE = Array.from({ length: 9000 }, (_, i) => `${String(i).padStart(6, '0')} ${'lorem ipsum dolor sit amet '.repeat(3)}\n`).join('');

/** The edits to notes a device sends: over HTTP, and as frames over its sockets (cursors go there too, and don't count). */
interface Sent {
	updates: number;
	frames: number;
}
function counting(sent: Sent): JoinOptions {
	return {
		fetch: ((input: string, init?: RequestInit) => {
			if (init?.method === 'POST' && /\/notes\/[^/]+$/.test(new URL(input).pathname)) sent.updates++;
			return fetch(input, init);
		}) as typeof fetch,
		socket: (url) => {
			const socket = new WebSocket(url);
			const send = socket.send.bind(socket);
			socket.send = (data: string | ArrayBufferLike | ArrayBufferView<ArrayBuffer> | Blob) => {
				if (typeof data !== 'string' && decodeFrame(data as Uint8Array<ArrayBuffer>)?.type !== FRAME.awareness) sent.frames++;
				send(data as string);
			};
			return socket as unknown as SocketLike;
		}
	};
}

/** A vault with a note its person wrote as `text` and then took words out of, twice. */
async function start(text = '# Home\n\none\ntwo\nthree\n'): Promise<TestDevice> {
	world = new World();
	const arthur = await world.setup('Arthur');
	await online(arthur);
	for (const now of [text, text.replace('o', ''), text.replace('o', '').replace('e', '')]) {
		arthur.fs.put('Site/home.md', now);
		await world.settle(2);
	}
	return arthur;
}
const share = (arthur: TestDevice, level: 'read' | 'edit') => arthur.engine.api.setRules([{ id: 'site', filter: 'file.inFolder("Site")', who: 'everyone', level }]);
async function person(arthur: TestDevice, options?: JoinOptions): Promise<TestDevice> {
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', 'Basia’s laptop', 'Basia', options);
	await online(basia);
	await world.settle();
	return basia;
}
const failures = (d: TestDevice) => d.events.filter((e) => ['error', 'refused', 'unsaved', 'conflict'].includes(e.type));
const noteOf = (d: TestDevice) => d.fs.text('Site/home.md');
const unsaved = (d: TestDevice) => [...d.fs.files].filter(([path]) => path.startsWith('.oxidian/unsaved/')).map(([, f]) => new TextDecoder().decode(f.bytes));

for (const [what, text] of [['a note', undefined], ['a note in several segments', LONG_NOTE]] as const)
	test(`${what} that lost words comes to someone who may only read it, closed and open, and nothing goes up`, async () => {
		const arthur = await start(text);
		await share(arthur, 'read');
		const sent: Sent = { updates: 0, frames: 0 };
		const basia = await person(arthur, counting(sent));
		expect(noteOf(basia)).toBe(noteOf(arthur)!);

		// Changed while it's closed here, then while it's open.
		arthur.fs.put('Site/home.md', noteOf(arthur)!.replace('t', ''));
		await world.settle();
		expect(noteOf(basia)).toBe(noteOf(arthur)!);
		const open = (await basia.engine.openNote('Site/home.md'))!;
		await until(() => open.level === 'read');
		arthur.fs.put('Site/home.md', noteOf(arthur)!.replace('m', ''));
		await world.settle();
		await until(() => open.segments().map(String).join('') === noteOf(arthur));
		open.close();
		await world.settle();
		expect(noteOf(basia)).toBe(noteOf(arthur)!);

		await offline(basia);
		await online(basia);
		await world.settle();
		expect(failures(basia)).toEqual([]);
		expect(sent).toEqual({ updates: 0, frames: 0 });
	}, 60_000);

for (const [what, text] of [['a note', undefined], ['a note in several segments', LONG_NOTE]] as const)
	for (const opened of [false, true])
		test(`words only deleted, offline, from ${what} that lost others before go up, ${opened ? 'also when it is opened first thing' : 'with the note closed'}`, async () => {
			const arthur = await start(text);
			await share(arthur, 'edit');
			const sent: Sent = { updates: 0, frames: 0 };
			const basia = await person(arthur, counting(sent));
			expect(noteOf(basia)).toBe(noteOf(arthur)!);
			// Having all of it gives a writer nothing to send either.
			expect(sent).toEqual({ updates: 0, frames: 0 });

			await offline(basia);
			// A deletion alone: both sides' state vectors stay equal.
			const shorter = noteOf(basia)!.replace(/t[^\n]*\n/, '\n');
			expect(shorter.length).toBeLessThan(noteOf(basia)!.length);
			basia.fs.put('Site/home.md', shorter);
			await online(basia);
			const open = opened ? await basia.engine.openNote('Site/home.md') : null;
			await world.settle();
			open?.close();
			await world.settle();
			expect(noteOf(arthur)).toBe(shorter);
			expect(noteOf(basia)).toBe(shorter);
			expect(sent.updates + sent.frames).toBeGreaterThan(0);
			expect(failures(basia)).toEqual([]);
		}, 60_000);

for (const [what, text] of [['a note', undefined], ['a note in several segments', LONG_NOTE]] as const)
	for (const opened of [false, true])
		test(`words deleted offline from ${what} by someone who may only read it by now are refused and kept aside, ${opened ? 'open' : 'closed'}`, async () => {
			const arthur = await start(text);
			await share(arthur, 'edit');
			const basia = await person(arthur);
			await offline(basia);
			const shorter = noteOf(basia)!.replace(/t[^\n]*\n/, '\n');
			basia.fs.put('Site/home.md', shorter);
			await share(arthur, 'read');
			await online(basia);
			const open = opened ? await basia.engine.openNote('Site/home.md') : null;
			await world.settle();
			open?.close();
			await world.settle();
			expect(noteOf(basia)).toBe(noteOf(arthur)!);
			expect(noteOf(arthur)).not.toBe(shorter);
			expect(unsaved(basia)).toEqual([shorter]);
			// (Told once for each way it went, the socket and the catch-up, and never again and again.)
			expect(failures(basia).map((e) => e.type).slice(0, 2)).toEqual(['unsaved', 'refused']);
			expect(failures(basia).length).toBeLessThanOrEqual(3);
		}, 60_000);

for (const [what, text] of [['a note', undefined], ['a note in several segments', LONG_NOTE]] as const)
	test(`words deleted in the open editor of ${what}, out of reach, by someone who may only read it by now are kept aside too`, async () => {
		const arthur = await start(text);
		await share(arthur, 'edit');
		let cut: 'all' | 'catch-ups' | null = null;
		const sockets: WebSocket[] = [];
		const basia = await person(arthur, {
			fetch: ((input: string, init?: RequestInit) => (cut === 'all' || (cut && input.includes('/notes/')) ? Promise.reject(new TypeError('cut')) : fetch(input, init))) as typeof fetch,
			socket: (url) => {
				if (cut === 'all') throw new Error('cut');
				sockets.push(new WebSocket(url));
				return sockets.at(-1) as unknown as SocketLike;
			}
		});
		const open = (await basia.engine.openNote('Site/home.md'))!;
		await until(() => !!open.answered && open.level === 'edit');
		const before = noteOf(basia)!;
		cut = 'all';
		for (const s of sockets) s.close();
		await until(() => !basia.engine.connected);
		const at = before.indexOf('t');
		applyChange(open.segments(), at, at + 3, '', 'editor');
		await share(arthur, 'read');
		// The socket is back first. In segments nothing of this can be told there: opening the note again mustn't end the
		// catch-up that still waits, and says it.
		cut = text ? 'catch-ups' : null;
		await until(() => basia.engine.connected && open.level === 'read', 30_000);
		await Bun.sleep(100);
		cut = null;
		await until(() => unsaved(basia).length > 0, 30_000);
		await world.settle();
		open.close();
		await world.settle();
		expect(unsaved(basia)).toEqual([before.slice(0, at) + before.slice(at + 3)]);
		expect(noteOf(basia)).toBe(noteOf(arthur)!);
		expect(noteOf(arthur)).toBe(before);
	}, 60_000);
