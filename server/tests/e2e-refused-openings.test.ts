import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { SocketLike } from '@oxidian/sync-client';
import * as Y from 'yjs';
import { online, until, World, type TestDevice } from './harness';

/**
 * A note open in an editor is opened again once the server refused what was written in it, and that opening must not lead to the next
 * refusal. The device waits between openings only after several in a row (`NoteDocs.openAgain`), which nobody should ever get to.
 */
let world: World;
let anna: TestDevice;
let basia: TestDevice;
let opens = 0;
let sockets: WebSocket[] = [];

beforeEach(async () => {
	[opens, sockets] = [0, []];
	world = new World();
	anna = await world.setup('Anna');
	await online(anna);
	basia = await world.join(await anna.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', {
		socket: (url) => {
			const socket = new WebSocket(url);
			sockets.push(socket);
			const send = socket.send.bind(socket);
			socket.send = (data) => {
				if (typeof data === 'string' && JSON.parse(data).t === 'open') opens++;
				send(data as string);
			};
			return socket as unknown as SocketLike;
		}
	});
	await online(basia);
	anna.fs.put('Site/n.md', 'one\n');
	anna.fs.put('Site/long.md', Array.from({ length: 4000 }, (_, i) => `Line ${i} of a long note, with some words in it to make it long.\n`).join(''));
	await world.settle();
	await until(() => anna.engine.connected && basia.engine.connected);
});
afterEach(() => world.stop());

/** An edit whose own beginning never came. */
function withoutItsBeginning(text: Y.Text): void {
	const other = new Y.Doc();
	Y.applyUpdate(other, Y.encodeStateAsUpdate(text.doc!));
	const pieces: Uint8Array[] = [];
	other.on('update', (update: Uint8Array) => pieces.push(update));
	other.getText('t').insert(0, 'lost');
	other.getText('t').insert(2, 'later');
	Y.applyUpdate(text.doc!, pieces[1]!);
}

for (const path of ['Site/n.md', 'Site/long.md'])
	for (const [what, write, wentOut] of [
		['words typed', (text: Y.Text) => text.insert(0, 'hers '), true],
		['words deleted', (text: Y.Text) => text.delete(0, 2), true],
		// (Yjs says nothing of it as it comes: it goes out with the next opening.)
		['a piece without its beginning', withoutItsBeginning, false]
	] as const)
		test(`${path}, ${what} by somebody who may only read it by now: opened again once, and once as the line is back`, async () => {
			const note = (await basia.engine.openNote(path))!;
			await until(() => note.answered === true);
			await anna.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Site")', who: 'everyone', level: 'read' }]);
			const shared = anna.fs.text(path)!;
			expect(opens).toBe(1);

			write(note.segments()[0]!);
			if (wentOut) await until(() => note.level === 'read');
			await Bun.sleep(300);
			expect(opens).toBe(wentOut ? 2 : 1);

			sockets.at(-1)!.close();
			await until(() => opens > 2 && note.answered === true, 10_000);
			await Bun.sleep(300);
			expect(opens).toBe(3);
			expect(note.level).toBe('read');
			expect(note.segments().join('')).toBe(shared);
			note.release();
		}, 30_000);
