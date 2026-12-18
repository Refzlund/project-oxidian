/*
	The vault on this phone, linked (Kotlin VaultLink.kt): one line for Settings → Vault and sync saying whether note
	texts are read from its folder now, and if not, why.
*/
import type { VaultLink } from '#lib/native/contract.ts'

/**
 * @description The line under the linked folder: what the app does with it now, as a warning when it can't use it.
 * @param link - `VaultSetup.link`
 */
export function vaultLinkLine(link: VaultLink): { text: string; tone: 'muted' | 'warning' } {
	switch (link.state) {
		case 'linked':
			return { text: `${link.location} · notes are read from here, not kept twice`, tone: 'muted' }
		case 'waiting':
			return { text: `${link.location} · waiting for Oxidian there to sync this vault; until then notes come from the server`, tone: 'warning' }
		case 'other':
			return { text: `${link.location} · this folder now syncs another vault (or as someone else), so notes come from the server`, tone: 'warning' }
		case 'lost':
			return { text: `${link.location} · the app can’t read this folder any more, so notes come from the server. Pick it again.`, tone: 'warning' }
	}
}
