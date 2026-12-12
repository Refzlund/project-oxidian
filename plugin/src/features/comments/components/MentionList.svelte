<script lang="ts">
	import type { Person } from '@oxidian/protocol'
	import type { CommentsContext } from '../context.svelte'
	import Avatar from './Avatar.svelte'

	/** The people an `@` being typed can mention, the highlighted one picked with Enter or Tab (the reply box's keys). */
	interface Props {
		ctx: CommentsContext
		people: readonly Person[]
		/** The highlighted row. */
		active: number
		onpick: (person: Person) => void
	}

	let { ctx, people, active, onpick }: Props = $props()
</script>

<div class="oxidian-comments-mentions" role="listbox" aria-label="Mention someone">
	{#each people as person, index (person.personId)}
		<button
			class={['oxidian-comments-mention-option', { 'is-active': index === active }]}
			role="option"
			aria-selected={index === active}
			onpointerdown={(event) => event.preventDefault()}
			onclick={() => onpick(person)}
		>
			<Avatar author={ctx.look(person.personId, person.name)} />
			<span>{person.name}</span>
		</button>
	{:else}
		<span class="oxidian-comments-empty">{ctx.people.length ? 'Nobody by that name' : 'Mentions need Oxidian sync'}</span>
	{/each}
</div>
