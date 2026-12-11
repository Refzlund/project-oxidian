<!--
	@component
	One of the app's outline icons (`icons.ts`), sized by `size` and coloured by `currentColor`.
	Decorative: the button around it carries the label.
-->
<script lang="ts">
	import { ICONS, type IconName } from './icons'

	interface Props {
		name: IconName
		/** Width and height in px. */
		size?: number
		/** A solid look (used for "today" and "now" marks). */
		filled?: boolean
	}

	let { name, size = 24, filled = false }: Props = $props()
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
	<path d={ICONS[name]} />
</svg>

<style>
	svg {
		flex: none;
		display: block;
	}
</style>
