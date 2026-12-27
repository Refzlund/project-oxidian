import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * Basia writes in a note that she may only read by now, or pastes too much into it, and chooses "Don't keep on this device" before the
 * refusal is settled. The file may go only once her words are kept in `.oxidian/unsaved/`, and she is told of them once.
 */
// Well past what each takes, for a busy computer.
setDefaultTimeout(60_000);
const UNSAVED = '.oxidian/unsaved/';
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
/** Basia's requests fail; `atRefusal`: they start to as soon as one is refused. */
let down = false;
let atRefusal = false;
/** What she is told of the note. */
let told: string[];
const cutOff = (async (input: RequestInfo | URL, init?: RequestInit) => {
	if (down) throw new TypeError('Failed to fetch');
	const answer = await fetch(input, init);
	if (atRefusal && answer.status === 403) down = true;
	return answer;
}) as typeof fetch;

beforeEach(async () => {
	down = atRefusal = false;
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { fetch: cutOff });
	await online(basia);
	await until(() => [arthur, basia].every((d) => d.engine.connected));
	told = [];
	for (const type of ['unsaved', 'stays', 'conflict'] as const) basia.engine.on(type, ({ path }: { path: string }) => told.push(`${type} ${path}`));
	await rules('edit');
	arthur.fs.put('Site/n.md', 'one\n');
	arthur.fs.put('Site/other.md', 'other\n');
	await world.settle();
	expect(basia.fs.text('Site/n.md')).toBe('one\n');
});
afterEach(() => world.stop());
const rules = (level: 'edit' | 'read') => arthur.engine.api.setRules([{ id: 'basia', filter: 'file.inFolder("Site")', who: [basia.info.personId], level }]);
/** The files on her device that have a text in them. */
const where = (text: string) => [...basia.fs.files.keys()].filter((path) => basia.fs.text(path)?.includes(text));
/** She writes in the note with another program. */
function saves(text: string): void {
	basia.fs.put('Site/n.md', text);
	basia.engine.fileChanged('Site/n.md');
}
async function refused(): Promise<void> {
	await rules('read');
	atRefusal = true;
	saves('one\nbasia\n');
	await until(() => down);
	await basia.engine.idle();
}
async function isBack(): Promise<void> {
	down = atRefusal = false;
	if (!basia.online) await online(basia);
	basia.engine.nudge();
	await until(() => basia.engine.connected, 20_000);
	await world.settle(5);
}
/** Her words are kept aside, nowhere else, and she was told once. */
function wordsAreKept(): void {
	expect(where('basia')).toEqual([`${UNSAVED}Site/n.md`]);
	expect(told).toEqual(['unsaved Site/n.md']);
}
/** What she chose is done all the same: nothing of the folder is on her device any more, nor told of again. */
async function folderIsGone(): Promise<void> {
	await basia.engine.syncNow();
	await basia.engine.idle();
	expect([...basia.fs.files.keys()].filter((path) => path.startsWith('Site/'))).toEqual([]);
	expect(arthur.fs.text('Site/n.md')).toBe('one\n');
	wordsAreKept();
}

describe('refused as the line drops, then "not on this device"', () => {
	test('chosen while the line is down', async () => {
		await refused();
		await basia.engine.setDeviceMode('Site', 'skip');
		await isBack();
		wordsAreKept();
		await folderIsGone();
	});
	test('chosen while down, Obsidian restarted', async () => {
		await refused();
		await basia.engine.setDeviceMode('Site', 'skip');
		await offline(basia);
		await isBack();
		wordsAreKept();
		await folderIsGone();
	});
	test('chosen at the moment the line is back', async () => {
		await refused();
		down = atRefusal = false;
		await basia.engine.setDeviceMode('Site', 'skip');
		await isBack();
		wordsAreKept();
		await folderIsGone();
	});
});
test('saved in a note she may only read by now, and chosen at once, connected all along', async () => {
	await rules('read');
	basia.fs.put('Site/n.md', 'one\nbasia\n');
	await basia.engine.setDeviceMode('Site', 'skip');
	await isBack();
	wordsAreKept();
	await folderIsGone();
});
test('pasted too much with an editor, closed, and chosen at once', async () => {
	const note = (await basia.engine.openNote('Site/n.md'))!;
	await until(() => note.answered === true);
	down = true;
	note.text.insert(4, `basia ${'y'.repeat(LIMITS.segmentHardCap)}\n`);
	await until(() => basia.events.length > 0);
	await basia.engine.idle();
	note.release();
	await basia.engine.idle();
	down = false;
	await basia.engine.setDeviceMode('Site', 'skip');
	await isBack();
	wordsAreKept();
	await folderIsGone();
});

test('on demand, and cleared as unused at the moment the line is back', async () => {
	await basia.engine.setDeviceMode('Site', 'demand');
	await refused();
	down = atRefusal = false;
	await basia.engine.evictIdle(0);
	await isBack();
	wordsAreKept();
});
test('on demand, cleared right behind the pass that has it refused', async () => {
	await basia.engine.setDeviceMode('Site', 'demand');
	await rules('read');
	basia.fs.put('Site/n.md', 'one\nbasia\n');
	basia.engine.fileChanged('Site/n.md');
	const pass = basia.engine.syncNow();
	await basia.engine.evictIdle(0);
	await pass;
	await isBack();
	wordsAreKept();
});

for (const level of ['read', 'edit'] as const)
	test(`offline: written without a connection, chosen then, and by the time she is back she may ${level} it`, async () => {
		down = true;
		saves('one\nbasia\n');
		await Bun.sleep(500);
		await basia.engine.idle();
		await basia.engine.setDeviceMode('Site', 'skip');
		await rules(level);
		await isBack();
		if (level === 'read') return folderIsGone();
		expect(arthur.fs.text('Site/n.md')).toBe('one\nbasia\n');
		expect(told).toEqual([]);
	});
