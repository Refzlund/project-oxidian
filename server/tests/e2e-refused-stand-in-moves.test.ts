import { afterEach, beforeEach, expect, test } from 'bun:test';
import { offline, online, World, type TestDevice } from './harness';

/** A file that downloads on demand is moved by somebody who may only read it: it goes back, and what is told names the place where it is. */
let world: World;
let anna: TestDevice;
let basia: TestDevice;
let told: string[];

beforeEach(async () => {
	world = new World();
	anna = await world.setup('Anna');
	await online(anna);
	basia = await world.join(await anna.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await world.settle();
	await basia.engine.setDeviceMode('Lib', 'demand');
	anna.fs.put('Lib/Map.png', 'a map');
	await world.settle();
	await anna.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Lib")', who: 'everyone', level: 'read' }]);
	await world.settle();
	told = [];
	basia.engine.events.on('refused', ({ path, code }) => told.push(`${path} ${code}`));
});
afterEach(() => world.stop());

const files = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => path.startsWith('Lib/'));

test('in Obsidian', async () => {
	await basia.fs.rename('Lib/Map.png', 'Lib/Plan.png');
	basia.engine.fileRenamed('Lib/Map.png', 'Lib/Plan.png');
	await world.settle();
	expect(files(basia)).toEqual(['Lib/Map.png']);
	expect(told).toEqual(['Lib/Map.png forbidden']);
});

test('by a program', async () => {
	await basia.fs.rename('Lib/Map.png', 'Lib/Plan.png');
	await world.settle();
	expect(files(basia)).toEqual(['Lib/Map.png']);
	expect(told).toEqual(['Lib/Map.png forbidden']);
	expect(basia.engine.placeholderOf('Lib/Map.png')).toBeTruthy();
});

test('by a program, without a connection', async () => {
	await offline(basia);
	await basia.fs.rename('Lib/Map.png', 'Lib/Plan.png');
	await basia.engine.syncNow().catch(() => {});
	expect([files(basia), told]).toEqual([['Lib/Plan.png'], []]);
	await online(basia);
	await world.settle();
	expect(files(basia)).toEqual(['Lib/Map.png']);
	expect(told).toEqual(['Lib/Map.png forbidden']);
});
