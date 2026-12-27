import { expect, test } from 'bun:test';
import { buildAtLeast, ColorRequest, isBuild, outdatedSetup, parse, SessionRequest, SETUP_OLDEST } from './index';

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

test('only a setup program that names an older release is outdated', () => {
	for (const old of ['0.1.0', '0.2.0']) expect(outdatedSetup(`oxidian-setup/${old}`)).toBe(true);
	for (const fit of [SETUP_OLDEST, `${SETUP_OLDEST}0`, '1000.0.0']) expect(outdatedSetup(`oxidian-setup/${fit}`)).toBe(false);
	for (const other of [null, '', 'oxidian-setup', 'oxidian-setup/', 'oxidian-setup/0.2', 'oxidian-setup/0.2.0-dev', 'other-setup/0.1.0', 'Mozilla/5.0 oxidian-setup/0.1.0'])
		expect(outdatedSetup(other)).toBe(false);
});

test('the setup program names itself as `outdatedSetup` reads it', async () => {
	const client = await Bun.file(new URL('../../../installer/src/http.rs', import.meta.url)).text();
	expect(client).toContain('.user_agent(concat!("oxidian-setup/", env!("CARGO_PKG_VERSION")))');
});

test("the oldest fit setup release isn't later than the next one", async () => {
	const root = `${import.meta.dir}/../../../`;
	const { version } = await Bun.file(`${root}installer/package.json`).json();
	const notes = await Array.fromAsync(new Bun.Glob('*.md').scan(`${root}.changeset`), (name) => Bun.file(`${root}.changeset/${name}`).text());
	// What the waiting change notes raise the version to.
	const raises = notes.map((note) => /^['"]@oxidian\/installer['"]: (patch|minor|major)/m.exec(note)?.[1]);
	const [major, minor, patch] = version.split('.').map(Number);
	const next = raises.includes('major') ? [major + 1, 0, 0] : raises.includes('minor') ? [major, minor + 1, 0] : raises.includes('patch') ? [major, minor, patch + 1] : [major, minor, patch];
	expect(outdatedSetup(`oxidian-setup/${next.join('.')}`)).toBe(false);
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
