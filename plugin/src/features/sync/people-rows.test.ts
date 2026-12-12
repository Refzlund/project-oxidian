import { expect, test } from 'bun:test'
import type { Device, OpenInvite, Person } from '@oxidian/protocol'
import { peopleList } from './people-rows'

const now = 1_800_000_000_000
const person = (personId: string, name: string, admin = false, removed = false): Person => ({ personId, name, admin, removed })
const device = (deviceId: string, personId: string, extra: Partial<Device> = {}): Device => ({ deviceId, personId, name: deviceId, revoked: false, kind: 'full', ...extra })
// The server gives the code only to whoever made the link; `id` alone names it for Cancel.
const invite = (code: string, kind: OpenInvite['kind'], personId: string | null, mine = true): OpenInvite => ({
	id: `id-${code}`,
	...(mine ? { code } : {}),
	kind,
	personId,
	expires: now + 3 * 3600_000,
	created: now
})

const people = [person('dana', 'Dana'), person('arthur', 'Arthur', true), person('basia', 'Basia'), person('gone', 'Gone', false, true)]
const devices = [
	device('dana-laptop', 'dana', { lastSeen: now - 5 * 60_000 }),
	device('arthur-pc', 'arthur', { lastSeen: now }),
	device('arthur-phone', 'arthur', { kind: 'widget', folders: ['Calendar'] }),
	device('arthur-old', 'arthur', { revoked: true }),
	device('basia-laptop', 'basia'),
	device('gone-laptop', 'gone')
]
const invites = [
	invite('newperson1', 'person', null),
	invite('forbasia01', 'device', 'basia'),
	invite('widgetcode', 'widget', 'arthur'),
	// Basia's own link for her own device: the admin sees it, can cancel it, but gets no code.
	invite('basiaown01', 'device', 'basia', false)
]

test("an admin sees everyone's devices and links, their own row first, and may link, revoke and remove", () => {
	const list = peopleList({ people, devices, invites }, { personId: 'arthur', deviceId: 'arthur-pc' }, now)
	expect(list.admin).toBe(true)
	expect(list.rows.map((r) => r.name)).toEqual(['Arthur', 'Dana', 'Basia'])

	const [me, dana, basia] = list.rows
	expect(me).toMatchObject({ me: true, admin: true, detailed: true, canLink: true, canRemove: false })
	expect(me.devices).toEqual([
		{ deviceId: 'arthur-pc', name: 'arthur-pc', kind: 'this device', lastSeen: 'just now', canRevoke: false },
		{ deviceId: 'arthur-phone', name: 'arthur-phone', kind: 'phone app', lastSeen: null, canRevoke: true }
	])
	expect(dana).toMatchObject({ detailed: true, canLink: true, canRemove: true })
	expect(dana.devices).toEqual([{ deviceId: 'dana-laptop', name: 'dana-laptop', kind: 'device', lastSeen: '5 minutes ago', canRevoke: true }])
	// Each open link sits on its person's row; a new person's link under Invite a person.
	expect(basia.links).toEqual([
		{ id: 'id-forbasia01', code: 'forbasia01', kind: 'device', expires: 'expires in 3 hours' },
		{ id: 'id-basiaown01', kind: 'device', expires: 'expires in 3 hours' }
	])
	expect(me.links.map((l) => l.kind)).toEqual(['widget'])
	expect(list.newPersonLinks.map((l) => l.code)).toEqual(['newperson1'])
})

test('anyone else sees their own row in full and only the names of the others', () => {
	// What the server sends a non-admin: their own devices and links only.
	const own = devices.filter((d) => d.personId === 'basia')
	const list = peopleList({ people, devices: own, invites: [invite('mine000001', 'device', 'basia')] }, { personId: 'basia', deviceId: 'basia-laptop' }, now)
	expect(list.admin).toBe(false)
	expect(list.rows.map((r) => [r.name, r.detailed, r.canLink, r.canRemove])).toEqual([
		['Basia', true, true, false],
		['Dana', false, false, false],
		['Arthur', false, false, false]
	])
	expect(list.rows[0].devices.map((d) => d.kind)).toEqual(['this device'])
	expect(list.rows[0].links.map((l) => l.code)).toEqual(['mine000001'])
	expect(list.rows[1].devices).toEqual([])
	expect(list.rows[2].links).toEqual([])
})

test('a caller the list does not know is offered nothing beyond their own row', () => {
	const list = peopleList({ people, devices, invites }, { personId: 'stranger', deviceId: 'x' }, now)
	expect(list.admin).toBe(false)
	expect(list.rows.every((r) => !r.detailed && !r.canLink && !r.canRemove)).toBe(true)
})
