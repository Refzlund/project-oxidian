import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Api, claimInvite, generateKeys, keysFrom, type DeviceInfo } from '@oxidian/sync-client';
import type { Person } from '@oxidian/protocol';
import { online, until, World, type TestDevice } from './harness';

/**
 * Comment authors' colours and devices' builds, through the real router and vault: each person's sync colour on
 * the server, each device's build reported at sign-in, and "is every device that syncs this file on build V?".
 *
 * Arthur's laptop and Basia report 0.2.0; Carl's laptop reports nothing (a build from before builds were
 * reported). Arthur's tablet and his phone app are driven by hand, so a test can sign them in with any build.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let carl: TestDevice;
let tabletInfo: DeviceInfo;
let tabletKeys: ReturnType<typeof keysFrom>;
let phoneInfo: DeviceInfo;
let phoneKeys: ReturnType<typeof keysFrom>;

/**
 * Signs a device in afresh, reporting `build` (or none), the way a device does at each sign-in. The session itself,
 * so the phone app's limited key signs in the same way.
 */
const signIn = async (info: DeviceInfo, keys: ReturnType<typeof keysFrom>, build?: string) => {
	await (new Api(fetch, info, keys, Date.now, build) as unknown as { session(): Promise<string> }).session();
};
const idOf = (path: string) => arthur.engine.fileIdOf(path)!;
const personOf = async (d: TestDevice, personId: string): Promise<Person | undefined> => (await d.engine.api.people()).people.find((p) => p.personId === personId);

beforeAll(async () => {
	world = new World();
	world.build = '0.2.0';
	arthur = await world.setup('Arthur');
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	world.build = undefined;
	carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	await online(arthur);
	await online(basia);

	tabletKeys = keysFrom(await generateKeys());
	tabletInfo = await claimInvite(fetch, world.server.url, world.vault, { code: await arthur.engine.api.invite('device'), deviceName: "Arthur's tablet" }, tabletKeys);
	phoneKeys = keysFrom(await generateKeys());
	phoneInfo = await claimInvite(fetch, world.server.url, world.vault, { code: await arthur.engine.api.invite('widget', false, ['Lists']), deviceName: "Arthur's phone" }, phoneKeys);

	arthur.fs.put('Plain.md', 'for everyone\n');
	arthur.fs.put('Mine.md', '---\nPrivate: true\n---\njust me\n');
	arthur.fs.put('Lists/shopping.md', '- [ ] milk\n');
	await world.settle();
});
afterAll(() => world.stop());

test("a person's colour reaches the server when the setting changes, and everyone sees it", async () => {
	// The harness's cursor colour is '#f00', which isn't #rrggbb: it is never sent, so nobody has a colour yet.
	expect((await personOf(basia, arthur.info.personId))?.color).toBeUndefined();

	arthur.engine.setColor('#7C3AED');
	await until(async () => (await personOf(basia, arthur.info.personId))?.color === '#7c3aed');
	expect((await personOf(arthur, arthur.info.personId))?.color).toBe('#7c3aed');
	expect((await personOf(arthur, basia.info.personId))?.color).toBeUndefined();
});

test('a colour set before sync connects is sent on connect', async () => {
	carl.engine.setColor('#00aa00');
	await online(carl);
	await until(async () => (await personOf(arthur, carl.info.personId))?.color === '#00aa00');
});

test('a colour is #rrggbb, and only ever the caller’s own', async () => {
	await expect(basia.engine.api.setColor('red')).rejects.toMatchObject({ code: 'bad-request' });
	await basia.engine.api.setColor('#123456');
	expect((await personOf(arthur, basia.info.personId))?.color).toBe('#123456');
	expect((await personOf(arthur, arthur.info.personId))?.color).toBe('#7c3aed');
});

test('each device reports its build at sign-in, shown with its devices', async () => {
	const devices = (await arthur.engine.api.people()).devices;
	expect(devices.find((d) => d.deviceId === arthur.info.deviceId)?.build).toBe('0.2.0');
	const carlsLaptop = devices.find((d) => d.deviceId === carl.info.deviceId);
	expect(carlsLaptop).toBeDefined();
	expect(carlsLaptop?.build).toBeUndefined();
	// Not signed in yet: nothing reported.
	expect(devices.find((d) => d.deviceId === tabletInfo.deviceId)?.build).toBeUndefined();
});

test('a shared file counts the devices of everyone who reads it; a private one only its owner’s', async () => {
	// Arthur's laptop and tablet, Basia's and Carl's laptops. The tablet and Carl haven't reported 0.2.0 or later.
	expect(await arthur.engine.api.fileBuilds(idOf('Plain.md'), '0.2.0')).toEqual({ devices: 4, behind: 2 });
	expect(await arthur.engine.api.fileBuilds(idOf('Mine.md'), '0.2.0')).toEqual({ devices: 2, behind: 1 });

	await signIn(tabletInfo, tabletKeys, '0.2.1');
	expect(await arthur.engine.api.fileBuilds(idOf('Plain.md'), '0.2.0')).toEqual({ devices: 4, behind: 1 });
	expect(await arthur.engine.api.fileBuilds(idOf('Mine.md'), '0.2.0')).toEqual({ devices: 2, behind: 0 });
	// A later build is asked for: only the tablet has it.
	expect(await arthur.engine.api.fileBuilds(idOf('Mine.md'), '0.2.1')).toEqual({ devices: 2, behind: 1 });
	// Anyone who reads the file may ask, and gets the same count.
	expect(await basia.engine.api.fileBuilds(idOf('Plain.md'), '0.2.0')).toEqual({ devices: 4, behind: 1 });
});

test('a device signing in with no build, after reporting one, counts as older again', async () => {
	await signIn(tabletInfo, tabletKeys, '0.2.1');
	expect(await arthur.engine.api.fileBuilds(idOf('Mine.md'), '0.2.0')).toEqual({ devices: 2, behind: 0 });
	await signIn(tabletInfo, tabletKeys);
	expect(await arthur.engine.api.fileBuilds(idOf('Mine.md'), '0.2.0')).toEqual({ devices: 2, behind: 1 });
});

test('the phone app counts only when a companion build is asked about, for any file its person may read', async () => {
	await signIn(phoneInfo, phoneKeys, '1.0.0');
	const plain = await arthur.engine.api.fileBuilds(idOf('Plain.md'), '0.2.0');
	const list = idOf('Lists/shopping.md');
	const without = await arthur.engine.api.fileBuilds(list, '0.2.0');
	expect(without).toEqual(plain);
	expect(await arthur.engine.api.fileBuilds(list, '0.2.0', '1.0.0')).toEqual({ devices: plain.devices + 1, behind: plain.behind });
	expect(await arthur.engine.api.fileBuilds(list, '0.2.0', '1.1.0')).toEqual({ devices: plain.devices + 1, behind: plain.behind + 1 });
	// Plain.md is outside Lists, the only folder an older Obsidian paired the phone with: it counts there too.
	expect(await arthur.engine.api.fileBuilds(idOf('Plain.md'), '0.2.0', '1.1.0')).toEqual({ devices: plain.devices + 1, behind: plain.behind + 1 });
	// Basia's private note, which Arthur can't read: his phone never counts.
	basia.fs.put('Hers.md', '---\nPrivate: true\n---\njust her\n');
	await world.settle();
	const hers = basia.engine.fileIdOf('Hers.md')!;
	expect(await basia.engine.api.fileBuilds(hers, '0.2.0', '1.1.0')).toEqual(await basia.engine.api.fileBuilds(hers, '0.2.0'));
});

test("a file the caller can't read, or a build that isn't numbered, is refused", async () => {
	await expect(basia.engine.api.fileBuilds(idOf('Mine.md'), '0.2.0')).rejects.toMatchObject({ code: 'not-found' });
	await expect(arthur.engine.api.fileBuilds('nosuchfile', '0.2.0')).rejects.toMatchObject({ code: 'not-found' });
	await expect(arthur.engine.api.fileBuilds(idOf('Plain.md'), '0.2.0-dev')).rejects.toMatchObject({ code: 'bad-request' });
	await expect(arthur.engine.api.fileBuilds(idOf('Plain.md'), '0.2.0', 'latest')).rejects.toMatchObject({ code: 'bad-request' });
	// The phone app's limited key can't ask.
	const phone = new Api(fetch, phoneInfo, phoneKeys, Date.now, '1.0.0');
	await expect(phone.fileBuilds(idOf('Lists/shopping.md'), '0.2.0')).rejects.toMatchObject({ code: 'forbidden' });
	await expect(phone.setColor('#123456')).rejects.toMatchObject({ code: 'forbidden' });
});

test('a removed device stops counting', async () => {
	const before = await arthur.engine.api.fileBuilds(idOf('Mine.md'), '0.2.0');
	await arthur.engine.api.revokeDevice(tabletInfo.deviceId);
	expect(await arthur.engine.api.fileBuilds(idOf('Mine.md'), '0.2.0')).toEqual({ devices: before.devices - 1, behind: before.behind - 1 });
});

test('someone a new file is about to open up to (its 30-second wait) counts already', async () => {
	arthur.fs.put('Fresh.md', 'just written\n');
	// Arthur's own upload, with the server's clock standing still: the file waits before it reaches anyone else.
	await arthur.engine.syncNow();
	const fresh = idOf('Fresh.md');
	const sharing = await arthur.engine.api.sharingTree();
	const waiting = sharing.entries.find((e) => e.fileId === fresh)?.mine?.access ?? [];
	// The premise: nobody else may read it yet, and Basia and Carl are waiting for it.
	expect(waiting.map((a) => [a.level, a.pending !== null])).toEqual(waiting.map(() => ['hidden', true]));
	expect(waiting.map((a) => a.person).sort()).toEqual([basia.info.personId, carl.info.personId].sort());
	const plain = await arthur.engine.api.fileBuilds(idOf('Plain.md'), '0.2.0');
	expect(await arthur.engine.api.fileBuilds(fresh, '0.2.0')).toEqual(plain);
});
