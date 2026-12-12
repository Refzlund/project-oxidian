import type { Device, OpenInvite, Person } from '@oxidian/protocol'
import { formatAgo } from './status-text'
import { expiresIn } from './invite'

/** One device on a person's row in settings. */
export interface DeviceRow {
	deviceId: string
	name: string
	/**
	 * What it is, as far as this device can tell: the phone app's limited key, the device showing the list, or
	 * any other full device (a computer, or Obsidian on a phone; the server doesn't say which).
	 */
	kind: 'this device' | 'phone app' | 'device'
	/** When it last signed in, in words; null when the server hasn't recorded it. */
	lastSeen: string | null
	/** Its person or an admin may shut it out; never the device showing the list (that's Unpair). */
	canRevoke: boolean
}

/** An unused link on a person's row (or under Invite a person), with when it stops working. */
export interface LinkRow {
	code: string
	kind: OpenInvite['kind']
	/** In words, such as 'expires in 6 days'. */
	expires: string
}

/** One person in settings' People list. */
export interface PersonRow {
	personId: string
	name: string
	admin: boolean
	/** The person signed in on this device: always the first row. */
	me: boolean
	/**
	 * The row shows their devices and links. An admin sees everyone's; anyone else only their own (and the others'
	 * names, so they still see who shares the vault).
	 */
	detailed: boolean
	/** Their devices still signed in, oldest first; empty when not `detailed`. */
	devices: DeviceRow[]
	/** Their unused device and phone-app links; empty when not `detailed`. */
	links: LinkRow[]
	/** A join link for a new device of theirs may be made here (an admin for anyone; anyone for themselves). */
	canLink: boolean
	/** An admin may remove anyone else. */
	canRemove: boolean
}

/** The whole People section: the rows, and the links for new people that belong to nobody yet. */
export interface PeopleList {
	/** The caller's own row first, then everyone else in the order they joined. */
	rows: PersonRow[]
	/** Unused 'person' links (no person yet), shown under Invite a person. */
	newPersonLinks: LinkRow[]
	/** The caller is an admin. */
	admin: boolean
}

/**
 * @description Builds settings' People list from what the server sent. Removed people and revoked devices are left
 *   out. An unknown caller (not among `people`) is treated as no admin, so nothing is offered they can't do.
 * @param me - the person and device signed in here
 * @param now - the time to measure "last seen" and "expires in" from (ms)
 */
export function peopleList(
	input: { people: Person[]; devices: Device[]; invites: OpenInvite[] },
	me: { personId: string; deviceId: string },
	now: number
): PeopleList {
	const admin = input.people.some((p) => p.personId === me.personId && p.admin && !p.removed)
	const linkRow = (i: OpenInvite): LinkRow => ({ code: i.code, kind: i.kind, expires: expiresIn(i.expires, now) })

	const rows = input.people
		.filter((p) => !p.removed)
		.map((p): PersonRow => {
			const mine = p.personId === me.personId
			const detailed = admin || mine
			const devices = detailed
				? input.devices
						.filter((d) => d.personId === p.personId && !d.revoked)
						.map((d): DeviceRow => {
							const here = d.deviceId === me.deviceId
							return {
								deviceId: d.deviceId,
								name: d.name,
								kind: here ? 'this device' : d.kind === 'widget' ? 'phone app' : 'device',
								lastSeen: d.lastSeen ? formatAgo(d.lastSeen, now) : null,
								canRevoke: !here
							}
						})
				: []
			const links = detailed ? input.invites.filter((i) => i.personId === p.personId).map(linkRow) : []
			return { personId: p.personId, name: p.name, admin: p.admin, me: mine, detailed, devices, links, canLink: detailed, canRemove: admin && !mine }
		})
		// A stable sort: the caller first, everyone else as the server listed them (the order they joined).
		.sort((a, b) => Number(b.me) - Number(a.me))

	return { rows, newPersonLinks: input.invites.filter((i) => i.kind === 'person').map(linkRow), admin }
}
