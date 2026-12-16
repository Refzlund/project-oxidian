/*
	──────────────────────────────
	  The shared pairing fixture
	──────────────────────────────
	Writes installer/tests/fixtures/pairing.json: the pairing the plugin itself would store for two joins (one with
	join choices and a device name Blink keeps as UTF-16, one with neither), as `JSON.stringify(newPairing(state))`
	(plugin/src/features/sync/device-store.ts), and the bytes Chromium stores for it (Blink's format byte, then
	Latin-1 or UTF-16LE). Setup's src/pairing.rs must produce both byte for byte.

	Run from the repository root, after `bun install`: `bun installer/scripts/pairing-fixture.ts`. The keys are
	tests/fixtures/device-keys.json's. It checks `loadDevice` reads each pairing back and `storeOf` names its store.

	→ NOTE for the plugin's tests: this file is also the golden a TS test can hand to `loadDevice`, `storeOf` and
	  `engineOptions` (design setup-sync.md §11).
*/
import { loadDevice, newPairing, storeOf, type DeviceState } from '../../plugin/src/features/sync/device-store';
import keys from '../tests/fixtures/device-keys.json';

/** Blink's bytes for a localStorage value (cached_storage_area.cc `StorageFormat`). */
function blinkValue(text: string): Uint8Array {
	const units = Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
	if (units.every((u) => u <= 0xff)) return Uint8Array.from([1, ...units]);
	return Uint8Array.from([0, ...units.flatMap((u) => [u & 0xff, u >> 8])]);
}

const stored = { publicKey: keys.publicKey, privateKey: keys.privateKey };
const joins: { name: string; appId: string; state: DeviceState }[] = [
	{
		name: 'choices and a UTF-16 name',
		appId: '0123456789abcdef',
		state: {
			device: { server: 'https://sync.example.com', vault: 'family', personId: 'p_Ann-1', deviceId: 'd_9x' },
			keys: stored,
			deviceName: 'Łukasz-PC 💻 "home"',
			joined: true,
			joinChoices: { folders: [{ path: 'Archive', mode: 'skip' }, { path: 'Archive/Keep me', mode: 'keep' }, { path: 'Videos', mode: 'demand' }], quietDays: 14 }
		}
	},
	{
		name: 'no choices, Latin-1',
		appId: 'fedcba9876543210',
		state: {
			device: { server: 'http://127.0.0.1:8787', vault: 'v2', personId: 'p2', deviceId: 'd2' },
			keys: stored,
			deviceName: 'Café-PC',
			joined: true
		}
	}
];

const cases = joins.map(({ name, appId, state }) => {
	const pairing = newPairing(state);
	const json = JSON.stringify(pairing);
	const back = loadDevice({ loadLocalStorage: () => JSON.parse(json) } as never);
	if (!back || storeOf(back) !== `oxidian-sync/${state.device.vault}/${state.device.personId}/${state.device.deviceId}`) throw new Error(`${name}: loadDevice/storeOf refuse it`);
	return {
		name,
		appId,
		item: `${appId}-oxidian-sync-device`,
		device: state.device,
		deviceName: state.deviceName,
		folders: state.joinChoices?.folders ?? [],
		...(state.joinChoices?.quietDays === undefined ? {} : { quietDays: state.joinChoices.quietDays }),
		json,
		valueHex: Buffer.from(blinkValue(json)).toString('hex')
	};
});

await Bun.write(new URL('../tests/fixtures/pairing.json', import.meta.url), JSON.stringify({ cases }, null, '\t') + '\n');
console.log('wrote installer/tests/fixtures/pairing.json');
