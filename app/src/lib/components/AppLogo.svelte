<!--
	@component
	The app's logo, the Project Oxidian bull: on its dark tile (as the start of a screen shows it: pairing,
	joining a vault), or alone (Settings' header). With the supporter look on (`app.supporter`) its horns are
	gold, and a light band sweeps up them every few seconds. Decorative: the screen's heading names what it's for.

	→ NOTE: the pictures are copies of the masters in logo/svg (logo/ at the repository's root), so the app
	  builds without that folder; scripts/gold-logo.ts copies them and makes the gold ones and the horns' mask.
	  Run it again when the logo changes, as `bun run icons` redraws the launcher icon.
	→ KEY: the bull sits where the app icon puts it (BULL_IN_LOGO, logo-geometry.ts), alone or on the tile, so
	  the two looks line up and the shine's mask fits both.
-->
<script lang="ts">
	import bull from '#lib/assets/oxidian-bull.svg'
	import bullGold from '#lib/assets/oxidian-bull-gold.svg'
	import horns from '#lib/assets/oxidian-bull-horns.svg'
	import tile from '#lib/assets/oxidian-app-icon-rounded.svg'
	import tileGold from '#lib/assets/oxidian-app-icon-rounded-gold.svg'
	import { app } from '#lib/state.svelte.ts'
	import { BULL_IN_LOGO, BULL_UNITS } from './logo-geometry.ts'

	interface Props {
		/** Its width and height, px. */
		size?: number
		/** On the dark tile (the app icon); without it the bull stands alone. */
		tiled?: boolean
	}

	let { size = 56, tiled = true }: Props = $props()

	const gold = $derived(app.supporter)
</script>

<span
	class="logo"
	style:width="{size}px"
	style:height="{size}px"
	style:--bull-left="{BULL_IN_LOGO.left * 100}%"
	style:--bull-top="{BULL_IN_LOGO.top * 100}%"
	style:--bull-width="{BULL_IN_LOGO.width * 100}%"
	style:--bull-height="{BULL_IN_LOGO.height * 100}%"
>
	{#if tiled}
		<img class="tile" src={gold ? tileGold : tile} alt="" />
	{:else}
		<img class="bull" src={gold ? bullGold : bull} alt="" />
	{/if}
	{#if gold}
		<!--
			The shine, in the bull's own units (its viewBox), cut to the horns by the mask: three nested strips, a
			wide faint glow, a middle and a bright core (32, 17.6 and 7 units wide), as the approved design draws it.
		-->
		<svg class="bull shine" viewBox="0 0 {BULL_UNITS.width} {BULL_UNITS.height}" preserveAspectRatio="none" aria-hidden="true" style:--horns="url({horns})">
			<g class="band">
				<rect x="-300" y="-16" width="600" height="32" fill="#fffae1" fill-opacity="0.3" />
				<rect x="-300" y="-8.8" width="600" height="17.6" fill="#fffceb" fill-opacity="0.4" />
				<rect x="-300" y="-3.52" width="600" height="7.04" fill="#fffff5" fill-opacity="0.6" />
			</g>
		</svg>
	{/if}
</span>

<style>
	.logo {
		position: relative;
		display: block;
		flex: none;
	}
	.tile {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	.bull {
		position: absolute;
		left: var(--bull-left);
		top: var(--bull-top);
		width: var(--bull-width);
		height: var(--bull-height);
	}
	.shine {
		overflow: visible;
		-webkit-mask: var(--horns) 0 0 / 100% 100% no-repeat;
		mask: var(--horns) 0 0 / 100% 100% no-repeat;
	}
	/*
		The band lies across the horns at 35° and sweeps from their bases to their tips (along −55°) in 0.9 s,
		then rests off the horns until the next one, 3.5 s after the last began. The ends are just past the
		horns' extent along the sweep (scripts' horn outlines: −74 to 34 bull units, plus 30 either side).
	*/
	.band {
		transform-box: view-box;
		transform-origin: 0 0;
		animation: sweep 3.5s infinite;
	}
	@keyframes sweep {
		0% {
			transform: translate(-59.8px, 85.4px) rotate(35deg);
			animation-timing-function: cubic-bezier(0.45, 0, 0.55, 1);
		}
		25.714%,
		100% {
			transform: translate(36.6px, -52.3px) rotate(35deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.shine {
			display: none;
		}
	}
</style>
