import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { online, until, World, type TestDevice } from './harness';

/**
 * What the server refuses in a note is kept aside, and the server's own copy takes its place. In a folder that is a Git repository by then,
 * the file stays as it is, as all files there do, and gets the server's copy once the folder is none any more.
 */
// Well past what it takes, for a busy computer.
setDefaultTimeout(60_000);
const COPY = '.oxidian/unsaved/Site/n.md';
let world: World;
afterEach(() => world.stop());

/** Her note `Site/n.md`, with words saved in it that were refused and dealt with just after the folder became a Git repository. */
async function refusedInRepository(): Promise<{ arthur: TestDevice; basia: TestDevice }> {
	world = new World();
	const arthur = await world.setup('Arthur');
	await online(arthur);
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => [arthur, basia].every((d) => d.engine.connected));
	arthur.fs.put('Site/n.md', 'one\n');
	await world.settle();
	await arthur.engine.api.setRules([{ id: 'basia', filter: 'file.inFolder("Site")', who: [basia.info.personId], level: 'read' }]);

	const { notes } = basia.engine as unknown as { notes: { refused(fileId: string, code: string): void } };
	const { refused } = notes;
	let isRefused = false;
	notes.refused = (fileId, code) => {
		basia.fs.put('Site/.git/HEAD', 'ref: refs/heads/main\n');
		refused(fileId, code);
		isRefused = true;
	};
	basia.fs.put('Site/n.md', 'one\nhers\n');
	basia.engine.fileChanged('Site/n.md');
	await until(() => isRefused);
	await basia.engine.idle();
	notes.refused = refused;
	return { arthur, basia };
}

test('refused as the folder has become a Git repository: her words are kept aside, and the file there stays as it is', async () => {
	const { arthur, basia } = await refusedInRepository();
	await world.settle(2);
	expect([basia.fs.text('Site/n.md'), basia.fs.text(COPY)]).toEqual(['one\nhers\n', 'one\nhers\n']);
	expect(arthur.fs.text('Site/n.md')).toBe('one\n');
});

test('and once the folder is no repository any more, the note is as everybody has it', async () => {
	const { arthur, basia } = await refusedInRepository();
	await world.settle(2);
	await basia.fs.remove('Site/.git/HEAD', false);
	await world.settle(2);
	expect([basia.fs.text('Site/n.md'), basia.fs.text(COPY)]).toEqual(['one\n', 'one\nhers\n']);
	expect(arthur.fs.text('Site/n.md')).toBe('one\n');
});
