import { joinUrl, LIMITS, olderVersion, parseJoinUrl, SyncError } from '@oxidian/protocol'

/** Where an invite code is used: the server's address (no trailing slash), the vault's id on it, and the code. */
export interface Invite {
	server: string
	vault: string
	code: string
}

/** The first server release with the join page (`/join/<vault>/<code>`) and the list of open invites. */
export const JOIN_PAGE_SINCE = '0.1.28'

/**
 * @description Whether a server serves join pages, from the release its `/api/health` reports.
 * @param version - the server's release, or null when it couldn't be asked (then the older, always-working link is used)
 */
export const hasJoinPage = (version: string | null): boolean => version !== null && !olderVersion(version, JOIN_PAGE_SINCE)

/**
 * @description Makes the code a phone pairs with. Its key reads whatever its person may, so no folders are named. A
 *   server from before phones saw the whole vault refuses a phone without folders (`bad-request`): asked again with
 *   `Calendar`, it shows the phone that folder, as it does a phone that joined with a join link.
 * @param invite - asks the server for a 'widget' code, naming these folders or none
 * @returns the code
 * @throws whatever `invite` throws, except that one refusal (and its own, if the second ask is refused too)
 */
export async function phoneInvite(invite: (folders?: string[]) => Promise<string>): Promise<string> {
	try {
		return await invite()
	} catch (e) {
		// RECOVER: only the refusal an older server gives a phone without folders; anything else is the caller's.
		if (!(e instanceof SyncError && e.code === 'bad-request')) throw e
		return invite(['Calendar'])
	}
}

/**
 * @description The link to hand someone for an invite code: the join page on the vault's own server when the server
 *   has one (it works before Oxidian is installed, and as a QR code on a phone), otherwise the
 *   `obsidian://oxidian-invite` link, which needs Oxidian already installed on the new device.
 * @param version - the server's release, as for `hasJoinPage`
 */
export function shareLink(invite: Invite, version: string | null): string {
	return hasJoinPage(version) ? joinUrl(invite) : inviteLink(invite.server, invite.vault, invite.code)
}

/**
 * @description How long a new link of this kind works, in words, for the notice shown when it's copied.
 * @example linkLifetime('person') → '7 days'; linkLifetime('device') → 'a day'
 */
export function linkLifetime(kind: 'person' | 'device'): string {
	const days = Math.round((kind === 'person' ? LIMITS.personInviteMs : LIMITS.inviteMs) / (24 * 3600_000))
	return days === 1 ? 'a day' : `${days} days`
}

/**
 * @description When an open link stops working, relative to now, for its row in settings. Rounded down, so it
 *   never promises more time than is left.
 * @example expiresIn(now + 3 * 3600_000, now) → 'expires in 3 hours'
 */
export function expiresIn(expires: number, now: number): string {
	const minutes = Math.floor((expires - now) / 60_000)
	if (minutes < 1) return 'expires in under a minute'
	if (minutes < 60) return minutes === 1 ? 'expires in a minute' : `expires in ${minutes} minutes`
	const hours = Math.floor(minutes / 60)
	if (hours < 24) return hours === 1 ? 'expires in an hour' : `expires in ${hours} hours`
	const days = Math.floor(hours / 24)
	return days === 1 ? 'expires in a day' : `expires in ${days} days`
}

/** `obsidian://oxidian-invite?server=…&vault=…&code=…`: opens Obsidian on the invited device. */
export function inviteLink(server: string, vault: string, code: string): string {
	const params = new URLSearchParams({ server, vault, code })
	return `obsidian://oxidian-invite?${params}`
}

/** A fresh server's `obsidian://oxidian-setup?server=…&code=…` link, as Obsidian passes its parameters (or pasted). */
export function parseSetupLink(params: Record<string, string> | string): { server: string; code: string } | null {
	let p: Record<string, string> = typeof params === 'string' ? {} : params
	if (typeof params === 'string') {
		const trimmed = params.trim()
		if (!trimmed.startsWith('obsidian://oxidian-setup?')) return null
		p = Object.fromEntries(new URLSearchParams(trimmed.slice(trimmed.indexOf('?') + 1)))
	}
	const server = (p.server ?? '').replace(/\/$/, '')
	const code = p.code ?? ''
	if (!/^https?:\/\//.test(server) || !/^[A-Za-z0-9_-]{8,}$/.test(code)) return null
	return { server, code }
}

/**
 * @description Reads an invite as a person pastes or opens it: an `obsidian://oxidian-invite?…` link, or a join page
 *   address (`https://<server>/join/<vault>/<code>`), which names the same invite. Null for anything else.
 */
export function parseInvite(link: string): Invite | null {
	const page = parseJoinUrl(link)
	if (page) return page
	const trimmed = link.trim()
	const query = trimmed.startsWith('obsidian://oxidian-invite?') ? trimmed.slice(trimmed.indexOf('?') + 1) : null
	if (query === null) return null
	const params = new URLSearchParams(query)
	const server = params.get('server') ?? ''
	const vault = params.get('vault') ?? ''
	const code = params.get('code') ?? ''
	if (!/^https?:\/\//.test(server) || !/^[A-Za-z0-9_-]{1,64}$/.test(vault) || !code) return null
	return { server: server.replace(/\/$/, ''), vault, code }
}

/** What the phone app's QR code carries. */
export interface PhonePairing extends Invite {
	/** The vault's name in Obsidian, so the app can open notes with `obsidian://open?vault=…`. */
	vaultName: string
}

/**
 * `oxidian://pair?s=…&v=…&c=…&n=…`: shown as a QR code for the companion app to scan.
 * Short keys keep the QR code small enough to scan from a laptop screen.
 */
export function phonePairLink(server: string, vault: string, code: string, vaultName: string): string {
	const params = new URLSearchParams({ s: server.replace(/\/$/, ''), v: vault, c: code, n: vaultName })
	return `oxidian://pair?${params}`
}

/** Reads a phone pairing link (the app does the same in Kotlin); null when it isn't one. */
export function parsePhonePairLink(link: string): PhonePairing | null {
	const trimmed = link.trim()
	if (!trimmed.startsWith('oxidian://pair?')) return null
	const p = new URLSearchParams(trimmed.slice(trimmed.indexOf('?') + 1))
	const server = (p.get('s') ?? '').replace(/\/$/, '')
	const vault = p.get('v') ?? ''
	const code = p.get('c') ?? ''
	if (!/^https?:\/\//.test(server) || !/^[A-Za-z0-9_-]{1,64}$/.test(vault) || !code) return null
	return { server, vault, code, vaultName: p.get('n') ?? vault }
}
