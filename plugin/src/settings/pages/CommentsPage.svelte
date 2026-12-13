<script lang="ts">
	import Dropdown from '../../ui/Dropdown.svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import type { CommentSide, CommentsSettings } from '../settings'
	import type { SettingsStore } from '../settings-store.svelte'

	/** The Comments page. */
	interface Props {
		settings: SettingsStore
	}

	let { settings }: Props = $props()

	const comments = $derived(settings.data.comments)
	const sides: { value: CommentSide; label: string }[] = [
		{ value: 'right', label: 'Right' },
		{ value: 'left', label: 'Left' }
	]

	function setComments<K extends keyof CommentsSettings>(key: K, value: CommentsSettings[K]) {
		settings.data.comments[key] = value
		settings.changed()
	}
</script>

<SettingItem name="Comments" heading>
	<Toggle label="Enable comments" checked={comments.enabled} onchange={(v) => setComments('enabled', v)} />
</SettingItem>

<SettingItem
	name="How it works"
	description="Comment threads on text in notes, on spots in drawings, and on cells in spreadsheets; PDFs get them when Oxidian's PDF view ships. Conversations are kept inside the file they're about, so they sync with it. Turned off, Oxidian shows no comments anywhere and leaves the comments in files untouched. Toggle comments (command palette, or Shift+C in drawings) hides them in one pane."
/>

{#if comments.enabled}
	<SettingItem name="Gutter side" description="Which side of a note's text the comment cards sit on.">
		<Dropdown label="Gutter side" value={comments.side} options={sides} onchange={(v) => setComments('side', v)} />
	</SettingItem>

	<SettingItem name="Highlight commented text" description="Text with a comment on it is tinted in notes.">
		<Toggle label="Highlight commented text" checked={comments.highlight} onchange={(v) => setComments('highlight', v)} />
	</SettingItem>

	<SettingItem name="Show resolved comments" description="Resolved threads show as faded pins and cards. They are always listed in the comments panel.">
		<Toggle label="Show resolved comments" checked={comments.showResolved} onchange={(v) => setComments('showResolved', v)} />
	</SettingItem>
{/if}
