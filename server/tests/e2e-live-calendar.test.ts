import { afterAll, beforeAll, expect, test } from 'bun:test';
import { claimInvite, generateKeys, keysFrom, Api } from '@oxidian/sync-client';
import { LIMITS } from '@oxidian/protocol';
import { online, until, World, type TestDevice } from './harness';

/**
 * An event moved back and forth on the computer reaches a listening phone each time, within the request that
 * carried it. The server runs with the real note log gathering (`LIMITS.noteLogMs`): a move made within 30 s of
 * the note's last log is not logged, and before 0.1.27 its change waited for the next request any device made.
 * Nothing else may carry it: the local server ticks only when something is due, as the Durable Object does, and the
 * laptop gathers edits as the plugin does.
 * → GOTCHA: with the tests' `liveBatchMs = 0` the laptop also sends its edit mark ~0.2 s after every change (the
 *   plugin: once every `LIMITS.markEveryMs`, 30 s), and that message carried the waiting change: this test passed
 *   with the fix deleted.
 */
let world: World;
let laptop: TestDevice;
let phone: Api;

beforeAll(async () => {
	world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
	world.liveBatchMs = LIMITS.liveBatchMs;
	laptop = await world.setup('Arthur');
	await online(laptop);
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('widget', false, ['Calendar']), deviceName: 'Phone' }, keys);
	phone = new Api(fetch, info, keys, Date.now);
	laptop.fs.put('Calendar/Dentist.md', '---\nStart: 2026-12-12\n---\n');
	await world.settle();
});
afterAll(() => world.stop());

test('each move of a calendar event reaches the listening phone at once, though the note was logged moments before', async () => {
	await phone.subscribe({ id: 'cal', filter: 'file.inFolder("Calendar") && note.Start', props: ['Start'] });
	const ws = new WebSocket(phone.socketUrl(await phone.ticket()));
	const heard: string[] = [];
	ws.onmessage = (e) => {
		const m = JSON.parse(String(e.data)) as { t: string; id?: string; changed?: { props?: { Start?: string } }[] };
		if (m.t === 'sub' && m.id === 'cal') for (const item of m.changed ?? []) if (item.props?.Start) heard.push(item.props.Start);
	};
	await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));

	for (const day of ['2026-12-13', '2026-12-12', '2026-12-13']) {
		const before = heard.length;
		// As the plugin does on Obsidian's `modify` event: the file changed, nothing more.
		laptop.fs.put('Calendar/Dentist.md', `---\nStart: ${day}\n---\n`);
		laptop.engine.fileChanged('Calendar/Dentist.md');
		// The laptop sends it ~0.3 s later; the note's next log is 30 s away.
		await until(() => heard.slice(before).includes(day), 3000);
	}
	ws.close();
});
