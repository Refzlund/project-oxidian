import { expect, test } from 'bun:test'
import { missingText, personNoticeText, startedOverText, waitsText } from './notice-text'

const when = () => 'yesterday'

test('a device that joined with a link someone else made names the device and who made the link', () => {
	const text = personNoticeText({ id: 2, kind: 'device-joined', deviceId: 'd', deviceName: "Basia's phone", at: 0, by: 'Arthur' }, when)
	expect(text).toBe(
		`Sync: a new device, "Basia's phone", joined as you with a link made by Arthur (yesterday). If you didn't expect it, shut it out in Settings → Oxidian → Sync → People.`
	)
	expect(personNoticeText({ id: 3, kind: 'device-joined', deviceId: 'd', deviceName: 'Tablet', at: 0 }, when)).toContain('made by an admin (')
	// A maker who no longer exists comes as an empty name.
	expect(personNoticeText({ id: 4, kind: 'device-joined', deviceId: 'd', deviceName: 'Tablet', at: 0, by: '' }, when)).toContain('made by an admin (')
})

test("a recovery link's notice points at the People list to shut the device out", () => {
	expect(personNoticeText({ id: 1, kind: 'recovery-used', deviceName: 'New laptop', deviceId: 'd', at: 0 }, when)).toBe(
		`Sync: "New laptop" joined as you with your recovery link (yesterday). That link no longer works; make a new one in Settings → Oxidian → Sync → Recovery link. If this wasn't you, shut that device out under Settings → Oxidian → Sync → People at once.`
	)
})

test("a phone's join link names the phone and what the link adds, and how to unpair it", () => {
	expect(personNoticeText({ id: 5, kind: 'phone-link', deviceId: 'd', deviceName: 'Pixel', at: 0, link: 'device' }, when)).toBe(
		`Sync: your phone "Pixel" made a join link for setting up another device (yesterday). If this wasn't you, unpair that phone in Settings → Oxidian → Sync → People.`
	)
	expect(personNoticeText({ id: 6, kind: 'phone-link', deviceId: 'd', deviceName: 'Pixel', at: 0, link: 'person' }, when)).toBe(
		`Sync: your phone "Pixel" made an invite link for a new person (yesterday). If this wasn't you, unpair that phone in Settings → Oxidian → Sync → People.`
	)
	expect(personNoticeText({ id: 7, kind: 'phone-link', deviceId: 'd', deviceName: 'Pixel', at: 0 }, when)).toContain('"Pixel" made a join link (yesterday)')
})

test('a phone that set up link confirmation late is named, with how to unpair it', () => {
	expect(personNoticeText({ id: 10, kind: 'step-up-key', deviceId: 'd', deviceName: 'Pixel', at: 0 }, when)).toBe(
		`Sync: your phone "Pixel" set up link confirmation (yesterday). If this wasn't you, unpair that phone in Settings → Oxidian → Sync → People.`
	)
})

test('AI access given on another device: its name, the device, and where to end it and shut the device out', () => {
		expect(personNoticeText({ id: 11, kind: 'agent-made', deviceId: 'd', deviceName: 'Laptop', at: 0, agent: 'Claude' }, when)).toBe(
			`Sync: AI access, "Claude", was given on "Laptop" (yesterday). If this wasn't you, end it in Settings → Oxidian → Sync → AI access, and shut that device out under People there.`
		)
		expect(personNoticeText({ id: 12, kind: 'agent-made', deviceId: 'd', deviceName: 'Laptop', at: 0 }, when)).toContain('AI access was given on')
})

test("a kind this release doesn't know reads neutrally, never as another kind's (a recovery link's, say)", () => {
	const text = personNoticeText({ id: 8, kind: 'something-new' as never, deviceId: 'd', deviceName: 'Pixel', at: 0 }, when)
	expect(text).toBe('Sync: there is news about your device "Pixel" (yesterday). See Settings → Oxidian → Sync → People.')
	for (const kind of ['recovery-used', 'device-joined', 'phone-link', 'step-up-key', 'agent-made'] as const) expect(personNoticeText({ id: 9, kind, deviceId: 'd', deviceName: 'Pixel', at: 0 }, when)).not.toBe(text)
})

test('files gone from this device: how many, and from which folder when they have one', () => {
	expect(missingText({ files: 60, folder: null })).toBe('60 files are gone from this device.')
	expect(missingText({ files: 1, folder: 'Work' })).toBe('1 file from the folder "Work" is gone from this device.')
})

test('files that wait to be shared: why, and where', () => {
	const said = (more: Partial<Parameters<typeof waitsText>[0]>) => waitsText({ files: [], like: [], folders: [], replaced: [], ...more })
	const where = ' See Settings → Oxidian → Sync → Held back from others.'
	const [journal, trip] = [{ folder: 'Journal', was: 'Diary' }, { folder: 'Trip', was: 'Travel' }]
	expect(said({})).toBeNull()
	expect(said({ files: ['Open/a.md'] })).toBe(`Sync: others don’t see Open/a.md until you share it.${where}`)
	expect(said({ files: Array.from({ length: 1200 }, (_, i) => `${i}.md`) })).toBe(`Sync: others don’t see 1,200 files until you share them.${where}`)
	expect(said({ folders: [journal], files: ['a.md', 'b.md'] })).toBe(`Sync: “Journal” is Private, as “Diary” was before. Others don’t see a.md, b.md until you share them.${where}`)
	expect(said({ files: ['Mirror/a.md'], like: ['In/a.md'], replaced: ['Mirror/a.md'] })).toBe(
		`Sync: others don’t see Mirror/a.md until you share it. It looks like a copy of In/a.md. The file that was there before, Mirror/a.md, is under Recently deleted.${where}`
	)
	expect(said({ files: ['a.md', 'b.md', 'c.md'], like: ['In/a.md', 'In/b.md'] })).toBe(`Sync: others don’t see a.md, b.md, c.md until you share them. They look like copies of In/a.md, In/b.md.${where}`)
	expect(said({ folders: [journal, trip] })).toBe(`Sync: 2 folders are Private, as they were under the names they had before.${where}`)
	expect(said({ files: ['a.md'], replaced: ['a.md'] })).toBe(`Sync: others don’t see a.md until you share it. The file that was there before, a.md, is under Recently deleted.${where}`)
})

test('starting over says nothing was deleted, and why, in plain words', () => {
	expect(startedOverText({ reason: 'other-folder', files: 9, kept: 1 })).toBe(
		"Sync: this folder isn't known to be the one this device last synced. Nothing was deleted; the vault's files come down to this device again."
	)
	expect(startedOverText({ reason: 'emptied', files: 9, kept: 0 })).toContain("all of the vault's notes and files (9) were gone from this folder")
})
