<script lang="ts">
	import type { Person } from '@oxidian/protocol'
	import type { CommentsContext } from '../context.svelte'
	import Avatar from './Avatar.svelte'

	/**
	 * The people an `@` being typed can mention, the highlighted one picked with Enter or Tab (the reply box's keys).
	 * In the user's own files, people the file is hidden from are greyed with "can't see this file" (they can still
	 * be picked; the mention just does nothing for them).
	 */
	interface Props {
		ctx: CommentsContext
		people: readonly Person[]
		/** The highlighted row. */
		active: number
		/** The file the message goes into, for greying people who can't see it; none greys nobody. */
		path?: string
		onpick: (person: Person) => void
	}

	let { ctx, people, active, path, onpick }: Props = $props()
</script>

<div class="oxidian-comments-mentions" role="listbox" aria-label="Mention someone">
	{#each people as person, index (person.personId)}
		{@const blind = ctx.audience.cannotSee(path, person.personId)}
		<button
			class={['oxidian-comments-mention-option', { 'is-active': index === active, 'is-blind': blind }]}
			role="option"
			aria-selected={index === active}
			onpointerdown={(event) => event.preventDefault()}
			onclick={() => onpick(person)}
		>
			<Avatar author={ctx.look(person.personId, person.name)} />
			<span>{person.name}</span>
			{#if blind}<span class="oxidian-comments-mention-blind">can't see this file</span>{/if}
		</button>
	{:else}
		<span class="oxidian-comments-empty">{ctx.people.length ? 'Nobody by that name' : 'Mentions need Oxidian sync'}</span>
	{/each}
</div>
