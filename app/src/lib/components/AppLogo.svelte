<!--
	@component
	The app's logo, the Project Oxidian bull on its dark tile, as the start of a screen shows it (pairing,
	joining a vault). Decorative: the screen's heading names what it's for.

	→ NOTE: the picture is a copy of logo/png/app-icon-rounded/oxidian-app-icon-rounded-256.png (logo/ at the
	  repository's root), so the app builds without that folder. Copy it again when the logo changes, as
	  `bun run icons` regenerates the launcher icons from logo/svg.
-->
<script lang="ts">
	import picture from '#lib/assets/oxidian-app-icon.png'

	interface Props {
		/** Its width and height, px. */
		size?: number
	}

	let { size = 56 }: Props = $props()
</script>

<img class="logo" src={picture} alt="" width={size} height={size} />

<style>
	.logo {
		display: block;
	}
</style>
