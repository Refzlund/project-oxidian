import { afterAll, beforeAll, expect, test } from 'bun:test';
import { generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { claimInvite, generateKeys, keysFrom, Api, type DeviceInfo } from '@oxidian/sync-client';
import { fromBase64, toBase64, toBase64Url, utf8 } from '@oxidian/protocol';
import { online, randomBytes, until, World, type TestDevice } from './harness';

/**
 * Installing a vault from the phone, through the real router and vault: the phone registers its step-up key, makes
 * join links only with a fresh step-up signature, its person's other devices are told of each device or person
 * link, and with an unused device code it downloads what a full device of its person would (snapshot, note texts,
 * chunks) without using the code up. The vault-only rules (expiry, a removed maker, folders) are
 * phone-links.test.ts.
 */
let world: World;
let laptop: TestDevice;
let basia: TestDevice;

/** A paired phone, with its step-up key. */
interface Phone {
	api: Api;
	info: DeviceInfo;
	/** Its step-up key's public half as it registers it: SPKI DER, base64url. */
	spki: string;
	/** A step-up signature by its key over `message`, as the app sends it: raw r||s, base64url. */
	sign(message: Uint8Array): Promise<string>;
}

/** The bytes a step-up signs, spelled out here as the app spells them (the contract, not the server's helper). */
const challenge = (vault: string, device: string, kind: string, at: number) => utf8.encode(`oxidian/step-up/v1/${vault}/${device}/${kind}/${at}`);

/** A phone joined with a widget `code`, with a fresh WebCrypto P-256 step-up key (not registered yet). */
async function pairPhone(code: string, name: string): Promise<Phone> {
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code, deviceName: name }, keys);
	const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
	const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)));
	const sign = async (message: Uint8Array) =>
		toBase64Url(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, message as BufferSource)));
	return { api: new Api(fetch, info, keys, Date.now), info, spki, sign };
}

/** A route's raw answer, signed in as `api`'s device. */
async function raw(api: Api, info: DeviceInfo, rest: string, init: RequestInit = {}): Promise<Response> {
	const token = await (api as unknown as { session(): Promise<string> }).session();
	const headers = new Headers(init.headers);
	headers.set('authorization', `Bearer ${token}`);
	if (init.body) headers.set('content-type', 'application/json');
	return fetch(`${info.server}/api/vaults/${info.vault}/${rest}`, { ...init, headers });
}

/** A JSON route's status and body. */
async function call(phone: Pick<Phone, 'api' | 'info'>, rest: string, body?: unknown): Promise<{ status: number; body: any }> {
	const res = await raw(phone.api, phone.info, rest, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
	return { status: res.status, body: await res.json() };
}

/** The last step-up time each phone signed, so the next is always later. */
const lastAt = new Map<string, number>();

/** @description A step-up time for this phone later than any it signed before: now, or one more than the last. */
function nextAt(phone: Phone): number {
	const at = Math.max(Date.now(), (lastAt.get(phone.info.deviceId) ?? 0) + 1);
	lastAt.set(phone.info.deviceId, at);
	return at;
}

/**
 * The phone's invite, with a step-up it signs now for this kind (or `stepUp` as given).
 * → GOTCHA: the server accepts each phone's `at` once and only rising, and a fast machine makes two invites in one
 *   millisecond (it failed the release build that way), so `at` is the later of now and the last one plus 1.
 */
async function invite(phone: Phone, body: Record<string, unknown>, stepUp?: { at: number; signature: string } | null) {
	const at = nextAt(phone);
	const step = stepUp === undefined ? { at, signature: await phone.sign(challenge(world.vault, phone.info.deviceId, String(body.kind), at)) } : stepUp;
	return call(phone, 'invites', step ? { ...body, stepUp: step } : body);
}

/** A device as a full device of its person reads through the ordinary routes. */
const asDevice = (d: TestDevice) => ({ api: d.engine.api, info: d.info });

let phone: Phone;
let basiaPhone: Phone;

beforeAll(async () => {
	world = new World();
	// The first plugin that shows a phone's link as itself; an older one is sent none (see the notice test).
	world.build = '0.6.2';
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	laptop.fs.put('Notes/a.md', 'shared with Basia\n');
	laptop.fs.put('Pics/shared.png', randomBytes(3000, 1));
	laptop.fs.put('Secret/plan.md', 'only Arthur\n');
	laptop.fs.put('Secret/scan.png', randomBytes(3000, 2));
	await laptop.engine.api.setRules([{ id: 's', filter: 'file.inFolder("Secret")', who: [basia.info.personId], level: 'hidden' }]);
	await world.settle();
	phone = await pairPhone(await laptop.engine.api.invite('widget'), "Arthur's phone");
	basiaPhone = await pairPhone(await basia.engine.api.invite('widget'), "Basia's phone");
});
afterAll(() => world.stop());

test('a phone registers its step-up key once: the same key again is done, another conflicts, and only an uncompressed P-256 SPKI is taken', async () => {
	const bad = (status: number, body: unknown) => ({ status, body });
	// Anything but the one form is refused before it is stored (Basia's phone, which has no key yet).
	const spki = fromBase64(basiaPhone.spki);
	const offCurve = spki.slice();
	offCurve[90] ^= 1;
	// The same key's point compressed: SPKI's header for a 33-byte point, 0x02 or 0x03 by y's parity, then x.
	const compressedHead = Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex');
	const compressed = new Uint8Array([...compressedHead, 0x02 | (spki[90] & 1), ...spki.subarray(27, 59)]);
	const p384 = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, ['sign', 'verify']);
	const p384Spki = new Uint8Array(await crypto.subtle.exportKey('spki', p384.publicKey));
	for (const key of [toBase64Url(offCurve), toBase64Url(compressed), toBase64Url(p384Spki), toBase64(spki), 'AAAA'])
		expect(await call(basiaPhone, 'device/step-up-key', { publicKey: key })).toEqual(bad(400, { error: 'bad-request' }));
	// The compressed key above is a real P-256 key in another form: the form, not the key, is what's refused.
	expect(compressed.length).toBe(59);

	expect(await call(phone, 'device/step-up-key', { publicKey: phone.spki })).toEqual({ status: 200, body: { ok: true } });
	expect(await call(phone, 'device/step-up-key', { publicKey: phone.spki })).toEqual({ status: 200, body: { ok: true } });
	expect(await call(phone, 'device/step-up-key', { publicKey: basiaPhone.spki })).toEqual(bad(409, { error: 'conflict' }));
	expect(await call(basiaPhone, 'device/step-up-key', { publicKey: basiaPhone.spki })).toEqual({ status: 200, body: { ok: true } });
});

test("a phone's invite needs a fresh step-up, signed by its own key over this vault, device and kind", async () => {
	const kind = { kind: 'device' };
	const signed = async (p: Phone, device: string, k: string, at: number) => ({ at, signature: await p.sign(challenge(world.vault, device, k, at)) });
	const forbidden = { status: 403, body: { error: 'forbidden' } };

	expect(await invite(phone, kind, null)).toEqual(forbidden);
	// Within two minutes either way of the server's clock, not beyond (the oldest accepted first: each must be newer).
	const now = Date.now();
	expect(await invite(phone, kind, await signed(phone, phone.info.deviceId, 'device', now - 125_000))).toEqual(forbidden);
	expect(await invite(phone, kind, await signed(phone, phone.info.deviceId, 'device', now + 125_000))).toEqual(forbidden);
	expect((await invite(phone, kind, await signed(phone, phone.info.deviceId, 'device', now - 115_000))).status).toBe(200);
	const made = await invite(phone, { ...kind, vaultName: 'Phone vault' });
	expect(made.status).toBe(200);
	expect(made.body.code).toMatch(/^[A-Za-z0-9_-]{24}$/);

	// The same signature sent twice: the second is refused, and so is a valid one older than the last accepted.
	const once = await signed(phone, phone.info.deviceId, 'device', nextAt(phone));
	expect((await invite(phone, kind, once)).status).toBe(200);
	expect(await invite(phone, kind, once)).toEqual(forbidden);
	expect(await invite(phone, kind, await signed(phone, phone.info.deviceId, 'device', once.at - 1))).toEqual(forbidden);

	// Another key, another device's or kind's challenge, and a signature over another `at` than the one sent.
	expect(await invite(phone, kind, await signed(basiaPhone, phone.info.deviceId, 'device', now))).toEqual(forbidden);
	expect(await invite(phone, kind, await signed(phone, basiaPhone.info.deviceId, 'device', now))).toEqual(forbidden);
	expect(await invite(phone, kind, await signed(phone, phone.info.deviceId, 'person', now))).toEqual(forbidden);
	expect(await invite(phone, kind, { at: now, signature: (await signed(phone, phone.info.deviceId, 'device', now - 1)).signature })).toEqual(forbidden);

	// People.invite's rules hold: Basia, no admin, may make a link for her own device but no person invite.
	expect((await invite(basiaPhone, kind)).status).toBe(200);
	expect(await invite(basiaPhone, { kind: 'person' })).toEqual(forbidden);
	// A full device is unchanged: no step-up needed, and one it sends is ignored.
	expect((await call(asDevice(laptop), 'invites', { kind: 'device', stepUp: { at: 0, signature: 'AAAA' } })).status).toBe(200);
});

test('the signature is raw r||s: a DER one by the same key is refused, and a key encoded by another library works', async () => {
	const third = await pairPhone(await laptop.engine.api.invite('widget'), "Arthur's tablet");
	const node = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
	const spki = toBase64Url(new Uint8Array(node.publicKey.export({ type: 'spki', format: 'der' })));
	expect((await call(third, 'device/step-up-key', { publicKey: spki })).status).toBe(200);
	const at = Date.now();
	const message = challenge(world.vault, third.info.deviceId, 'device', at);
	const p1363 = toBase64Url(new Uint8Array(nodeSign('sha256', message, { key: node.privateKey, dsaEncoding: 'ieee-p1363' })));
	const der = toBase64Url(new Uint8Array(nodeSign('sha256', message, { key: node.privateKey, dsaEncoding: 'der' })));
	expect(fromBase64(der)[0]).toBe(0x30);
	expect(await invite(third, { kind: 'device' }, { at, signature: der })).toEqual({ status: 403, body: { error: 'forbidden' } });
	expect((await invite(third, { kind: 'device' }, { at, signature: p1363 })).status).toBe(200);
});

test("a phone's device or person link is told to its person's other devices, with the phone's name and the link's kind", async () => {
	const phoneLinks = (d: TestDevice) => d.events.filter((e) => e.type === 'notice' && (e.value as { kind: string }).kind === 'phone-link').map((e) => e.value);
	// Another computer of Arthur's on plugin 0.6.1, which would show a phone's link as his recovery link used.
	world.build = '0.6.1';
	const oldPc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's old PC");
	world.build = '0.6.2';
	await online(oldPc);
	await until(() => oldPc.engine.connected);
	const before = phoneLinks(laptop).length;
	expect((await invite(phone, { kind: 'person' })).status).toBe(200);
	await until(() => phoneLinks(laptop).length === before + 1);
	expect(phoneLinks(laptop).at(-1)).toEqual({ id: expect.any(Number), kind: 'phone-link', deviceId: phone.info.deviceId, deviceName: "Arthur's phone", at: expect.any(Number), link: 'person' });
	// The old PC is sent none, live or when it asks: nothing at all is better than a false alarm.
	expect(phoneLinks(oldPc)).toEqual([]);
	expect((await call(asDevice(oldPc), 'notices')).body.notices).toEqual([]);
	// Pairing another phone tells nobody: the next notice the laptop gets is the device link made after it.
	expect((await invite(phone, { kind: 'widget' })).status).toBe(200);
	expect((await invite(phone, { kind: 'device' })).status).toBe(200);
	await until(() => phoneLinks(laptop).length === before + 2);
	expect(phoneLinks(laptop).slice(before).map((n) => (n as { link: string }).link)).toEqual(['person', 'device']);
	// Basia was told only of her own phone's links, never of Arthur's.
	expect(phoneLinks(basia).length).toBeGreaterThan(0);
	expect(phoneLinks(basia).every((n) => (n as { deviceId: string }).deviceId === basiaPhone.info.deviceId)).toBe(true);
});

test('with an unused device code of its own, a phone downloads what a full device of its person would, and the code stays usable', async () => {
	const code = (await invite(phone, { kind: 'device' })).body.code as string;
	const asLaptop = asDevice(laptop);
	// The ordinary routes stay closed to a phone.
	expect((await call(phone, 'snapshot')).status).toBe(403);

	const snapshot = await call(phone, `presync/${code}/snapshot`);
	expect(snapshot).toEqual(await call(asLaptop, 'snapshot'));
	const notes = (snapshot.body.files as { fileId: string; kind: string }[]).filter((f) => f.kind === 'note').map((f) => f.fileId);
	expect(notes.length).toBeGreaterThan(1);
	expect(await call(phone, `presync/${code}/notes/texts`, { ids: notes })).toEqual(await call(asLaptop, 'notes/texts', { ids: notes }));
	const pic = (snapshot.body.files as { path: string; chunks: { hash: string }[] }[]).find((f) => f.path === 'Pics/shared.png')!;
	const chunk = await raw(phone.api, phone.info, `presync/${code}/chunks/${pic.chunks[0].hash}`);
	expect(chunk.status).toBe(200);
	expect(new Uint8Array(await chunk.arrayBuffer())).toEqual(new Uint8Array(randomBytes(3000, 1)));

	// A full device reads through the ordinary routes, and Basia's phone can't use Arthur's code.
	expect(await call(asLaptop, `presync/${code}/snapshot`)).toEqual({ status: 403, body: { error: 'forbidden' } });
	expect(await call(basiaPhone, `presync/${code}/snapshot`)).toEqual({ status: 409, body: { error: 'invite-used' } });

	// The vault's Obsidian then joins with the same code; from then on it's spent for presync too.
	const keys = keysFrom(await generateKeys());
	const joined = await claimInvite(fetch, world.server.url, world.vault, { code, deviceName: 'Phone vault' }, keys);
	expect(joined.personId).toBe(laptop.info.personId);
	expect(await call(phone, `presync/${code}/snapshot`)).toEqual({ status: 409, body: { error: 'invite-used' } });
});

test("presync hides what the phone's person can't read, as their full device's reads do", async () => {
	const code = (await invite(basiaPhone, { kind: 'device' })).body.code as string;
	const files = (await call(basiaPhone, `presync/${code}/snapshot`)).body.files as { fileId: string; path: string; chunks?: { hash: string }[] }[];
	expect(files.map((f) => f.path).filter((p) => !p.startsWith('.')).sort()).toEqual(['Notes/a.md', 'Pics/shared.png']);

	const arthurCode = (await invite(phone, { kind: 'device' })).body.code as string;
	const arthurs = (await call(phone, `presync/${arthurCode}/snapshot`)).body.files as typeof files;
	const plan = arthurs.find((f) => f.path === 'Secret/plan.md')!;
	const scan = arthurs.find((f) => f.path === 'Secret/scan.png')!.chunks![0].hash;
	expect((await call(basiaPhone, `presync/${code}/notes/texts`, { ids: [plan.fileId] })).body).toEqual({ notes: [], missing: [plan.fileId], large: [], later: [] });
	expect((await raw(basiaPhone.api, basiaPhone.info, `presync/${code}/chunks/${scan}`)).status).toBe(404);
	expect((await raw(phone.api, phone.info, `presync/${arthurCode}/chunks/${scan}`)).status).toBe(200);
});

test("a step-up key set up more than 10 minutes after pairing is told to the person's other devices", async () => {
	const stepUpKeys = (d: TestDevice) => d.events.filter((e) => e.type === 'notice' && (e.value as { kind: string }).kind === 'step-up-key').map((e) => e.value);
	// Every phone so far registered its key right after pairing: nobody was told.
	expect(stepUpKeys(laptop)).toEqual([]);
	const late = await pairPhone(await laptop.engine.api.invite('widget'), "Arthur's old phone");
	world.server.advance(11 * 60_000);
	expect(await call(late, 'device/step-up-key', { publicKey: late.spki })).toEqual({ status: 200, body: { ok: true } });
	await until(() => stepUpKeys(laptop).length === 1);
	expect(stepUpKeys(laptop)[0]).toEqual({ id: expect.any(Number), kind: 'step-up-key', deviceId: late.info.deviceId, deviceName: "Arthur's old phone", at: expect.any(Number) });
	expect(stepUpKeys(basia)).toEqual([]);
});
