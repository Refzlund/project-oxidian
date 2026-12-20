/*
	──────────────────────────────
	   Links: the screen's state
	──────────────────────────────
	Making a link (Kotlin core/Links.kt) after "Confirm it's you" signs it, and the link shown, copied and shared.

	→ KEY: a link is a secret that works once: it lives only on this screen, in memory, and is gone when the screen is
	  left; nothing stores it.
*/

import { call, failureText } from '../native'
import type { MadeLink } from '../native/contract'
import { notices } from '../notices.svelte'
import { confirmIdentity } from '../vault/identity'
import { copiedText, LINK_ACTIONS } from './links-text'

/** The Links screen's state. */
export class LinksScreen {
	/** The link on show, or null. */
	shown = $state.raw<MadeLink | null>(null)
	/** The phone has no screen lock: links wait until it has one. */
	noLock = $state(false)
	/** The last failure, in the native side's words. */
	error = $state<string | null>(null)
	/** An action is running. */
	busy = $state(false)

	/** @description Runs one action, showing its failure on screen. */
	private async act(what: string, action: () => Promise<void>) {
		this.busy = true
		this.error = null
		try {
			await action()
		} catch (e) {
			// REPORT: said on screen in the native side's words; nothing was made.
			console.error(`[oxidian-companion] ${what} failed`, e)
			this.error = failureText(e)
		} finally {
			this.busy = false
		}
	}

	/** @description "Confirm it's you" (which signs the link), then makes it and shows it. */
	make(kind: MadeLink['kind']) {
		const title = LINK_ACTIONS.find((a) => a.kind === kind)?.title ?? 'Make a link'
		return this.act('making a link', async () => {
			this.shown = null
			this.noLock = false
			const next = await confirmIdentity(title, kind)
			if (next === 'no-lock') this.noLock = true
			if (next !== 'go') return
			this.shown = await call('makeLink', { kind })
		})
	}

	/** @description Opens Android's screen to set a screen lock. */
	setLock() {
		return this.act('opening the screen-lock settings', async () => {
			const { locked } = await call('openLockSettings', {})
			if (locked) this.noLock = false
		})
	}

	/** @description Copies the link shown. */
	copy() {
		const link = this.shown
		if (!link) return
		return this.act('copying the link', async () => {
			await call('copyText', { text: link.url })
			notices.show(copiedText(link.kind))
		})
	}

	/** @description Shares the link shown through Android's share sheet. */
	share() {
		const link = this.shown
		if (!link) return
		return this.act('sharing the link', () => call('shareText', { text: link.url, title: 'Oxidian join link' }).then(() => undefined))
	}
}
