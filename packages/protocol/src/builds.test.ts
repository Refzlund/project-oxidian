import { expect, test } from 'bun:test';
import { buildAtLeast, ColorRequest, isBuild, parse, SessionRequest } from './index';

test('a build qualifies when it is the asked build or later, compared number by number', () => {
	expect(buildAtLeast('0.2.0', '0.2.0')).toBe(true);
	expect(buildAtLeast('0.2.1', '0.2.0')).toBe(true);
	expect(buildAtLeast('0.10.0', '0.9.0')).toBe(true);
	expect(buildAtLeast('1', '0.9.9')).toBe(true);
	expect(buildAtLeast('0.1.9', '0.2.0')).toBe(false);
	expect(buildAtLeast('0.9.0', '0.10.0')).toBe(false);
});

test('a device that reported no build, or one that is not numbered, counts as older', () => {
	expect(buildAtLeast(null, '0.0.0')).toBe(false);
	expect(buildAtLeast(undefined, '0.0.0')).toBe(false);
	expect(buildAtLeast('', '0.0.0')).toBe(false);
	expect(buildAtLeast('0.3.0-dev', '0.2.0')).toBe(false);
	expect(buildAtLeast('v0.3.0', '0.2.0')).toBe(false);
	expect(isBuild('0.2.0')).toBe(true);
	expect(isBuild('0.2')).toBe(true);
	expect(isBuild('0.2.0.1')).toBe(false);
	expect(isBuild('')).toBe(false);
});

test("a session request carries the device's build, and an odd one never stops the sign-in", () => {
	const base = { deviceId: 'd1', at: 1, signature: 'c2ln' };
	expect(parse(SessionRequest, base)).toEqual(base);
	expect(parse(SessionRequest, { ...base, build: '0.2.0' })).toEqual({ ...base, build: '0.2.0' });
	expect(parse(SessionRequest, { ...base, build: '0.2.0-dev+abc' })).toMatchObject({ build: '0.2.0-dev+abc' });
	expect(parse(SessionRequest, { ...base, build: 'x'.repeat(41) })).toBeNull();
});

test('a colour is #rrggbb', () => {
	expect(parse(ColorRequest, { color: '#7c3aed' })).toEqual({ color: '#7c3aed' });
	expect(parse(ColorRequest, { color: '#7C3AED' })).not.toBeNull();
	expect(parse(ColorRequest, { color: '7c3aed' })).toBeNull();
	expect(parse(ColorRequest, { color: '#7c3' })).toBeNull();
	expect(parse(ColorRequest, { color: 'red' })).toBeNull();
	expect(parse(ColorRequest, { color: '#7c3aed; x' })).toBeNull();
});
