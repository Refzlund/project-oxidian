import { afterEach, expect, test } from 'bun:test';
import { heldOpen, onDemand, settle, shown, startFrom, type OnDemand } from './closed-midway';
import { randomBytes } from './harness';

/**
 * An old version of a file restored on a device where another program has the file open, on a Windows disk that removes
 * files the old way: the file is listed, and looks as it was, until that program lets go of it, passes later.
 */
let on: OnDemand;
afterEach(() => on?.world.stop());

const PIC = 'Library/plan.png';
const NEWEST = randomBytes(3000, 8);

for (const passes of [0, 1, 3])
	test(`it lets go ${passes ? `after ${passes} more pass${passes > 1 ? 'es' : ''}` : 'at once'}: the restore says it failed, and nobody loses the file`, async () => {
		on = await onDemand(undefined, true);
		on.arthur.fs.put(PIC, NEWEST);
		await on.arthur.engine.syncNow();
		const { vault, hold, letGo } = heldOpen(PIC, false);
		const device = startFrom(on.whole, on.pairing, vault);
		await device.ready;
		await settle(on, device);
		// Old enough that its time and size alone say it is unchanged.
		for (const [path, file] of device.fs.files) device.fs.files.set(path, { ...file, mtime: file.mtime - 60_000 });
		await settle(on, device);
		expect(shown(device.fs.files.get(PIC)?.bytes)).toBe(shown(NEWEST));

		const id = device.engine.fileIdOf(PIC)!;
		hold();
		const oldest = (await device.engine.api.versions(id)).versions.at(-1)!.version;
		await expect(device.engine.restoreVersion(id, oldest)).rejects.toThrow('EPERM');
		await settle(on, device, passes);
		letGo();
		await settle(on, device);
		for (const { files } of [on.arthur.fs, device.fs]) expect(shown(files.get(PIC)?.bytes)).toBe(shown(NEWEST));
		await device.engine.stop();
	});
