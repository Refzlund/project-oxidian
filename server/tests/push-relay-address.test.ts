import { describe, expect, test } from 'bun:test';
import { DEFAULT_RELAY, relayAddress } from '../src/core/push';

describe('which push relay a vault server uses', () => {
	test('with no PUSH_RELAY set, Uidini’s relay, so phones get live updates without any setup', () => {
		expect(DEFAULT_RELAY).toBe('https://push.oxidian.app');
		expect(relayAddress(undefined)).toBe(DEFAULT_RELAY);
		expect(relayAddress('  ')).toBe(DEFAULT_RELAY);
	});

	test('`off` turns push off', () => {
		expect(relayAddress('off')).toBeNull();
		expect(relayAddress(' OFF ')).toBeNull();
	});

	test('another address is used as given, without trailing slashes', () => {
		expect(relayAddress('https://relay.example.com/')).toBe('https://relay.example.com');
		expect(relayAddress('https://relay.example.com')).toBe('https://relay.example.com');
	});
});
