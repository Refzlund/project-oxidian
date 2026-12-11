export interface Invite {
	server: string
	vault: string
	code: string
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

export function parseInvite(link: string): Invite | null {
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
