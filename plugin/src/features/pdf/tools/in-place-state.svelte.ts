/*
	──────────────────────────────
	  Apply in place, or not: live
	──────────────────────────────
	A page-tool dialog's answer to "may *Apply* rewrite this file?" (`in-place.ts`), and the owner
	password a protected file with permission limits needs to keep them. The dialog shows `notes` and
	offers *Apply* only when `canApply`.
*/

import { checkInPlace, limitsLostOpenText, limitsLostText, limitsOutcome, refusalText, type InPlaceCheck } from './in-place'
import { rememberPasswords } from './passwords'
import type { InputPdf } from './session.svelte'

export class InPlaceState {
	/** The check's answer, once the input is open. */
	check = $state<InPlaceCheck | null>(null)
	/** The owner password typed, when the file has limits. */
	owner = $state('')
	/** The owner password typed isn't the file's. */
	wrongOwner = $state(false)
	/** The person chose to rewrite it without its limits. */
	dropLimits = $state(false)

	/** Plain, not reactive: the dialog's effect must not run again because the check started. */
	#started = false

	constructor(private readonly input: InputPdf) {}

	/** Whether the check still has to run: once per dialog, so one that failed isn't retried in a loop. */
	get due(): boolean {
		return !this.#started
	}

	/** Runs the check (once the input is unlocked). */
	async load(): Promise<void> {
		this.#started = true
		this.check = await checkInPlace(this.input.bytes, this.input.password)
	}

	/** Whether the file has limits that need the owner password, and it isn't known. */
	get needsOwner(): boolean {
		return this.check?.kind === 'allowed' && this.check.limited && !this.input.passwords?.owner
	}

	/** Whether *Apply* may run now: allowed, and its limits kept or knowingly dropped. */
	get canApply(): boolean {
		return this.check?.kind === 'allowed' && (!this.needsOwner || this.dropLimits)
	}

	/** What the dialog says about rewriting in place. */
	get notes(): string[] {
		if (!this.check) return []
		if (this.check.kind === 'refused') return [refusalText[this.check.refusal]]
		if (this.check.kind !== 'allowed') return []
		const out = ['Apply rewrites this PDF; its old version goes to the trash, and links to its pages follow them.']
		const open = !!this.input.passwords?.user
		if (this.check.encryption.encrypted && open) out.push('It stays protected by its password.')
		if (this.needsOwner) out.push(open ? limitsLostText : limitsLostOpenText)
		return out
	}

	/**
	 * Checks the typed owner password and, when it is the file's, keeps it so *Apply* keeps the limits.
	 *
	 * @returns whether it was the owner password
	 */
	async confirmOwner(): Promise<boolean> {
		const passwords = this.input.passwords
		if (!passwords || !this.owner) return false
		const outcome = await limitsOutcome(this.input.bytes, { user: passwords.user, owner: this.owner })
		this.wrongOwner = outcome !== 'kept'
		if (outcome !== 'kept') return false
		this.input.passwords = { ...passwords, owner: this.owner }
		rememberPasswords(this.input.file.path, this.input.passwords)
		return true
	}
}
