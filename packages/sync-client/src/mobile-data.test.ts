import { describe, expect, test } from 'bun:test';
import { MOBILE_DATA_DEFAULTS, type MobileDataLimits, type MobileDataSettings } from '@oxidian/protocol';
import { MemoryStore } from './memory';
import { HOUR_MS, MOBILE_METER, MobileData, WaitingForWifi, type NetworkState, type WaitReason } from './mobile-data';

/*
	The mobile-data policy on its own: which transfers wait, the rolling hour, the pile of new files, the network's
	say. The engine's use of it (placeholders, waiting lists, resuming) is graded end to end in
	server/tests/e2e-mobile-data.test.ts.
*/

const MB = 1_000_000;
const HOME: MobileDataLimits = { maxFileBytes: 10 * MB, bytesPerHour: 30 * MB, waitAboveFiles: 5 };
const ROAMING: MobileDataLimits = { maxFileBytes: 1 * MB, bytesPerHour: 'unlimited', waitAboveFiles: 'never' };

/** A policy on a network the test sets, with its own clock and store, and the refusals it told of. */
function policy(network: NetworkState | null = { mobile: true, roaming: false }, settings: Partial<MobileDataSettings> = {}) {
	// On a minute's start: the meter counts per minute.
	const clock = { at: 16_667 * 60_000, now: () => clock.at, after: () => () => {} };
	const store = new MemoryStore();
	const net = { now: network };
	const refused: WaitReason[] = [];
	const mobile = new MobileData(
		store,
		clock,
		() => net.now ?? { mobile: false, roaming: false },
		async () => ({ ...MOBILE_DATA_DEFAULTS, changedAt: 1, home: HOME, roaming: ROAMING, ...settings }),
		(reason) => refused.push(reason)
	);
	return { mobile, clock, store, net, refused };
}

describe('which limits hold', () => {
	test('none on Wi-Fi, or without a network port (a desktop)', async () => {
		const { mobile } = policy(null);
		await mobile.refresh();
		expect(mobile.limits()).toBeNull();
		expect(new MobileData(new MemoryStore(), { now: () => 0, after: () => () => {} }).limits()).toBeNull();
	});

	test('at home the home limits, abroad the roaming ones, and when abroad is unknown the stricter of each', async () => {
		const { mobile, net } = policy();
		await mobile.refresh();
		expect(mobile.limits()).toEqual(HOME);
		net.now = { mobile: true, roaming: true };
		expect(mobile.limits()).toEqual(ROAMING);
		net.now = { mobile: true, roaming: false, roamingUnknown: true };
		expect(mobile.limits()).toEqual({ maxFileBytes: 1 * MB, bytesPerHour: 30 * MB, waitAboveFiles: 5 });
	});

	test('before the limits are read, the defaults hold', () => {
		const { mobile } = policy();
		expect(mobile.limits()).toEqual(MOBILE_DATA_DEFAULTS.home);
	});
});

describe('a file transfer on mobile data', () => {
	test('waits over the size limit; `never` stops every size, `always` none', async () => {
		const { mobile } = policy({ mobile: true, roaming: false }, { home: { ...HOME } });
		await mobile.refresh();
		expect(await mobile.waitsFor(10 * MB)).toBeNull();
		expect(await mobile.waitsFor(10 * MB + 1)).toBe('size');

		const never = policy({ mobile: true, roaming: false }, { home: { ...HOME, maxFileBytes: 'never' } });
		await never.mobile.refresh();
		expect(await never.mobile.waitsFor(0)).toBe('size');

		const always = policy({ mobile: true, roaming: false }, { home: { ...HOME, maxFileBytes: 'always', bytesPerHour: 'unlimited' } });
		await always.mobile.refresh();
		expect(await always.mobile.waitsFor(5_000 * MB)).toBeNull();
	});

	test('waits when it would take the rolling hour past its cap, up and down together; room comes back an hour on', async () => {
		const { mobile, clock, store, refused } = policy(undefined, { home: { ...HOME, maxFileBytes: 'always' } });
		await mobile.refresh();
		await mobile.spent(10 * MB);
		clock.at += 10 * 60_000;
		await mobile.spent(15 * MB);
		// 25 of 30 used: 5 more fit, 6 don't.
		expect(await mobile.waitsFor(5 * MB)).toBeNull();
		await expect(mobile.check('Pics/a.png', 6 * MB)).rejects.toBeInstanceOf(WaitingForWifi);
		expect(mobile.waiting.get('Pics/a.png')).toBe('hour');
		expect(refused).toEqual(['hour']);
		// The meter is kept in the store (a restart doesn't forget the hour).
		expect(await store.get(MOBILE_METER)).toHaveLength(2);
		expect(await mobile.roomAt()).toBe(clock.at - 10 * 60_000 + HOUR_MS);

		// An hour after the first bytes, they no longer count: 15 used.
		clock.at += 50 * 60_000;
		expect(await mobile.waitsFor(15 * MB)).toBeNull();
		expect(await mobile.waitsFor(15 * MB + 1)).toBe('hour');
		clock.at += 10 * 60_000;
		expect(await mobile.roomAt()).toBeNull();
		expect(await mobile.waitsFor(30 * MB)).toBeNull();
	});

	test('the meter keeps one count per minute, however many transfers (the store never holds more than an hour of minutes)', async () => {
		const { mobile, clock, store } = policy(undefined, { home: { ...HOME, maxFileBytes: 'always' } });
		await mobile.refresh();
		for (let i = 0; i < 100; i++) {
			await mobile.spent(1000);
			clock.at += 1_000;
		}
		// 100 seconds from a minute's start: two minutes.
		expect(await store.get(MOBILE_METER)).toEqual([
			[16_667 * 60_000, 60_000],
			[16_668 * 60_000, 40_000]
		]);
	});

	test('a fresh policy reads the hour from the store', async () => {
		const first = policy();
		await first.mobile.spent(29 * MB);
		const again = new MobileData(first.store, first.clock, () => ({ mobile: true, roaming: false }), async () => ({ ...MOBILE_DATA_DEFAULTS, changedAt: 1, home: HOME, roaming: ROAMING }));
		await again.refresh();
		expect(await again.waitsFor(2 * MB)).toBe('hour');
	});

	test('bytes on Wi-Fi are not counted', async () => {
		const { mobile, net, store } = policy(null, { home: { ...HOME, maxFileBytes: 'always' } });
		await mobile.spent(100 * MB);
		expect(await store.get(MOBILE_METER)).toBeUndefined();
		net.now = { mobile: true, roaming: false };
		await mobile.refresh();
		expect(await mobile.waitsFor(30 * MB)).toBeNull();
	});

	test("the person's own request always goes, and still counts in the hour", async () => {
		const { mobile } = policy({ mobile: true, roaming: true });
		await mobile.refresh();
		expect(await mobile.waitsFor(5 * MB)).toBe('size');
		await mobile.byPerson(async () => {
			expect(await mobile.waitsFor(5_000 * MB)).toBeNull();
			await mobile.check('Pics/big.png', 5_000 * MB);
			await mobile.spent(5 * MB);
		});
		// Only while it runs.
		expect(await mobile.waitsFor(5 * MB)).toBe('size');
		expect(mobile.waiting.size).toBe(0);
	});

	test('a file that travelled no longer waits', async () => {
		const { mobile } = policy();
		await mobile.refresh();
		await expect(mobile.check('a.png', 11 * MB)).rejects.toThrow('Waiting for Wi-Fi');
		mobile.passed('a.png');
		expect(mobile.waiting.size).toBe(0);
	});
});

describe('a pile of new files', () => {
	test('waits when more than the limit, never on Wi-Fi, and never with `never`', async () => {
		const { mobile, net } = policy();
		await mobile.refresh();
		expect(mobile.newFilesWait(5)).toBe(false);
		expect(mobile.newFilesWait(6)).toBe(true);
		net.now = { mobile: true, roaming: true };
		expect(mobile.newFilesWait(10_000)).toBe(false);
		net.now = { mobile: false, roaming: false };
		expect(mobile.newFilesWait(10_000)).toBe(false);
	});

	test('abroad by default, a single new file waits', async () => {
		const { mobile } = policy({ mobile: true, roaming: true }, { roaming: MOBILE_DATA_DEFAULTS.roaming });
		await mobile.refresh();
		expect(mobile.newFilesWait(0)).toBe(false);
		expect(mobile.newFilesWait(1)).toBe(true);
	});
});
