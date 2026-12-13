import { expect, test } from 'bun:test'
import { personNoticeText, startedOverText } from './notice-text'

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

test('starting over says nothing was deleted, and why, in plain words', () => {
	expect(startedOverText({ reason: 'other-folder', files: 9, kept: 1 })).toBe(
		"Sync: this folder isn't the one this device last synced. Nothing was deleted; the vault's files come down to this device again."
	)
	expect(startedOverText({ reason: 'emptied', files: 9, kept: 0 })).toContain('every synced file (9) was gone from this folder')
})
