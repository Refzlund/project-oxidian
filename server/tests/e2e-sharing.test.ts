import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { online, sentText, until, World, type TestDevice } from './harness';

/**
 * Sharing by rules, with three people. Every test ends by searching every byte the server sent to the people who
 * mustn't see something (HTTP responses and socket frames alike).
 */
let world: World;
let arthur: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
let carl: TestDevice;

beforeAll(async () => {
	world = new World(undefined, true);
	arthur = await world.setup('Arthur');
	await online(arthur);
	phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	for (const d of [phone, basia, carl]) await online(d);
	await until(() => world.devices.every((d) => d.engine.connected));
});

afterAll(() => world.stop());

const sentTo = (d: TestDevice) => sentText(world, d);
const has = (d: TestDevice, path: string) => d.fs.files.has(path);

describe('rules', () => {
	test('a note opening up reaches everyone it opens to, and a new device of the owner gets it too', async () => {
		arthur.fs.put('Plain.md', 'for everyone\n');
		await world.settle();
		expect(basia.fs.text('Plain.md')).toBe('for everyone\n');
		expect(carl.fs.text('Plain.md')).toBe('for everyone\n');
		const tablet = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's tablet");
		await online(tablet);
		await world.settle();
		expect(tablet.fs.text('Plain.md')).toBe('for everyone\n');
	});

	test('the list of changes says of a move where the file is now, and devices move it by that', async () => {
		arthur.fs.put('Trip/Packing.md', 'socks\n');
		await world.settle();
		await arthur.fs.rename('Trip/Packing.md', 'Lists/Packing.md');
		await arthur.engine.fileRenamed('Trip/Packing.md', 'Lists/Packing.md');
		await world.settle();
		expect([basia, carl].map((d) => [d.fs.text('Lists/Packing.md'), has(d, 'Trip/Packing.md')])).toEqual([['socks\n', false], ['socks\n', false]]);
		for (const d of [arthur, basia]) {
			const moves = (await d.engine.api.changes(0)).entries.filter((e) => e.action === 'rename');
			expect(moves).toMatchObject([{ file: { path: 'Lists/Packing.md' }, from: '' }]);
		}
	});

	test('a rule hides #secret notes from Carl only, at once', async () => {
		await arthur.engine.api.setRules([{ id: 'r1', filter: 'file.hasTag("secret")', who: [carl.info.personId], level: 'hidden' }]);
		arthur.fs.put('Plans.md', '#secret\nthe plan is kiwi\n');
		await world.settle();
		expect(basia.fs.text('Plans.md')).toBe('#secret\nthe plan is kiwi\n');
		expect(has(carl, 'Plans.md')).toBe(false);
		// The recording works: Basia, who may see it, was sent the text.
		expect(sentTo(basia)).toContain('kiwi');
		expect(sentTo(carl)).not.toContain('kiwi');
	});

	test('adding the tag to a shared note hides it from Carl at once, and later text never reaches him', async () => {
		arthur.fs.put('Diary.md', 'dear diary\n');
		await world.settle();
		expect(carl.fs.text('Diary.md')).toBe('dear diary\n');
		arthur.fs.put('Diary.md', 'dear diary #secret\n');
		await world.settle(2, false);
		expect(has(carl, 'Diary.md')).toBe(false);
		arthur.fs.put('Diary.md', 'dear diary #secret\nthe word is mango\n');
		await world.settle();
		expect(has(carl, 'Diary.md')).toBe(false);
		expect(basia.fs.text('Diary.md')).toContain('mango');
		expect(sentTo(carl)).not.toContain('mango');
	});

	test("Basia removing the tag from Arthur's note can't open it to Carl, even after Arthur edits it", async () => {
		basia.fs.put('Plans.md', 'the plan is kiwi\n');
		await world.settle();
		expect(arthur.fs.text('Plans.md')).toBe('the plan is kiwi\n');
		expect(has(carl, 'Plans.md')).toBe(false);
		arthur.fs.put('Plans.md', 'the plan is kiwi\nand lime\n');
		await world.settle();
		expect(has(carl, 'Plans.md')).toBe(false);
		expect(sentTo(carl)).not.toContain('kiwi');
	});

	test('the owner can share it as it is now', async () => {
		const fileId = (arthur.store.data.get('tree:Plans.md') as { fileId: string }).fileId;
		await arthur.engine.api.release(fileId);
		await world.settle();
		expect(carl.fs.text('Plans.md')).toBe('the plan is kiwi\nand lime\n');
	});

	test('a read-only rule: Carl sees the note, and his edits stay on his device', async () => {
		await arthur.engine.api.setRules([
			{ id: 'r1', filter: 'file.hasTag("secret")', who: [carl.info.personId], level: 'hidden' },
			{ id: 'r2', filter: 'file.inFolder("Family")', who: 'everyone', level: 'read' }
		]);
		arthur.fs.put('Family/Rules.md', 'be kind\n');
		await world.settle();
		expect(carl.fs.text('Family/Rules.md')).toBe('be kind\n');
		carl.fs.put('Family/Rules.md', 'be kind\ncarl was here\n');
		await world.settle();
		expect(arthur.fs.text('Family/Rules.md')).toBe('be kind\n');
		expect(carl.fs.text('Family/Rules.md')).toBe('be kind\n');
		expect(carl.fs.text('.oxidian/unsaved/Family/Rules.md')).toBe('be kind\ncarl was here\n');
		expect([...carl.fs.files.keys()].some((p) => p.includes('(conflict'))).toBe(false);
	});

	test('loosening a rule waits 30 quiet seconds', async () => {
		await arthur.engine.api.setRules([{ id: 'r2', filter: 'file.inFolder("Family")', who: 'everyone', level: 'read' }]);
		await world.settle(2, false);
		expect(has(carl, 'Diary.md')).toBe(false);
		await world.settle();
		expect(carl.fs.text('Diary.md')).toContain('mango');
	});
});

describe('attachments', () => {
	test('a picture embedded only in a private note never reaches anyone else', async () => {
		arthur.fs.put('Pics/passport.png', 'PNG passport-scan-bytes');
		arthur.fs.put('Papers.md', '---\nPrivate: true\n---\n![[passport.png]]\n');
		await world.settle();
		expect(phone.fs.text('Pics/passport.png')).toBe('PNG passport-scan-bytes');
		expect(has(basia, 'Pics/passport.png')).toBe(false);
		expect(has(carl, 'Pics/passport.png')).toBe(false);
	});

	test("Basia embedding Arthur's private picture in his shared note doesn't expose it", async () => {
		basia.fs.put('Plain.md', 'for everyone\n![[passport.png]]\n');
		await world.settle();
		await world.settle();
		expect(arthur.fs.text('Plain.md')).toContain('passport.png');
		expect(has(basia, 'Pics/passport.png')).toBe(false);
		expect(has(carl, 'Pics/passport.png')).toBe(false);
		for (const d of [basia, carl]) expect(sentTo(d)).not.toContain('passport-scan-bytes');
	});

	test('a picture the owner also puts in a shared note is shared', async () => {
		arthur.fs.put('Pics/cat.png', 'PNG cat-bytes');
		arthur.fs.put('Cats.md', '---\nPrivate: true\n---\n![[cat.png]]\n');
		await world.settle();
		expect(has(basia, 'Pics/cat.png')).toBe(false);
		arthur.fs.put('Public cats.md', '![[Pics/cat.png]]\n');
		await world.settle();
		expect(basia.fs.text('Pics/cat.png')).toBe('PNG cat-bytes');
	});
});

describe('people', () => {
	test("removing Basia keeps what her rules hid from Carl hidden; her files become Arthur's", async () => {
		await basia.engine.api.setRules([
			{ id: 'b1', filter: 'file.inFolder("BasiaPriv")', who: [carl.info.personId], level: 'hidden' },
			{ id: 'b2', filter: 'file.hasTag("draft")', who: [carl.info.personId], level: 'hidden' }
		]);
		arthur.fs.put('Work/plan.md', 'arthur plan #draft\n');
		basia.fs.put('BasiaPriv/x.md', 'basia only olive\n');
		await world.settle();
		expect(arthur.fs.text('BasiaPriv/x.md')).toBe('basia only olive\n');
		expect(has(carl, 'BasiaPriv/x.md')).toBe(false);
		await arthur.engine.api.removePerson(basia.info.personId);
		basia.online = false;
		await basia.engine.stop();
		await world.settle();
		await world.settle();
		expect(has(carl, 'BasiaPriv/x.md')).toBe(false);
		expect(arthur.fs.text('BasiaPriv/x.md')).toBe('basia only olive\n');
		expect(sentTo(carl)).not.toContain('olive');
		// Her rules only cover the files that came from her: Arthur's own sharing is unchanged.
		arthur.fs.put('Work/plan.md', 'arthur plan #draft\nedited\n');
		await world.settle();
		expect(carl.fs.text('Work/plan.md')).toBe('arthur plan #draft\nedited\n');
		expect((await arthur.engine.api.rules()).map((r) => r.id)).not.toContain('b2');
	});
});

describe('chained removal', () => {
	let chain: World;
	let zoe: TestDevice, ann: TestDevice, bo: TestDevice, cy: TestDevice;

	beforeAll(async () => {
		chain = new World(undefined, true);
		zoe = await chain.setup('Zoe');
		await online(zoe);
		ann = await chain.join(await zoe.engine.api.invite('person', true), 'Ann', "Ann's laptop", 'Ann');
		bo = await chain.join(await zoe.engine.api.invite('person'), 'Bo', "Bo's laptop", 'Bo');
		cy = await chain.join(await zoe.engine.api.invite('person'), 'Cy', "Cy's laptop", 'Cy');
		for (const d of [ann, bo, cy]) await online(d);
		await until(() => chain.devices.every((d) => d.engine.connected));
	});
	afterAll(() => chain.stop());

	test("Bo's rules, and the rules Ann added while she had his files, survive Ann being removed too", async () => {
		await bo.engine.api.setRules([{ id: 'bo', filter: 'file.inFolder("BP")', who: [cy.info.personId], level: 'hidden' }]);
		bo.fs.put('BP/x.md', 'bo hides walnut\n');
		bo.fs.put('Shared/y.md', 'bo shares this\n');
		await chain.settle();
		expect(has(cy, 'BP/x.md')).toBe(false);
		expect(has(cy, 'Shared/y.md')).toBe(true);

		await ann.engine.api.removePerson(bo.info.personId);
		bo.online = false;
		await bo.engine.stop();
		await chain.settle();
		// Ann, now owning Bo's files, hides one of them from Cy herself.
		await ann.engine.api.setRules([{ id: 'ann', filter: 'file.inFolder("Shared")', who: [cy.info.personId], level: 'hidden' }]);
		await chain.settle();
		expect(has(cy, 'BP/x.md')).toBe(false);
		expect(has(cy, 'Shared/y.md')).toBe(false);

		await zoe.engine.api.removePerson(ann.info.personId);
		ann.online = false;
		await ann.engine.stop();
		await chain.settle();
		await chain.settle();
		expect(zoe.fs.text('BP/x.md')).toBe('bo hides walnut\n');
		expect(has(cy, 'BP/x.md')).toBe(false);
		expect(has(cy, 'Shared/y.md')).toBe(false);
		expect(sentText(chain, cy)).not.toContain('walnut');
		expect(await zoe.engine.api.rules()).toEqual([]);
	});
});
