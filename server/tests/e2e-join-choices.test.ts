import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { MemoryStore } from '@oxidian/sync-client';
import { online, sentText, World, type TestDevice } from './harness';

/**
 * Onboarding in the setup program: a new person chose, before joining, what their computer keeps (a ready vault's
 * join file carries it; the plugin passes it to the engine that starts right after joining). The choices must be
 * in place before the first sync: a folder left out never comes down at all, and an "On demand" folder's files
 * arrive as placeholders, never whole.
 */
/**
 * The plugin's store is IndexedDB: writing the choices takes real time. Storing the quiet period (the first choice
 * applied) is slowed here, so a start that let its first pass run before every choice was in place would download
 * the left-out folder in the meantime.
 */
class SlowFirstStore extends MemoryStore {
	override async set(key: string, value: unknown): Promise<void> {
		if (key === 'device-demand-days') await Bun.sleep(300);
		return super.set(key, value);
	}
}

let world: World;
let laptop: TestDevice;
let basia: TestDevice;

const ARCHIVE_NOTE = 'old diary entry, never for the new computer\n';
const ARCHIVE_SCAN = 'PNG archive-scan-bytes';
const BOOK = '---\ntitle: Dune\nrating: 5\n---\nThe long review stays on the server.\n';
const BOOK_HEAD = '---\ntitle: Dune\nrating: 5\n---\n';

beforeAll(async () => {
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('Archive/2019.md', ARCHIVE_NOTE);
	laptop.fs.put('Archive/Scans/receipt.png', ARCHIVE_SCAN);
	laptop.fs.put('Library/Dune.md', BOOK);
	laptop.fs.put('Library/cover.png', 'PNG cover-bytes');
	laptop.fs.put('Notes/Welcome.md', 'welcome\n');
	await world.settle();

	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', {
		joinChoices: {
			quietDays: 3,
			folders: [
				{ path: 'Archive', mode: 'skip' },
				{ path: 'Library', mode: 'demand' },
				// A folder kept is the default: it needs no setting of its own.
				{ path: 'Notes', mode: 'keep' }
			]
		},
		store: new SlowFirstStore()
	});
	await online(basia);
	await world.settle();
});

afterAll(() => world.stop());

const paths = (d: TestDevice) => [...d.fs.files.keys()].sort();

describe("choices made before joining", () => {
	test('a folder left out is never downloaded: not on disk, and its contents never sent to the device', () => {
		expect(paths(basia).filter((p) => p.startsWith('Archive/'))).toEqual([]);
		const sent = sentText(world, basia);
		expect(sent).not.toContain(ARCHIVE_NOTE.trim());
		expect(sent).not.toContain('archive-scan-bytes');
		// The rest of the vault did come down, so the absence above is the choice, not a sync that never ran.
		expect(basia.fs.text('Notes/Welcome.md')).toBe('welcome\n');
	});

	test("an On demand folder's files arrive as placeholders, never whole", () => {
		expect(basia.engine.placeholderOf('Library/cover.png')).toEqual({ size: 15 });
		expect(basia.fs.text('Library/cover.png')).toBe('');
		expect(basia.engine.placeholderOf('Library/Dune.md')).not.toBeNull();
		expect(basia.fs.text('Library/Dune.md')).toBe(BOOK_HEAD);
		expect(sentText(world, basia)).not.toContain('The long review stays on the server.');
	});

	test('the choices are the device\'s own settings afterwards, as if chosen in Obsidian', () => {
		expect(basia.engine.deviceModes()).toEqual([
			{ path: 'Archive', mode: 'skip' },
			{ path: 'Library', mode: 'demand' }
		]);
		expect(basia.engine.demandDays()).toBe(3);
		// Nothing leaked the other way: the laptop keeps everything, and nothing was deleted.
		expect(laptop.fs.text('Archive/2019.md')).toBe(ARCHIVE_NOTE);
		expect(laptop.fs.text('Library/Dune.md')).toBe(BOOK);
		expect(basia.engine.progress.state).not.toBe('paused');
	});

	test('they apply once: a later change on the device survives a restart', async () => {
		await basia.engine.setDeviceMode('Archive', 'keep');
		await basia.engine.setDemandDays(14);
		await world.settle();
		expect(basia.fs.text('Archive/2019.md')).toBe(ARCHIVE_NOTE);

		await basia.engine.stop();
		await basia.engine.start();
		await world.settle();
		expect(basia.engine.deviceModeOf('Archive/2019.md')).toBe('keep');
		expect(basia.engine.demandDays()).toBe(14);
		expect(basia.fs.text('Archive/2019.md')).toBe(ARCHIVE_NOTE);
	});
});
