/*
	──────────────────────────────
	   Links: the words
	──────────────────────────────
	The three actions on Settings → Vault and sync → Links, worded as the plugin's People.svelte and PairPhone.svelte
	word them, and how long each kind of link works (protocol LIMITS: a person's link 7 days, the others a day).
	Pure, so `links-text.test.ts` checks them.
*/

import type { MadeLink } from '../native/contract'

/** One action: its title, the line under it, and what the identity check says it is for. */
export interface LinkAction {
	kind: MadeLink['kind']
	title: string
	detail: string
	/** The line shown with the link once it is made. */
	explain: string
}

/** How long a link of each kind works (protocol `LIMITS.inviteMs`, `LIMITS.personInviteMs`), in days. */
const LIFETIME_DAYS: Record<MadeLink['kind'], number> = { device: 1, person: 7, widget: 1 }

/** @description How long a link works, in words: "a day", "7 days". */
export function linkLifetime(kind: MadeLink['kind']): string {
	const days = LIFETIME_DAYS[kind]
	return days === 1 ? 'a day' : `${days} days`
}

/** The three actions, in the order the page shows them. */
export const LINK_ACTIONS: readonly LinkAction[] = [
	{
		kind: 'device',
		title: 'Set up a computer',
		detail: `A join link for a computer of yours. It joins as you, with everything you can see and do. It works once, for ${linkLifetime('device')}.`,
		explain: 'Open this on your computer to get the Oxidian installer.'
	},
	{
		kind: 'person',
		title: 'Invite someone',
		detail: `A join link for someone new (admins only). It works once, for ${linkLifetime('person')}.`,
		explain: 'Send it to them: opening it on their computer or phone gets them Oxidian and your vault.'
	},
	{
		kind: 'widget',
		title: 'Pair another phone',
		detail: `A QR code to scan in the app on the other phone. It works once, within ${linkLifetime('widget')}. That phone may see what you may.`,
		explain: 'On the other phone, open the app’s Pair screen and scan this code. Or share the link to open it there.'
	}
]

/** @description The notice after copying a link. */
export function copiedText(kind: MadeLink['kind']): string {
	return `Link copied. It works once, for ${linkLifetime(kind)}.`
}
