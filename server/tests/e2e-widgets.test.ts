import { afterAll, beforeAll, expect, test } from 'bun:test';
import { claimInvite, generateKeys, keysFrom, Api, type DeviceInfo } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';

/**
 * The widget app: paired with a limited key (its subscriptions, push token and widget commands only), it ticks and
 * adds to-dos and adds calendar notes with small commands. The server makes each change in the note, so an
 * editor that has it open sees it live, and every other device gets it as an ordinary change.
 */
let world: World;
let laptop: TestDevice;
let basia: TestDevice;
let widget: Api;
let widgetInfo: DeviceInfo;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	const keys = keysFrom(await generateKeys());
	widgetInfo = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('widget', false, ['Lists', 'Calendar']), deviceName: "Arthur's widgets" }, keys);
	widget = new Api(fetch, widgetInfo, keys, Date.now);
	laptop.fs.put('Lists/shopping.md', '# Shopping\n- [ ] milk\n- [x] eggs\n');
	await world.settle();
});
afterAll(() => world.stop());

test("the limited key can't read the vault, open a socket, or change anything else", async () => {
	expect(widgetInfo.personId).toBe(laptop.info.personId);
	for (const call of [
		() => widget.snapshot(),
		() => widget.changes(0),
		() => widget.invite('device'),
		() => widget.invite('widget', false, ['Lists']),
		() => widget.rules(),
		() => widget.people(),
		() => widget.heldFiles(),
		() => widget.missing(['a'.repeat(64)]),
		() => widget.commit([{ op: 'delete', fileId: 'x', base: 1 }])
	]) {
		const e = await call().catch((x) => x);
		expect(e.code).toBe('forbidden');
	}
});

test('it can subscribe and tick a to-do; the open editor on the laptop sees it live, and the disk follows', async () => {
	const answer = await widget.subscribe({ id: 'shop', filter: 'file.inFolder("Lists")', text: true });
	const item = answer.items[0];
	expect(item.text).toBe('# Shopping\n- [ ] milk\n- [x] eggs\n');
	const live = (await laptop.engine.openNote('Lists/shopping.md'))!;
	await until(() => (laptop.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(live.fileId));

	await widget.widgetCommand({ t: 'toggle-task', fileId: item.fileId, n: 0, done: true, expect: 'milk' });
	await until(() => live.text.toString().includes('- [x] milk'));
	await widget.widgetCommand({ t: 'add-task', fileId: item.fileId, text: 'butter' });
	await until(() => live.text.toString().includes('- [ ] butter'));
	expect((await widget.subscription('shop')).items[0].text).toBe('# Shopping\n- [x] milk\n- [x] eggs\n- [ ] butter\n');
	live.close();
	await world.settle();
	expect(laptop.fs.text('Lists/shopping.md')).toBe('# Shopping\n- [x] milk\n- [x] eggs\n- [ ] butter\n');
	expect(basia.fs.text('Lists/shopping.md')).toBe('# Shopping\n- [x] milk\n- [x] eggs\n- [ ] butter\n');
});

test('a to-do that changed since the widget showed it is refused, so the wrong one is never ticked', async () => {
	const fileId = (await widget.subscription('shop')).items[0].fileId;
	const e = await widget.widgetCommand({ t: 'toggle-task', fileId, n: 0, done: false, expect: 'oat milk' }).catch((x) => x);
	expect(e.code).toBe('conflict');
	const gone = await widget.widgetCommand({ t: 'toggle-task', fileId, n: 9, done: true }).catch((x) => x);
	expect(gone.code).toBe('not-found');
});

test('adding a calendar note: an ordinary note of the widget person, in the folder, with its properties', async () => {
	const { fileId } = await widget.widgetCommand({ t: 'add-note', folder: 'Calendar', name: 'Dentist', properties: { 'Start Date': '2026-12-11', title: 'Dentist' } });
	await world.settle();
	expect(laptop.fs.text('Calendar/Dentist.md')).toBe('---\nStart Date: 2026-12-11\ntitle: Dentist\n---\n');
	// Someone else gets it after its short hold (made with its text), which settle has passed.
	expect(basia.fs.text('Calendar/Dentist.md')).toBe('---\nStart Date: 2026-12-11\ntitle: Dentist\n---\n');
	expect(fileId).toBeTruthy();
	const taken = await widget.widgetCommand({ t: 'add-note', folder: 'Calendar', name: 'Dentist' }).catch((x) => x);
	expect(taken.code).toBe('path-taken');
	const escape = await widget.widgetCommand({ t: 'add-note', folder: '../.obsidian', name: 'x' }).catch((x) => x);
	expect(escape.code).toBe('bad-request');
});

test("a widget can't change a note its person may only read, or see one hidden from them", async () => {
	await laptop.engine.api.setRules([
		{ id: 'r', filter: 'file.inFolder("Lists")', who: [basia.info.personId], level: 'read' },
		{ id: 'h', filter: 'file.inFolder("Secret")', who: [basia.info.personId], level: 'hidden' }
	]);
	laptop.fs.put('Secret/plans.md', '- [ ] surprise\n');
	await world.settle();
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code: await basia.engine.api.invite('widget', false, ['Lists', 'Secret']), deviceName: "Basia's widgets" }, keys);
	const basiaWidget = new Api(fetch, info, keys, Date.now);
	const shopping = (await basia.engine.api.snapshot()).files.find((f) => f.path === 'Lists/shopping.md')!;
	const ro = await basiaWidget.widgetCommand({ t: 'toggle-task', fileId: shopping.fileId, n: 3, done: true }).catch((x) => x);
	expect(ro.code).toBe('forbidden');
	const secret = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Secret/plans.md')!;
	const hidden = await basiaWidget.widgetCommand({ t: 'toggle-task', fileId: secret.fileId, n: 0, done: true }).catch((x) => x);
	expect(hidden.code).toBe('not-found');
	expect(laptop.fs.text('Secret/plans.md')).toBe('- [ ] surprise\n');
});

test("a widget key sees and changes only the folders it was paired with", async () => {
	laptop.fs.put('Diary/secret.md', 'my diary: zanzibar\n- [ ] private task\n');
	await world.settle();
	// Even the broadest subscription, with text, returns only its folders.
	const all = await widget.subscribe({ id: 'everything', filter: 'file.name != ""', text: true });
	expect(all.items.map((i) => i.path).every((p) => p.startsWith('Lists/') || p.startsWith('Calendar/'))).toBe(true);
	expect(JSON.stringify(all)).not.toContain('zanzibar');
	const diary = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Diary/secret.md')!;
	const tick = await widget.widgetCommand({ t: 'toggle-task', fileId: diary.fileId, n: 0, done: true }).catch((x) => x);
	expect(tick.code).toBe('not-found');
	const outside = await widget.widgetCommand({ t: 'add-note', folder: 'Diary', name: 'x' }).catch((x) => x);
	expect(outside.code).toBe('forbidden');
	// A widget must be paired with folders.
	expect((await laptop.engine.api.invite('widget').catch((x) => x)).code).toBe('bad-request');
	expect((await laptop.engine.api.invite('widget', false, ['.obsidian']).catch((x) => x)).code).toBe('bad-request');
	expect(laptop.fs.text('Diary/secret.md')).toBe('my diary: zanzibar\n- [ ] private task\n');
});

test('its socket only listens: it hears its own subscriptions change, nothing else, and is closed if it talks', async () => {
	await widget.subscribe({ id: 'listen', filter: 'file.inFolder("Lists")', text: true });
	// Another device's subscriptions, on the same notes and on notes outside the phone's folders: they change
	// during the test, and the phone must hear neither.
	await laptop.engine.api.subscribe({ id: 'laptop-lists', filter: 'file.inFolder("Lists")', text: true });
	await laptop.engine.api.subscribe({ id: 'laptop-private', filter: 'file.inFolder("Private")', text: true });
	const ws = new WebSocket(widget.socketUrl(await widget.ticket()));
	const heard: { t: string; id?: string; added?: { path: string }[]; changed?: { path: string }[] }[] = [];
	let closed = null as number | null;
	ws.onmessage = (e) => heard.push(JSON.parse(String(e.data)));
	ws.onclose = (e) => (closed = e.code);
	await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));

	// Inside its folders: the change arrives at once, over the socket.
	laptop.fs.put('Lists/shopping.md', laptop.fs.text('Lists/shopping.md') + '- [ ] bread\n');
	await world.settle();
	await until(() => heard.some((m) => m.t === 'sub' && m.id === 'listen'), 5000);
	// Outside them, and everything the laptops are told (the log moving, people, notes): never.
	laptop.fs.put('Private/secret.md', 'not for the phone\n');
	await world.settle();
	expect(heard.filter((m) => m.t !== 'sub')).toEqual([]);
	// Only its own subscriptions, and only notes inside its folders (`everything` matches any note).
	expect([...new Set(heard.map((m) => m.id))].sort()).toEqual(['everything', 'listen', 'shop']);
	const paths = heard.flatMap((m) => [...(m.added ?? []), ...(m.changed ?? [])].map((i) => i.path));
	expect(paths).toContain('Lists/shopping.md');
	expect(paths.filter((p) => !p.startsWith('Lists/') && !p.startsWith('Calendar/'))).toEqual([]);
	// The laptop's subscriptions did change while the phone listened, so its silence about them means something.
	expect((await laptop.engine.api.subscription('laptop-private')).items.map((i) => i.path)).toEqual(['Private/secret.md']);
	expect((await laptop.engine.api.subscription('laptop-lists')).items[0].text).toContain('bread');

	// It may not send anything: the vault closes the socket.
	ws.send(JSON.stringify({ t: 'open', file: 'x' }));
	await until(() => closed !== null, 5000);
	expect(closed).toBe(4003);
	await widget.unsubscribe('listen');
	await laptop.engine.api.unsubscribe('laptop-lists');
	await laptop.engine.api.unsubscribe('laptop-private');
});

test('removing the phone closes its socket, and it gets no new ticket', async () => {
	const ws = new WebSocket(widget.socketUrl(await widget.ticket()));
	let closed = null as number | null;
	ws.onclose = (e) => (closed = e.code);
	await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
	await laptop.engine.api.revokeDevice(widgetInfo.deviceId);
	await until(() => closed !== null, 5000);
	expect(closed).toBe(4003);
	expect((await widget.ticket().catch((x) => x)).code).toMatch(/revoked|unauthorized/);
});
