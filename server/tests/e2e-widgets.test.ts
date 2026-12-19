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

test('a widget key reads and changes what its person may anywhere, its folders or not, and nothing sharing hides from them', async () => {
	// Basia's notes for Arthur: one shared as usual, one a rule of hers hides from him, one she marked Private.
	await basia.engine.api.setRules([{ id: 'hide', filter: 'file.inFolder("Basia hidden")', who: [laptop.info.personId], level: 'hidden' }]);
	basia.fs.put('Basia shared/recipes.md', 'soup\n- [ ] buy leeks\n');
	basia.fs.put('Basia hidden/gift.md', 'present: zanzibar\n- [ ] wrap it\n');
	basia.fs.put('Basia shared/diary.md', '---\nPrivate: true\n---\ndiary: kilimanjaro\n- [ ] her task\n');
	laptop.fs.put('Diary/mine.md', 'my diary\n- [ ] own task\n');
	await world.settle();
	// Premise: Arthur's full device sees exactly this split, so the key is graded against his rights, not luck.
	const seen = (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path);
	expect(seen).toEqual(expect.arrayContaining(['Basia shared/recipes.md', 'Diary/mine.md']));
	expect(seen).not.toContain('Basia hidden/gift.md');
	expect(seen).not.toContain('Basia shared/diary.md');
	const ids = Object.fromEntries((await basia.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]));

	// The key was paired (by an older Obsidian) with Lists and Calendar only; it now reads outside them too.
	const all = await widget.subscribe({ id: 'everything', filter: 'file.name != ""', text: true });
	const paths = all.items.map((i) => i.path);
	expect(paths).toEqual(expect.arrayContaining(['Diary/mine.md', 'Basia shared/recipes.md', 'Lists/shopping.md']));
	expect(paths).not.toContain('Basia hidden/gift.md');
	expect(paths).not.toContain('Basia shared/diary.md');
	expect(JSON.stringify(all)).not.toContain('zanzibar');
	expect(JSON.stringify(all)).not.toContain('kilimanjaro');

	// Its commands follow the same rights: his own note outside the old folders ticks; hidden ones don't exist.
	const mine = all.items.find((i) => i.path === 'Diary/mine.md')!;
	await widget.widgetCommand({ t: 'toggle-task', fileId: mine.fileId, n: 0, done: true, expect: 'own task' });
	for (const path of ['Basia hidden/gift.md', 'Basia shared/diary.md']) {
		const tick = await widget.widgetCommand({ t: 'toggle-task', fileId: ids[path], n: 0, done: true }).catch((x) => x);
		expect([path, tick.code]).toEqual([path, 'not-found']);
	}
	await world.settle();
	expect(laptop.fs.text('Diary/mine.md')).toBe('my diary\n- [x] own task\n');
	expect(basia.fs.text('Basia hidden/gift.md')).toBe('present: zanzibar\n- [ ] wrap it\n');
	expect(basia.fs.text('Basia shared/diary.md')).toBe('---\nPrivate: true\n---\ndiary: kilimanjaro\n- [ ] her task\n');
	await widget.unsubscribe('everything');
});

test('pairing a widget key needs no folders; folders an older Obsidian still sends are accepted and change nothing', async () => {
	for (const folders of [undefined, ['Lists'], ['.obsidian']]) {
		const keys = keysFrom(await generateKeys());
		const info = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('widget', false, folders), deviceName: 'Spare phone' }, keys);
		const spare = new Api(fetch, info, keys, Date.now);
		const paths = (await spare.subscribe({ id: 'mine', filter: 'file.inFolder("Diary")' })).items.map((i) => i.path);
		expect([folders, paths]).toEqual([folders, ['Diary/mine.md']]);
		// Still a limited key: its subscriptions and commands only.
		expect([folders, (await spare.snapshot().catch((x) => x)).code]).toEqual([folders, 'forbidden']);
		await laptop.engine.api.revokeDevice(info.deviceId);
	}
});

test('its socket only listens: it hears its own subscriptions change, nothing else, and is closed if it talks', async () => {
	await widget.subscribe({ id: 'listen', filter: 'file.inFolder("Lists")', text: true });
	// One that matches every file: it hears its person's files anywhere, and never one hidden from them.
	await widget.subscribe({ id: 'wide', filter: 'file.name != ""', text: true });
	// Another device's subscriptions, on the same notes and on notes the phone's don't match: they change during
	// the test, and the phone must hear neither.
	await laptop.engine.api.subscribe({ id: 'laptop-lists', filter: 'file.inFolder("Lists")', text: true });
	await laptop.engine.api.subscribe({ id: 'laptop-private', filter: 'file.inFolder("Private")', text: true });
	const ws = new WebSocket(widget.socketUrl(await widget.ticket()));
	const heard: { t: string; id?: string; added?: { path: string }[]; changed?: { path: string }[] }[] = [];
	let closed = null as number | null;
	ws.onmessage = (e) => heard.push(JSON.parse(String(e.data)));
	ws.onclose = (e) => (closed = e.code);
	await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));

	// A change its subscriptions match arrives at once, over the socket.
	laptop.fs.put('Lists/shopping.md', laptop.fs.text('Lists/shopping.md') + '- [ ] bread\n');
	await world.settle();
	await until(() => heard.some((m) => m.t === 'sub' && m.id === 'listen'), 5000);
	// Arthur's own new note anywhere reaches `wide`; Basia's notes hidden from him change too, and never do.
	laptop.fs.put('Private/secret.md', 'only the laptop subscribes to this folder\n');
	basia.fs.put('Basia hidden/gift.md', basia.fs.text('Basia hidden/gift.md') + '- [ ] card\n');
	basia.fs.put('Basia hidden/more.md', 'another secret: zanzibar\n');
	basia.fs.put('Basia shared/diary.md', basia.fs.text('Basia shared/diary.md') + 'more kilimanjaro\n');
	await world.settle();
	await until(() => heard.some((m) => [...(m.added ?? []), ...(m.changed ?? [])].some((i) => i.path === 'Private/secret.md')), 5000);
	// Never what the laptops are told (the log moving, people, notes).
	expect(heard.filter((m) => m.t !== 'sub')).toEqual([]);
	// Only its own subscriptions.
	expect([...new Set(heard.map((m) => m.id))].sort()).toEqual(['listen', 'shop', 'wide']);
	const paths = heard.flatMap((m) => [...(m.added ?? []), ...(m.changed ?? [])].map((i) => i.path));
	expect(paths).toContain('Lists/shopping.md');
	expect(paths.filter((p) => p.startsWith('Basia hidden/') || p === 'Basia shared/diary.md')).toEqual([]);
	expect(JSON.stringify(heard)).not.toContain('zanzibar');
	expect(JSON.stringify(heard)).not.toContain('kilimanjaro');
	// The laptop's subscriptions did change while the phone listened, so its silence about them means something.
	expect((await laptop.engine.api.subscription('laptop-private')).items.map((i) => i.path)).toEqual(['Private/secret.md']);
	expect((await laptop.engine.api.subscription('laptop-lists')).items[0].text).toContain('bread');

	// It may not send anything: the vault closes the socket.
	ws.send(JSON.stringify({ t: 'open', file: 'x' }));
	await until(() => closed !== null, 5000);
	expect(closed).toBe(4003);
	await widget.unsubscribe('listen');
	await widget.unsubscribe('wide');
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
