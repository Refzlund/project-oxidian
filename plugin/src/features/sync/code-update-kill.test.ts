import { afterAll, beforeAll, expect, test } from 'bun:test'
import { OXIDIAN_PLUGIN_ID, PROTOCOL_VERSION } from '@oxidian/protocol'
import type { MemoryFs } from '@oxidian/sync-client'
import { offline, online, World, type TestDevice } from '../../../../server/tests/harness'
import { killEverywhere, pairingOf, stateOf, type RunOptions } from '../../../../server/tests/kill-at-every-step'
import { phoneAdapter } from '../../testing/phone-adapter'
import { ObsidianVaultFs } from './vault-fs'

/*
	A whole update of Oxidian's own code on a phone, through the real sync server and the plugin's own file system over
	a phone's adapter, killed at every single step it makes on the disk: each part of a file written, each file put in
	another's place. (The server's `e2e-plugin-code-clash.test.ts` kills more kinds of update, a whole file at a time.)
	Kept in the plugin, as the server never imports it.
*/

const OWN = `.obsidian/plugins/${OXIDIAN_PLUGIN_ID}`
const CODE = ['main.js', 'manifest.json', 'styles.css'] as const
/** One build's files. The code is over a chunk long, so it comes down in pieces. */
const build = (version: string): Record<(typeof CODE)[number], string> => ({
	'main.js': `main ${version};`.repeat(20_000),
	'manifest.json': JSON.stringify({ id: OXIDIAN_PLUGIN_ID, version, oxidianProtocol: PROTOCOL_VERSION }),
	'styles.css': `.v${version}{}`
})
const install = (d: TestDevice, version: string) => {
	for (const name of CODE) d.fs.put(`${OWN}/${name}`, build(version)[name])
}
/** Which build each code file on the disk is of, whole. */
const builds = (fs: MemoryFs) => CODE.map((name) => ['A', 'B', 'C'].find((v) => fs.text(`${OWN}/${name}`) === build(v)[name]) ?? 'none')

const onPhone: Omit<RunOptions, 'kill'> = {
	vault: (disk, power) => new ObsidianVaultFs(phoneAdapter(disk.files, (what) => power.step(what)).app, false)
}

let world: World
let owner: TestDevice
beforeAll(async () => {
	world = new World()
	owner = await world.setup('Arthur')
	await online(owner)
})
afterAll(() => world.stop())

for (const [mine, says] of [
	['A', "the vault's update"],
	['B', "a clash of the phone's own update with the vault's"]
] as const) {
	test(`${says}, killed at every step: its code is never missing nor cut off, and the next start leaves the vault's`, async () => {
		install(owner, 'A')
		await owner.engine.syncNow()
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone')
		await online(phone)
		await world.settle()
		await offline(phone)
		install(phone, mine)
		install(owner, 'C')
		await owner.engine.syncNow()

		// Any whole code with any whole manifest: Obsidian loads that, whichever builds they are of.
		const loads = (fs: MemoryFs) => (builds(fs).includes('none') ? `its files are of ${builds(fs)}` : null)
		const { faults, steps } = await killEverywhere(stateOf(phone), pairingOf(phone), loads, (fs) => [
			...(builds(fs).join() === 'C,C,C' ? [] : [`its files are of ${builds(fs)}`]),
			...[...fs.files.keys()].filter((p) => /\.oxidian-(part|old)$|^\.oxidian\/staging\/|\(conflict/.test(p)).map((p) => `left ${p}`)
		], onPhone)
		expect(faults).toEqual([])
		// It was killed while the code came down in pieces, and the files in place were only ever replaced, the manifest last.
		expect(steps.some((s) => s.startsWith(`append .oxidian/staging/${OWN}/main.js`))).toBe(true)
		const inPlace = CODE.map((name) => `${OWN}/${name}`)
		const touched = steps.filter((s) => !/^(set|delete) /.test(s) && inPlace.some((path) => s.endsWith(` ${path}`)))
		expect([...touched].sort()).toEqual(inPlace.map((path) => `replace ${path}`))
		expect(touched.at(-1)).toBe(`replace ${OWN}/manifest.json`)
	}, 60_000)
}

/** A phone whose file system refuses to rename onto a file that is there, as an iPhone's may: the old one is moved aside first. */
const onRefusingPhone: Omit<RunOptions, 'kill'> = {
	vault: (disk, power) => {
		const { adapter, app } = phoneAdapter(disk.files, (what) => power.step(what))
		const { rename, exists } = adapter.fs
		adapter.fs.rename = async (from, to) => {
			if (await exists(to)) throw new Error('EEXIST: the file is there')
			return rename(from, to)
		}
		return new ObsidianVaultFs(app, false)
	}
}

test('a picture replaced where that takes two moves, killed at every step, between the two as well: nobody loses it, and it ends as the vault has it', async () => {
	const PIC = 'Pics/a.png'
	const picture = (version: string) => `picture ${version}, `.repeat(10_000)
	owner.fs.put(PIC, picture('1'))
	await owner.engine.syncNow()
	const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'iPhone')
	await online(phone)
	await world.settle()
	await offline(phone)
	owner.fs.put(PIC, picture('2'))
	await owner.engine.syncNow()

	let gaps = 0
	const { faults, steps } = await killEverywhere(stateOf(phone), pairingOf(phone), (fs) => (fs.files.has(PIC) || gaps++, null), (fs) => [
		...(fs.text(PIC) === picture('2') ? [] : [`it is ${fs.text(PIC)?.slice(0, 9)}`]),
		...[...fs.files.keys()].filter((p) => p.startsWith(`${PIC}.`)).map((p) => `left ${p}`)
	], onRefusingPhone)
	expect(faults).toEqual([])
	// One kill did fall between the two moves, with nothing in its place.
	expect(gaps).toBe(1)
	expect(steps).toEqual(expect.arrayContaining([`move ${PIC} → ${PIC}.oxidian-old`, `move ${PIC}.oxidian-part → ${PIC}`]))
	await owner.engine.syncNow()
	expect(owner.fs.text(PIC)).toBe(picture('2'))
	expect((await owner.engine.api.snapshot()).files.find((f) => f.path === PIC)?.deleted).toBeFalsy()
}, 60_000)

test("a manifest.json lost by an older Oxidian's update, its new one left beside it as a part: another plugin's comes back", async () => {
	const dir = '.obsidian/plugins/tasks'
	const files = (v: string) => ({ 'main.js': `tasks ${v}`, 'manifest.json': `{"id":"tasks","version":"${v}"}` })
	const put = (d: TestDevice, v: string) => Object.entries(files(v)).forEach(([name, text]) => d.fs.put(`${dir}/${name}`, text))
	put(owner, '1')
	await owner.engine.syncNow()
	const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Tablet')
	await online(phone)
	await world.settle()
	await offline(phone)
	const before = structuredClone(phone.store.data)
	put(owner, '2')
	await owner.engine.syncNow()
	await online(phone)
	await phone.engine.syncNow()
	await offline(phone)

	// As 0.7.0 left it when killed between removing the old manifest and renaming the new one: main.js put in place,
	// both still staged, the store naming them by path alone, and the records those of version 1.
	const { files: disk } = phone.fs
	disk.set(`.oxidian/staging/${dir}/main.js`, disk.get(`${dir}/main.js`)!)
	disk.set(`.oxidian/staging/${dir}/manifest.json`, disk.get(`${dir}/manifest.json`)!)
	disk.set(`${dir}/manifest.json.oxidian-part`, disk.get(`${dir}/manifest.json`)!)
	disk.delete(`${dir}/manifest.json`)
	for (const name of ['main.js', 'manifest.json']) phone.store.data.set(`tree:${dir}/${name}`, before.get(`tree:${dir}/${name}`))
	phone.store.data.delete('staged-plugin-files')
	phone.store.data.set('staged-plugins', [`${dir}/main.js`, `${dir}/manifest.json`])

	const { faults } = await killEverywhere(stateOf(phone), pairingOf(phone), () => null, (fs) => [
		...Object.entries(files('2')).flatMap(([name, text]) => (fs.text(`${dir}/${name}`) === text ? [] : [`${name} is ${fs.text(`${dir}/${name}`)}`])),
		...[...fs.files.keys()].filter((p) => p.startsWith(`${dir}/`) && !(p.slice(dir.length + 1) in files('2'))).map((p) => `left ${p}`)
	], onPhone)
	expect(faults).toEqual([])
}, 60_000)
