<script lang="ts">
	import SettingItem from '../../ui/SettingItem.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import MathsConversionsSetting from './MathsConversionsSetting.svelte'
	import Dropdown from '../../ui/Dropdown.svelte'
	import { typesetChoices } from '../../features/variables/typeset-modes'
	import type { FractionSize } from '../../features/math/notation-symbols'
	import type { HideableFormatting, MathSettings, TextStylesSettings, VariablesSettings, WysiwygSettings } from '../settings'
	import type { SettingsStore } from '../settings-store.svelte'

	/** The Writing page: rendered editing, text colour and underline, inline maths, variables and auto-scroll. */
	interface Props {
		settings: SettingsStore
	}

	let { settings }: Props = $props()

	const math = $derived(settings.data.math)

	/** How an answer's fractions may be written, as the dropdown lists them. */
	const answerFractionChoices: readonly { value: FractionSize; label: string }[] = [
		{ value: 'dfrac', label: 'Full size (\\dfrac)' },
		{ value: 'frac', label: 'Line size (\\frac)' }
	]

	function setMath<K extends keyof MathSettings>(key: K, value: MathSettings[K]) {
		settings.data.math[key] = value
		settings.changed()
	}

	const variables = $derived(settings.data.variables)

	function setVariables<K extends keyof VariablesSettings>(key: K, value: VariablesSettings[K]) {
		settings.data.variables[key] = value
		settings.changed()
	}

	const wysiwyg = $derived(settings.data.wysiwyg)

	function setWysiwyg<K extends keyof WysiwygSettings>(key: K, value: WysiwygSettings[K]) {
		settings.data.wysiwyg[key] = value
		settings.changed()
	}

	const hideOptions: { key: HideableFormatting; name: string; example: string }[] = [
		{ key: 'bold', name: 'Bold', example: '**' },
		{ key: 'italic', name: 'Italic', example: '*' },
		{ key: 'strikethrough', name: 'Strikethrough', example: '~~' },
		{ key: 'highlight', name: 'Highlight', example: '==' },
		{ key: 'textStyles', name: 'Text colour and underline', example: '~={red}' },
		{ key: 'code', name: 'Inline code', example: '`' },
		{ key: 'headings', name: 'Headings', example: '#' },
		{ key: 'quotes', name: 'Quotes', example: '>' },
		{ key: 'callouts', name: 'Callouts', example: '> [!note]' }
	]

	const textStyles = $derived(settings.data.textStyles)

	function setTextStyles<K extends keyof TextStylesSettings>(key: K, value: TextStylesSettings[K]) {
		settings.data.textStyles[key] = value
		settings.changed()
	}
</script>

<SettingItem
	name="Rendered editing"
	heading
	description="Edit notes as they look: formatting marks stay hidden while you edit, callouts stay callouts, and formatting shortcuts work like a word processor's."
>
	<Toggle label="Enable rendered editing" checked={wysiwyg.enabled} onchange={(v) => setWysiwyg('enabled', v)} />
</SettingItem>

{#if wysiwyg.enabled}
	<SettingItem
		name="Word-processor shortcuts"
		description="Bold, italic, strikethrough, highlight and code shortcuts (and the Format menu) work like a word processor. On formatted text they remove the formatting from all of it, or from just the selected part. With nothing selected, what you type next is formatted. At the end of formatted text, they stop it for what you type next."
	>
		<Toggle label="Word-processor shortcuts" checked={wysiwyg.toggles} onchange={(v) => setWysiwyg('toggles', v)} />
	</SettingItem>

	<SettingItem
		name="Formatting button"
		description="A button at the bottom right of notes in Live Preview. It opens a bar with every format; the ones on the selected text show as on. Click one to apply or remove it; right-click (or long-press) a colour, heading, list, quote or callout to remove it."
	>
		<Toggle label="Formatting button" checked={wysiwyg.formatBar} onchange={(v) => setWysiwyg('formatBar', v)} />
	</SettingItem>

	{#if wysiwyg.formatBar}
		<SettingItem
			name="Show active formatting when closed"
			description="With the bar closed, the formats on the selected text (or at the cursor) still show beside the button, ready to change or remove."
		>
			<Toggle label="Show active formatting when closed" checked={wysiwyg.formatBarActive} onchange={(v) => setWysiwyg('formatBarActive', v)} />
		</SettingItem>

		<SettingItem
			name="Open menus on hover"
			description="Hovering text colour, highlight or heading opens its choices at once, above the option, and moving away closes them. Clicking the option opens or closes them either way."
		>
			<Toggle label="Open menus on hover" checked={wysiwyg.formatBarHover} onchange={(v) => setWysiwyg('formatBarHover', v)} />
		</SettingItem>
	{/if}

	<SettingItem
		name="Keep rendered while editing"
		description="Obsidian shows formatting marks while the cursor is in the formatted text, and turns a callout into text while you edit it. What's chosen here stays rendered even then, in Live Preview."
	/>

	{#each hideOptions as option (option.key)}
		<SettingItem
			name={option.name}
			description={option.key === 'callouts' ? 'Edit callouts as callouts, with their colour, icon and title, instead of > [!note] text.' : `Hide ${option.example} while editing.`}
		>
			<Toggle
				label={`Hide ${option.name.toLowerCase()} marks`}
				checked={wysiwyg[option.key]}
				onchange={(v) => setWysiwyg(option.key, v)}
			/>
		</SettingItem>
	{/each}
{/if}

<SettingItem name="Text colour and underline" heading>
	<Toggle label="Enable text colour and underline" checked={textStyles.enabled} onchange={(v) => setTextStyles('enabled', v)} />
</SettingItem>

{#if textStyles.enabled}
	<SettingItem
		name="How it's written"
		description={"Colour or underline text from the editor's right-click menu or the command palette. It's saved as ~={red}text=~ (the same as the Fast Text Color plugin). Styles: the colours red, orange, yellow, green, cyan, blue, purple and pink, or #rrggbb, plus underline and double-underline, combined with commas: ~={red,underline}text=~."}
	/>

	<SettingItem name="Show in Live Preview">
		<Toggle label="Show in Live Preview" checked={textStyles.livePreview} onchange={(v) => setTextStyles('livePreview', v)} />
	</SettingItem>

	<SettingItem name="Show in Reading view">
		<Toggle label="Show in Reading view" checked={textStyles.readingView} onchange={(v) => setTextStyles('readingView', v)} />
	</SettingItem>
{/if}

<SettingItem name="Inline maths" heading>
	<Toggle label="Enable inline maths" checked={math.enabled} onchange={(v) => setMath('enabled', v)} />
</SettingItem>

{#if math.enabled}
	<SettingItem
		name="Show answers in Live Preview"
		description="After a calculation ending in =, the answer shows in orange. Press Tab or click it to insert it."
	>
		<Toggle label="Show answers in Live Preview" checked={math.livePreview} onchange={(v) => setMath('livePreview', v)} />
	</SettingItem>

	<SettingItem name="Show answers in Reading view">
		<Toggle label="Show answers in Reading view" checked={math.readingView} onchange={(v) => setMath('readingView', v)} />
	</SettingItem>

	<SettingItem
		name="Typeset answers"
		description="Draw answers as maths, so fractions stack, powers rise and matrices show as grids. When it reads better: only answers like those. Tab or a click still writes the answer as text; Alt-click writes it as maths."
	>
		<Dropdown label="Typeset answers" options={typesetChoices} value={math.typesetAnswers} onchange={(v) => setMath('typesetAnswers', v)} />
	</SettingItem>

	<SettingItem
		name="Answers as fractions"
		description="How a fraction in an answer is written when it is inserted as LaTeX (Alt-click, or the answer menu), and drawn when it is typeset. Full size, \dfrac, is as big in a line of text as in a maths block; line size, \frac, is drawn smaller in a line. In a power a fraction is line size either way."
	>
		<Dropdown label="Answers as fractions" options={answerFractionChoices} value={math.answerFractions} onchange={(v) => setMath('answerFractions', v)} />
	</SettingItem>

	<SettingItem
		name="Currency rates"
		description="Fetch exchange rates from the European Central Bank for conversions like 250 USD in DKK: the first time a note converts a currency, then once a day while you use them. The request holds nothing about you or your notes, but like any request it shows the European Central Bank your IP address and the time. Off: nothing is fetched, and rates already fetched on this device are still used."
	>
		<Toggle label="Currency rates" checked={math.currencyRates} onchange={(v) => setMath('currencyRates', v)} />
	</SettingItem>
{/if}

<SettingItem
	name="Maths editor"
	description="Formulas are drawn as typeset maths, and edited as maths where they are: click one, or move the cursor into it. Notes keep their maths as LaTeX between dollar signs, so other apps read it as before."
>
	<Toggle label="Maths editor" checked={math.editor} onchange={(v) => setMath('editor', v)} />
</SettingItem>

{#if math.editor}
	<SettingItem
		name="Maths palette"
		description="A button above the formatting button, with templates and symbols to insert into maths: fractions, integrals, functions such as SOLVE, relations, sets, logic and Greek. Also in drawings and the spreadsheet view while maths is edited there."
	>
		<Toggle label="Maths palette" checked={math.palette} onchange={(v) => setMath('palette', v)} />
	</SettingItem>

	<MathsConversionsSetting {settings} />
{/if}

<SettingItem name="Variables" heading>
	<Toggle label="Enable variables" checked={variables.enabled} onchange={(v) => setVariables('enabled', v)} />
</SettingItem>

{#if variables.enabled}
	<SettingItem
		name="Save to properties"
		description="Write each variable's value at the end of the note to the note's variables property, so other notes can use it."
	>
		<Toggle
			label="Save to properties"
			checked={variables.saveToFrontmatter}
			onchange={(v) => setVariables('saveToFrontmatter', v)}
		/>
	</SettingItem>

	<SettingItem
		name="Escape $ while typing"
		description={"Types \\$ instead of $ after {{ or an opening ** so Obsidian doesn't read two variables on one line as a maths formula. The backslash is hidden when you're not editing."}
	>
		<Toggle label="Escape $ while typing" checked={variables.autoEscape} onchange={(v) => setVariables('autoEscape', v)} />
	</SettingItem>

	<SettingItem name="Show values in Live Preview">
		<Toggle
			label="Show values in Live Preview"
			checked={variables.livePreview}
			onchange={(v) => setVariables('livePreview', v)}
		/>
	</SettingItem>

	<SettingItem name="Show values in Reading view">
		<Toggle
			label="Show values in Reading view"
			checked={variables.readingView}
			onchange={(v) => setVariables('readingView', v)}
		/>
	</SettingItem>
{/if}

<SettingItem
	name="Middle-click auto-scroll"
	heading
	description="The middle mouse button scrolls like in a web browser, instead of selecting text or adding cursors in the editor. Click it without moving to turn scrolling on, then move the mouse away from the mark to scroll; click again (or press Escape) to stop. Or hold it and move the mouse, and scrolling stops when you let go. Middle-clicking a link, tab or file still opens or closes it."
>
	<Toggle
		label="Enable middle-click auto-scroll"
		checked={settings.data.autoScroll.enabled}
		onchange={(v) => {
			settings.data.autoScroll.enabled = v
			settings.changed()
		}}
	/>
</SettingItem>
