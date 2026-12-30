<script lang="ts" module>
	/** The selection's numbers the fields show: position, size and turn. */
	export type FieldKey = 'x' | 'y' | 'w' | 'h' | 'angle'

	/** The selection's value for each field; null where the selected elements differ ("Mixed"). */
	export type FieldValues = Record<FieldKey, number | null>

	/** The fields in the order shown: what each is labelled with, and its name for a screen reader. */
	const fields: readonly { key: FieldKey; label: string; name: string }[] = [
		{ key: 'x', label: 'X', name: 'X position' },
		{ key: 'y', label: 'Y', name: 'Y position' },
		{ key: 'w', label: 'W', name: 'Width' },
		{ key: 'h', label: 'H', name: 'Height' },
		{ key: 'angle', label: '∠', name: 'Angle in degrees' }
	]

	/** @description A number to at most two decimals, as the fields show and step it. */
	export const toHundredths = (n: number) => Math.round(n * 100) / 100

	/**
	 * @description What was typed as a number: a decimal comma read as a point and a typographic minus as a
	 * minus; null for anything else (blank, a word, `Infinity`).
	 */
	export function parseField(text: string): number | null {
		const plain = text.trim().replace(',', '.').replace('−', '-')
		if (!plain) return null
		const n = Number(plain)
		return Number.isFinite(n) ? n : null
	}
</script>

<!--
	The selection's position, size and turn as five number fields (X, Y, W, H, angle in degrees). A field commits
	on Enter or as it loses the focus, only a number that differs from what it showed; Escape puts back what it
	showed (a second Escape leaves the field). The up and down arrows step by 1 (Shift: 10) and commit at once.
	It keeps its keys: the canvas would read a bare letter typed here as a tool's shortcut.
-->
<script lang="ts">
	import { holdsWork } from '../../shared/held-work'

	interface Props {
		/** The selection's values; null shows an empty field reading "Mixed". */
		values: FieldValues
		/** Sets a value on the whole selection (as typed, or stepped; the parent keeps a size from going below its minimum). */
		set(key: FieldKey, value: number): void
		/** Fields that can't be set for this selection (a line's angle, say): shown, greyed. */
		disabled?: Partial<Record<FieldKey, boolean>>
	}

	let { values, set, disabled = {} }: Props = $props()

	/** What's typed into a field and not yet committed, by field; a field without one shows its value. */
	const drafts = $state<Partial<Record<FieldKey, string>>>({})
	$effect(() => holdsWork('a size being typed', () => Object.keys(drafts).length > 0))

	/** A field's text: what's typed into it, or its value to two decimals (blank when mixed). */
	const shown = (key: FieldKey) => {
		const value = values[key]
		return drafts[key] ?? (value === null ? '' : String(toHundredths(value)))
	}

	/** Sets what's typed into a field, if it's a number and not what the field showed; either way the field then shows the value. */
	function commit(key: FieldKey) {
		const draft = drafts[key]
		delete drafts[key]
		if (draft === undefined) return
		const typed = parseField(draft)
		const was = values[key]
		if (typed === null || (was !== null && typed === toHundredths(was))) return
		set(key, typed)
	}

	/** Steps a field from what it shows (typed or not) and sets it; a mixed field has nothing to step from. */
	function stepBy(key: FieldKey, by: number) {
		const draft = drafts[key]
		const from = draft === undefined ? values[key] : (parseField(draft) ?? values[key])
		delete drafts[key]
		if (from === null) return
		set(key, toHundredths(from + by))
	}

	function onKeyDown(e: KeyboardEvent, key: FieldKey) {
		e.stopPropagation()
		if (e.isComposing) return
		const input = e.currentTarget as HTMLInputElement
		if (e.key === 'Enter') {
			e.preventDefault()
			commit(key)
			input.select()
		} else if (e.key === 'Escape') {
			e.preventDefault()
			if (drafts[key] === undefined) input.blur()
			else delete drafts[key]
		} else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
			e.preventDefault()
			stepBy(key, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1))
		}
	}
</script>

<div class="oxidian-drawing-fields" role="group" aria-label="Position and size">
	{#each fields as field (field.key)}
		<label class="oxidian-drawing-field">
			<span class="oxidian-drawing-field-label" aria-hidden="true">{field.label}</span>
			<input
				class={['oxidian-drawing-field-input', `is-${field.key}`]}
				type="text"
				inputmode="decimal"
				spellcheck="false"
				autocomplete="off"
				aria-label={field.name}
				placeholder={values[field.key] === null ? 'Mixed' : ''}
				disabled={disabled[field.key] ?? false}
				value={shown(field.key)}
				oninput={(e) => (drafts[field.key] = e.currentTarget.value)}
				onkeydown={(e) => onKeyDown(e, field.key)}
				onblur={() => commit(field.key)}
			/>
		</label>
	{/each}
</div>

<style>
	.oxidian-drawing-fields {
		display: flex;
		align-items: center;
		gap: 4px;
		font-size: var(--font-ui-small);
	}

	.oxidian-drawing-field {
		display: flex;
		align-items: center;
		gap: 3px;
	}

	.oxidian-drawing-field-label {
		color: var(--text-muted);
		min-width: 1ch;
		text-align: center;
	}

	.oxidian-drawing-field-input {
		width: 4.5em;
		height: auto;
		padding: 2px 4px;
		font-size: var(--font-ui-small);
		font-variant-numeric: tabular-nums;
	}

	.oxidian-drawing-field-input:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: -1px;
	}

	.oxidian-drawing-field-input:disabled {
		opacity: 0.5;
	}
</style>
