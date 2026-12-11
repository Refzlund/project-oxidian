import { describe, expect, test } from 'bun:test';
import { DEFAULT_RELAY, RelayClient, relayAddress, relaySettingProblem } from '../src/core/push';

describe('which push relay a vault server uses', () => {
	test('with no PUSH_RELAY set, Uidini’s relay, so phones get live updates without any setup', () => {
		expect(DEFAULT_RELAY).toBe('https://push.oxidian.app');
		expect(relayAddress(undefined)).toBe(DEFAULT_RELAY);
		expect(relayAddress('  ')).toBe(DEFAULT_RELAY);
	});

	test('`off`, and the other ways people write it, turn push off', () => {
		for (const off of ['off', ' OFF ', 'false', 'none', 'no', '0', 'disabled']) {
			expect(relayAddress(off)).toBeNull();
			expect(relaySettingProblem(off)).toBeNull();
		}
	});

	test('another https address is used as given, without trailing slashes', () => {
		expect(relayAddress('https://relay.example.com/')).toBe('https://relay.example.com');
		expect(relayAddress('https://relay.example.com')).toBe('https://relay.example.com');
		expect(relayAddress('http://127.0.0.1:8790')).toBe('http://127.0.0.1:8790');
	});

	test('a value that is no address, or not https, turns push off and says why', () => {
		for (const bad of ['ture', 'push.oxidian.app', 'http://relay.example.com', 'ftp://relay.example.com']) {
			expect(relayAddress(bad)).toBeNull();
			expect(relaySettingProblem(bad)).toContain('push is off');
		}
	});
});

describe('a failed wake is logged, at most once every 10 minutes', () => {
	const sql = { all: () => [{ value: JSON.stringify({ serverId: 's', key: 'k' }) }], run: () => {} } as never;

	test('a refused wake and a network failure are both reported, then quiet for 10 minutes', async () => {
		const warnings: string[] = [];
		const original = console.warn;
		console.warn = (m: string) => void warnings.push(m);
		try {
			let now = 0;
			let answer: () => Promise<Response> = async () => new Response('', { status: 429 });
			const client = new RelayClient(sql, 'https://relay.example.com', () => answer(), () => now);
			expect(await client.wake('d', 't')).toBe('failed');
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain('429');

			now += 60_000;
			answer = async () => {
				throw new Error('dns failure');
			};
			expect(await client.wake('d', 't')).toBe('failed');
			expect(warnings).toHaveLength(1);

			now += 10 * 60_000;
			expect(await client.wake('d', 't')).toBe('failed');
			expect(warnings).toHaveLength(2);
			expect(warnings[1]).toContain('dns failure');

			answer = async () => new Response('', { status: 200 });
			now += 10 * 60_000;
			expect(await client.wake('d', 't')).toBe('sent');
			expect(warnings).toHaveLength(2);
		} finally {
			console.warn = original;
		}
	});
});
