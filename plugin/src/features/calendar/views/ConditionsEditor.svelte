<!--
	A rule's conditions, built like a Bases filter: property, comparison, value; all or any of them, or none
	for every entry. Shared by the Style panel and the reminder rules (@oxidian/calendar views/style-rules.ts `Matching`). The
	rule is edited in place; `onchange` saves it.
-->
<script lang="ts">
	import { icon } from './icon'
	import { newCondition, OPERATORS, type Condition, type Matching } from '@oxidian/calendar'

	interface Props {
		rule: Matching
		/** The properties a condition can compare: Bases ids with their names as Bases shows them. */
		properties: { id: string; name: string }[]
		onchange: () => void
	}

	let { rule, properties, onchange }: Props = $props()

	/** Whether an operator compares with a value ("is empty" doesn't). */
	const needsValue = (c: Condition) => c.operator !== 'is empty' && c.operator !== 'is not empty'
</script>

{#if rule.conditions.length > 1}
	<select class="dropdown oxc-cond-match" bind:value={rule.match} {onchange} aria-label="How the conditions combine">
		<option value="all">All of these are true</option>
		<option value="any">Any of these is true</option>
	</select>
{:else}
	<span class="oxc-cond-when">{rule.conditions.length ? 'Where' : 'Every entry'}</span>
{/if}

{#each rule.conditions as condition, c (c)}
	<div class="oxc-cond">
		<select class="dropdown" bind:value={condition.property} {onchange} aria-label="Property">
			<option value="" disabled>Property…</option>
			{#each properties as property (property.id)}<option value={property.id}>{property.name}</option>{/each}
			{#if condition.property && !properties.some((p) => p.id === condition.property)}<option value={condition.property}>{condition.property}</option>{/if}
		</select>
		<select class="dropdown" bind:value={condition.operator} {onchange} aria-label="Comparison">
			{#each OPERATORS as operator (operator)}<option value={operator}>{operator}</option>{/each}
		</select>
		{#if needsValue(condition)}
			<input type="text" placeholder="Value" bind:value={condition.value} oninput={onchange} aria-label="Value" />
		{/if}
		<button
			class="clickable-icon"
			aria-label="Remove condition"
			onclick={() => {
				rule.conditions.splice(c, 1)
				onchange()
			}}
			{@attach icon('lucide-x')}
		></button>
	</div>
{/each}
<button
	class="oxc-cond-add"
	onclick={() => {
		rule.conditions.push(newCondition())
		onchange()
	}}><span {@attach icon('lucide-plus')}></span>Add condition</button
>

<style>
	.oxc-cond-when {
		color: var(--text-muted);
	}
	.oxc-cond-match {
		align-self: flex-start;
	}
	.oxc-cond {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxc-cond select,
	.oxc-cond input {
		min-width: 0;
		flex: 1;
	}
	.oxc-cond-add {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
		background: none;
		box-shadow: none;
		color: var(--text-muted);
		--icon-size: var(--icon-xs);
	}
	.oxc-cond-add:hover {
		color: var(--text-normal);
	}
</style>
