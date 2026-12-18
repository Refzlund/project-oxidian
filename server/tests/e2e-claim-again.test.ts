import { afterAll, beforeAll, expect, test } from 'bun:test';
import { generateKeys, keysFrom } from '@oxidian/sync-client';
import { LIMITS } from '@oxidian/protocol';
import { online, World, type TestDevice } from './harness';

/*
	The setup program claims an invite before it downloads, and may lose the answer (a dropped connection, a
	crash). It keeps the device key, so claiming again with the same key must give the same ids, not `invite-used`
	and not a second device. Only for that key, only while that device isn't removed, and never for the phone app,
	whose answer carried a one-time code for the phone's vault.
*/

let world: World;
let arthur: TestDevice;
let basia: TestDevice;
const core = () => world.server.core(world.vault);
const sql = () => core()['sql'];

/** A raw claim, as the setup program sends it. */
async function claim(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
	const res = await fetch(`${world.server.url}/api/vaults/${world.vault}/claim`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const newKey = async () => keysFrom(await generateKeys()).publicKey();
const devicesOf = (personId: string) => sql().all<{ n: number }>('SELECT COUNT(*) AS n FROM devices WHERE person_id = ?', personId)[0].n;
const noticesOf = (personId: string) => sql().all<{ n: number }>('SELECT COUNT(*) AS n FROM notices WHERE person_id = ?', personId)[0].n;
const noticeEvents = (d: TestDevice) => d.events.filter((e) => e.type === 'notice').length;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await world.settle();
});
afterAll(() => world.stop());

test('a new person claiming again with the same key gets the same ids, and still one person and one device', async () => {
	const code = await arthur.engine.api.invite('person');
	const publicKey = await newKey();
	const body = { code, personName: 'Celina', deviceName: "Celina's laptop", publicKey };
	const first = await claim(body);
	expect(first.status).toBe(200);
	const again = await claim(body);
	expect(again.status).toBe(200);
	expect(again.body).toEqual(first.body);
	expect(again.body).toEqual({ personId: first.body.personId, deviceId: first.body.deviceId, personName: 'Celina' });
	expect(sql().all<{ n: number }>("SELECT COUNT(*) AS n FROM people WHERE name = 'Celina'")[0].n).toBe(1);
	expect(devicesOf(first.body.personId as string)).toBe(1);
});

test("a device link made by someone else: claimed again, the person's devices are told once", async () => {
	// Arthur (an admin) makes a link for Basia: her devices are told when it's used, so a leaked link shows.
	const code = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId });
	const publicKey = await newKey();
	const body = { code, deviceName: "Basia's desktop", publicKey };
	const before = { devices: devicesOf(basia.info.personId), notices: noticesOf(basia.info.personId), events: noticeEvents(basia) };
	const first = await claim(body);
	expect(first.status).toBe(200);
	await world.settle();
	expect(noticeEvents(basia)).toBe(before.events + 1);
	const again = await claim(body);
	expect(again.status).toBe(200);
	expect(again.body).toEqual(first.body);
	await world.settle();
	expect(devicesOf(basia.info.personId)).toBe(before.devices + 1);
	expect(noticesOf(basia.info.personId)).toBe(before.notices + 1);
	expect(noticeEvents(basia)).toBe(before.events + 1);
});

test('another key claiming a used link is refused', async () => {
	const code = await arthur.engine.api.invite('device');
	expect((await claim({ code, deviceName: 'One', publicKey: await newKey() })).status).toBe(200);
	const other = await claim({ code, deviceName: 'One', publicKey: await newKey() });
	expect([other.status, other.body.error]).toEqual([409, 'invite-used']);
});

test('the same key is refused once its device was removed', async () => {
	const code = await arthur.engine.api.invite('device');
	const publicKey = await newKey();
	const first = await claim({ code, deviceName: 'Lost laptop', publicKey });
	await arthur.engine.api.revokeDevice(first.body.deviceId as string);
	const again = await claim({ code, deviceName: 'Lost laptop', publicKey });
	expect([again.status, again.body.error]).toEqual([409, 'invite-used']);
});

test('the phone app never gets a repeat: neither claiming again as the phone, nor after a phone claim', async () => {
	// Claimed by the setup program, then the same key claims again as the phone app.
	const code = await arthur.engine.api.invite('device');
	const publicKey = await newKey();
	expect((await claim({ code, deviceName: 'Laptop', publicKey })).status).toBe(200);
	const asPhone = await claim({ code, deviceName: 'Laptop', publicKey, phone: true });
	expect([asPhone.status, asPhone.body.error]).toEqual([409, 'invite-used']);

	// Claimed by the phone app (a limited key and a vault code), then the same key claims again either way.
	const phoneCode = await arthur.engine.api.invite('device');
	const phoneKey = await newKey();
	const byPhone = await claim({ code: phoneCode, deviceName: 'Phone', publicKey: phoneKey, phone: true });
	expect(byPhone.status).toBe(200);
	expect(byPhone.body.vaultCode).toBeString();
	for (const phone of [true, false]) {
		const again = await claim({ code: phoneCode, deviceName: 'Phone', publicKey: phoneKey, phone });
		expect([phone, again.status, again.body.error]).toEqual([phone, 409, 'invite-used']);
	}
});

test('a claim records the device it made; an invite never claimed has none', async () => {
	const code = await arthur.engine.api.invite('device');
	expect(sql().all<{ used_by: string | null }>('SELECT used_by FROM invites WHERE code = ?', code)[0].used_by).toBeNull();
	const first = await claim({ code, deviceName: 'Desk', publicKey: await newKey() });
	expect(sql().all<{ used_by: string | null }>('SELECT used_by FROM invites WHERE code = ?', code)[0].used_by).toBe(first.body.deviceId as string);
});

test('a widget key claiming again gets the same answer', async () => {
	const code = await arthur.engine.api.invite('widget');
	const publicKey = await newKey();
	const first = await claim({ code, deviceName: 'Widgets', publicKey });
	expect(first.body).toEqual({ personId: arthur.info.personId, deviceId: expect.any(String), personName: 'Arthur' });
	const again = await claim({ code, deviceName: 'Widgets', publicKey });
	expect([again.status, again.body]).toEqual([200, first.body]);
});

// Last: it moves the server's clock a day on.
test('a repeat still answers once the invite has expired; a link never used is refused by then', async () => {
	const used = await arthur.engine.api.invite('device');
	const unused = await arthur.engine.api.invite('device');
	const publicKey = await newKey();
	const first = await claim({ code: used, deviceName: 'Slow laptop', publicKey });
	world.server.advance(LIMITS.inviteMs + 60_000);
	// Premise: links made then have expired.
	const late = await claim({ code: unused, deviceName: 'Late', publicKey: await newKey() });
	expect([late.status, late.body.error]).toEqual([409, 'invite-used']);
	const again = await claim({ code: used, deviceName: 'Slow laptop', publicKey });
	expect([again.status, again.body]).toEqual([200, first.body]);
});
