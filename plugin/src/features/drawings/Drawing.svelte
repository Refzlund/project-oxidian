<script lang="ts" module>
	// Shared by every drawing, as the formatting bar's open state is by every note.
	let styleOpen = $state(false)
	let textOpen = $state(false)
	let tableOpen = $state(false)
	let propertiesOpen = $state(false)
</script>

<script lang="ts">
	import { Keymap, Menu, Notice, Platform, setIcon, type PaneType } from 'obsidian'
	import { flushSync, onDestroy, tick, untrack } from 'svelte'
	import type { EditorView } from '@codemirror/view'
	import { formatItems, formatState, type FormatItem } from '../formatting/format-bar'
	import { applyColor } from '../formatting/commands'
	import { themeColors } from '../formatting/extended'
	import { focusIsText, onFocusLeavingText, type TextEditor } from './markdown-editor'
	import { runTableOption, tableOptions, tableOptionState, type TableOption } from '../formatting/table-options'
	import { TableStyleBar } from '../formatting/table-style-bar'
	import { fadesText, holdsText, textBackground, textColorOf, textCss, textLook, withTextAlpha, withTextColor } from './text-color'
	import { agreed, agreedLineWidth, agreedTextSize, defaultTextSize, sharedLook } from './selection-look'
	import { edgesSection, highlighterWidth, lineSizeMenu, penPixels, penSizeOf, penUnits, textSizeMenu as textSizesMenu, withPenSize } from './size-menus'
	import { fittedSize, fixedByResize, isAutoSized, OwedSizes, pastedTextSize, withSizing, type FittedSize } from './text-size'
	import { toggleTask } from './tasks'
	import { drawIcon } from './icon-picker'
	import { iconStyle, isEmoji } from './icon-search'
	import { selectedByBox } from './marquee'
	import { lassoSelects, simplifyLasso } from './lasso'
	import { gridAlong, keepToRay, rayLine, type Ray } from '../../shared/axis-lock'
	import { placeMove, shiftClicked, shiftDragged } from './shift-axis'
	import { arcAngleAt, arcHandles, arcPathD, isArc, withArcEnd } from './ellipse-arc'
	import { closedPathD, closePath, openPath } from './polygon'
	import { fitStickies, newSticky, type MeasureLabel } from './sticky'
	import { setLocked, alignElements, bringForward, distributeElements, flipElements, nextInStack, numberedCopies, sendBackward, stackAt, switchShapeType, type AlignEdge, type Axis, type ShapeType } from './arrange'
	import { connectedNeighbour, nextShapeFrom, type FlowDirection } from './flowchart'
	import { chartElementFromRows, parseDelimited, perLineLayout, splitLines } from './paste-data'
	import { unwrapLabel, wrapInShape } from './wrap'
	import { selectableIds, withoutHidden } from './host-hidden'
	import { initialImageSize, isImagePath, isShownImage, pastedImageName } from './images'
	import { alphaOf, fillCss, parseColor, strokeCss, withAlpha } from '../../shared/colors'
	import { swatchSection } from '../../shared/picker-swatches'
	import { defaultSwatch, drawingColorSections, sameAsLineSwatch, textOpacitySection } from './color-menus'
	import {
		boundsOfAll,
		bringToFront,
		copiedElements,
		copies,
		drawnElements,
		eraseElements,
		moveSnapping,
		copiesWithPins,
		frameNamed,
		toClipboard,
		type ClipboardComments,
		group,
		moveBy as moveElements,
		relocateHeld,
		movingIds,
		remove as removeElements,
		reroute as rerouteElements,
		selectionFor,
		sendToBack,
		ungroup,
		update as updateElements,
		type AttachTargets,
		type HostStep,
		deleteWithHostMarks,
		withoutLocked,
		TextEditStep
	} from './edit'
	import { copyText, drawingClipboardType, keptByPaste, pastedComments, pastedFrom, textSelectedIn, type MarkdownLinks } from './clipboard'
	import { DrawingHistory, followTargets, movedPin, pinFor, pinsHandedOver, pinsOn, pinSpotAt, placePins, type PinSpot } from './comment-pins'
	import { letGo, sameOnceSaved, takeRemote } from './remote-rebase'
	import { worldSpace } from './presence'
	import { DrawingPresence } from './drawing-presence'
	import { elementsDraft, heldDraft, moveDraft, withPreviews, type HeldDraft, type Preview } from './live-drafts'
	import DrawingPeers from './DrawingPeers.svelte'
	import { propertiesWaitOf, type Peer } from '../../shared/live-view'
	import { branchChoices, centerChoices, colourChoices, layoutChoices, nodeChoices, spacingChoices } from './mind-choices'
	import { toggleWholeTexts, type WholeTextKind } from './whole-text-format'
	import { asSaved, type ParsedDrawing } from './format'
	import {
		absolutePoints,
		attachableAt,
		attachmentAt,
		boundsOf,
		center,
		contains,
		outlinedShapeAround,
		elementAt,
		fitTo,
		rectFrom,
		squareFrom,
		resizeBox,
		rotate,
		snap,
		targetShape,
		turned,
		withTargetsBelow,
		unionOf,
		withPoints,
		routedLines,
		type Handle,
		type Point,
		type Rect
	} from './geometry'
	import {
		bindableKeys,
		isBox,
		isChart,
		isComment,
		isEmbed,
		isImage,
		isIcon,
		isPath,
		isPdf,
		isPiece,
		isPlot,
		isQuote,
		isStroke,
		newId,
		hasWords,
		type BindableKey,
		type BoxElement,
		type ChartElement,
		type EmbedElement,
		type PlotElement,
		type DrawingElement,
		type HeadType,
		type LabelStyle,
		type PathElement,
		type Route,
		type StrokeElement,
		type StrokeEdges,
		type StrokeStyle,
		type TextAlign,
		type VerticalAlign
	} from './model'
	import { eraseFromStroke, PalmRejection, pressureOf, strokeDrawn, strokePath, widthFrom } from './pen'
	import { pressPan, tapReach } from './finger-pan'
	import { type Brush, centerPath, type InkLayer, inkPoint, type InkPoint, speedWidths, steadyLine, type WidthSource, widthSourcesOf } from './ink'
	import { isInkPicture } from './ink-picture'
	import { adjustShape, recognizeShape, type SnappedShape } from './shape-snap'
	import type { CanvasFeature, DrawingSession, HostTool, PinEditing } from './session.svelte'
	import { bareKey, clashingIds, clashingKeys, toolbarWith, tools, toolTitle, type ToolInfo } from './tools'
	import { inField as inFieldOf } from './fields'
	import { highlighterPaint, highlightPaperOf, paperClass, paperOf } from './paper'
	import { fades, grainKey, grainPicture, grainReach, grainScale, grainTurn, type InkOf, isLayered, isPencil, hasPressure, layerColor, paintInk, savedLayers, strokeLayers } from './stroke-ink'
	import { splitOf, themeOf, type PaperPart } from './paper-split'
	import { isPdfPart, linkLabel, pdfPartFromPaste, pdfPartTarget, type PastedPdfPart } from './pdf-element'
	import DrawingPdf from './DrawingPdf.svelte'
	import DrawingPiece from './DrawingPiece.svelte'
	import { copiedPieces, pastedPieces } from './piece-element'
	import DrawingScrollbars from './DrawingScrollbars.svelte'
	import DrawingMinimap from './DrawingMinimap.svelte'
	import DrawingFind from './DrawingFind.svelte'
	import DrawingCommands from './DrawingCommands.svelte'
	import DrawingFields, { type FieldKey, type FieldValues } from './DrawingFields.svelte'
	import { searchMatches } from './canvas-search'
	import type { DrawingCommand } from './command-palette'
	import { titleWithShortcut } from './menu-shortcut'
	import {
		addIdea,
		attach,
		branchStyles,
		canBeIdea,
		detach,
		estimateText,
		plainText,
		followColours,
		borderlessIdeas,
		branchLayers,
		drawnLineWidth,
		ideaBefore,
		indent,
		moveAmongSiblings,
		neighbourOf,
		siblingsInOrder,
		outdent,
		folds,
		outwardPoints,
		setCollapsed,
		ideaToward,
		layoutMindMaps,
		lookOf,
		mindBranches,
		mindColorModes,
		centerStyles,
		colourMap,
		mindSpacings,
		type CenterStyle,
		type MindSpacing,
		mindLayouts,
		mindOf,
		mindTrees,
		nearestParent,
		newRoot,
		nodeStyles,
		removeKeepingIdeas,
		reorder,
		setLook,
		settleMindMaps,
		startMap,
		treeOf,
		withIdeas,
		type Branch,
		type BranchStyle,
		type MeasureText,
		type MindLayout,
		type MindLook,
		type NodeStyle
	} from './mindmap'
	import { unsafeFrameName } from './host-helpers'
	import { longPressMenu } from '../../shared/long-press'
	import { iconItem, StyleMenus, swatchItem } from '../../shared/style-menu'
	import { pickerMenu, section, svgEl, textLines } from '../../shared/visual-picker'
	import { dashArray, edgeLook, flowCss, flowSpeeds, hasEdges, headParts, headSize, headTypes, strokeDashes, strokeStyles } from './line-style'
	import { isRouted, routeKey, routeLine, type RoutedLine } from './routing'
	import { jumpPaths } from './jumps'
	import { defaultLabelSize, defaultLabelStyle, estimateLabelSize, labelAtOf, labelMaxWidth, labelPadding, labelRect, nearestAlong, pointAlong } from './line-label'
	import { applyBindings, bindingResult, keepBound } from './values'
	import { textVariables } from './text-variables'
	import DrawingChart from './DrawingChart.svelte'
	import ChartEditor from '../charts/ChartEditor.svelte'
	import SyncNotice from '../../shared/SyncNotice.svelte'
	import { defaultChart, isChartDefinition, type ChartDefinition } from '../charts/definition'
	import { chartData, chartEditorChoices, defaultChartSize, newChartElement, parseChartEmbed, type ChartEmbed, type PlacedSheetChart } from './chart-element'
	import DrawingPlot from './DrawingPlot.svelte'
	import DrawingEmbed from './DrawingEmbed.svelte'
	import { lineLookKeys, lineLookOf, loadLineLooks, saveLineLooks, touchedLine, type LineLook, type LineLooks } from './line-memory'
	import { defaultEmbedSize, embedZooms, isWebSrc, newEmbed, writtenEmbed, zoomOf, type WrittenEmbed } from './embed'
	import { isWebAddress, webEmbed } from './web-embed'
	import { isMermaidCode, MermaidError, mermaidToElements } from './mermaid'
	import { isPenOf, maxBrushes, newBrushName, withBrush, type PenSetup } from './brushes'
	import { cropOf, croppedTo, dragCrop, isCropped, wholePictureRect, type CropHandle } from './crop'
	import PlotPanel from './PlotPanel.svelte'
	import CommentButton from '../comments/components/CommentButton.svelte'
	import ToolsToggle from './ToolsToggle.svelte'
	import { ToolsHover } from './tools-hover'
	import { ToolMenuHover } from './tool-menu-hover'
	import { keepKeys } from './keep-keys'
	import { followWindow } from '../../shared/follow-window'
	import { drawingPlot } from './plot-element'
	import { drawingNotice, looksOnly, readOnlyHidden } from './read-only'
	import { defaultPlotSource } from '../plots/plot-source'
	import { holdsWork, whileWorking } from '../../shared/held-work'

	interface Props {
		session: DrawingSession
		/** `picture`: shown only, sized to its content (or frame). `edit`: the full editor. */
		mode: 'edit' | 'picture'
		/** Only this frame is shown (pictures). */
		frame?: string
		/** Fixed height of the editor, for editing in place; otherwise it fills its container. */
		height?: number
	}

	let { session, mode, frame, height }: Props = $props()

	/**
	 * Only to look at (`read-only.ts`): bound live for someone who may only read the note. Selecting, panning,
	 * zooming and following links still work; every change is turned away where it starts, and behind that at
	 * `commit`, `remember` and `save`.
	 */
	const readOnly = $derived(mode === 'edit' && !!session.live?.readOnly)

	// ── Tools (`tools.ts`): the editor's own, less those the host hides, and the host's ────────────
	//
	// (A session's host is set once, so what it gives the editor is read once.)

	/** The place the editor is shown in (`DrawingHost`), for what it adds to the editor (tools, background, paper, …). */
	const host = untrack(() => session.host)
	/** The host's tools whose ids are free; one taking a built-in tool's id would be two tools in one. */
	const hostTools: HostTool[] = (() => {
		const all = host.hostTools ?? []
		const taken = clashingIds(all)
		if (taken.length) console.error(`[Oxidian] Drawing: host tools left out, their ids already taken: ${taken.join(', ')}`)
		const keys = clashingKeys(all)
		if (keys.length) console.error(`[Oxidian] Drawing: host tool keys taken by the editor's tools (or each other): ${keys.join(', ')}`)
		return all.filter((t) => !taken.includes(t.id))
	})()
	/** Whether comments are offered: the host shows them (`DrawingHost.comments`) and the Comments setting is on. */
	const commenting = $derived(!!host.comments && session.options.comments)
	/** The tools the host leaves out; the Comment tool too where comments aren't offered (`commenting`). */
	const hiddenTools: readonly string[] = $derived([...(host.hiddenTools ?? []), ...(commenting ? [] : ['comment']), ...(readOnly ? readOnlyHidden : [])])
	/** Whether the host keeps one of the editor's own views (`DrawingHost.hiddenFeatures`): all of them in a drawing. */
	const offers = (feature: CanvasFeature) => !host.hiddenFeatures?.includes(feature)
	// Comments turned off with the Comment tool picked: back to Select (it would stay picked, hidden, doing nothing).
	$effect(() => {
		if (!commenting && untrack(() => tool) === 'comment') tool = 'select'
	})
	/** The host's test for elements it hides now (`DrawingHost.hides`, `host-hidden.ts`). */
	const hostHides = host.hides ? (el: DrawingElement) => host.hides!(el) : undefined
	const hostToolById = new Map(hostTools.map((t) => [t.id, t]))
	const toolById = new Map<string, ToolInfo>([...tools.map((t): [string, ToolInfo] => [t.id, t]), ...hostTools.map((t): [string, ToolInfo] => [t.id, { id: t.id, icon: t.icon, label: t.label, key: t.key?.toLowerCase() }])])
	/** The host's tools offered now: none while read-only (`read-only.ts`). */
	const shownHostTools = $derived(readOnly ? [] : hostTools)
	/** The bottom bar (`toolbarWith`). */
	const toolbar = $derived(toolbarWith(shownHostTools, hiddenTools))
	/** The open group's menu of tools; `kept` once a click or a key opened it, or kept the one hover opened (`tool-menu-hover.ts`). */
	let toolMenu: { group: string; left: number; bottom: number; kept: boolean } | null = $state(null)
	/** The arrow that opened the pop-up: focus goes back to it when the pop-up closes with Escape. */
	let toolMenuOpener: HTMLElement | null = null
	let toolMenuEl: HTMLElement | undefined = $state()

	/** A group's arrow pressed: its menu opens in place of any other, and closes when it was already open on purpose. */
	function toggleToolMenu(group: string, caret: HTMLElement, viaKeyboard: boolean) {
		toolMenuHover.settled()
		if (toolMenu?.group === group && toolMenu.kept) toolMenu = null
		else openToolMenu(group, caret, viaKeyboard, true)
	}

	function openToolMenu(group: string, caret: HTMLElement, viaKeyboard: boolean, kept: boolean) {
		toolMenuOpener = caret
		const box = root!.getBoundingClientRect()
		const at = (caret.parentElement ?? caret).getBoundingClientRect()
		// Above the group, its first item level with the tool (the pop-up's padding pulled back), kept inside.
		toolMenu = { group, left: Math.max(8, Math.min(at.left - box.left - 5, box.width - 208)), bottom: box.bottom - at.top + 6, kept }
		if (viaKeyboard) {
			requestAnimationFrame(() => (toolMenuEl?.querySelector<HTMLElement>('[aria-checked="true"]') ?? toolMenuEl?.querySelector<HTMLElement>('[role="menuitemradio"]'))?.focus())
		}
	}

	/** A group's menu opens while a mouse points at the group, and closes a moment after it leaves both (`tool-menu-hover.ts`). */
	const toolMenuHover = new ToolMenuHover(
		{
			enabled: () => session.options.menusOnHover,
			shown: () => toolMenu,
			open: (group) => {
				const caret = toolbarEl?.querySelector<HTMLElement>(`[data-tool-group="${group}"] .oxidian-drawing-tool-caret`)
				if (caret) openToolMenu(group, caret, false, false)
			},
			close: () => (toolMenu = null)
		},
		{ set: (fn, ms) => window.setTimeout(fn, ms), clear: (id) => window.clearTimeout(id) }
	)
	onDestroy(() => toolMenuHover.settled())
	/** An attachment on a group of tools (its name), or on the open menu (null): what the pointer on it does to the menu. */
	const hoverOpensMenu = (group: string | null) => (el: HTMLElement) => {
		const enter = (e: PointerEvent) => {
			if (group !== null) return toolMenuHover.enter(e, group)
			toolMenuHover.enterMenu(e)
			// (The menu is the toolbar's: tools that hover opened stay while the pointer is on it.)
			if (toolsOpen) toolsHover.enter(e)
		}
		const leave = (e: PointerEvent) => {
			toolMenuHover.leave(e)
			if (group === null && toolsOpen) toolsHover.leave(e)
		}
		el.addEventListener('pointerenter', enter)
		el.addEventListener('pointerleave', leave)
		return () => {
			el.removeEventListener('pointerenter', enter)
			el.removeEventListener('pointerleave', leave)
		}
	}
	// A menu hover opened has nothing behind it to take a press elsewhere: the press closes it, and does what it does.
	$effect(() => {
		if (!toolMenu || toolMenu.kept || !root) return
		const doc = root.ownerDocument
		const away = (e: PointerEvent) => {
			const at = e.target as Node | null
			if (!at || !(toolbarEl?.contains(at) || toolMenuEl?.contains(at))) toolMenu = null
		}
		doc.addEventListener('pointerdown', away, true)
		return () => doc.removeEventListener('pointerdown', away, true)
	})

	/**
	 * The collapsed toolbar is open (`DrawingOptions.collapseTools`): every tool shows until one is picked, a press
	 * lands elsewhere, or Escape.
	 */
	let toolsOpen = $state(false)
	/** The toolbar shows only the tool in use (`DrawingOptions.collapseTools`, while not opened). */
	const toolsCollapsed = $derived(!!session.options.collapseTools && !toolsOpen)
	/** The collapsed toolbar opens while a mouse points at it, and collapses a moment after it leaves (`tools-hover.ts`). */
	const toolsHover = new ToolsHover(
		{ isOpen: () => toolsOpen, open: () => ((toolMenu = null), (toolsOpen = true)), collapse: () => (toolsOpen = false), held: () => !!toolMenu },
		{ set: (fn, ms) => window.setTimeout(fn, ms), clear: (id) => window.clearTimeout(id) }
	)
	// (Collapsed by any means, the tools are no longer hover's to close.)
	$effect(() => {
		if (!toolsOpen) untrack(() => toolsHover.settled())
	})
	onDestroy(() => toolsHover.dispose())
	/**
	 * An attachment on the toolbar: a mouse pointing at it opens the tools, while they collapse (the option); the
	 * click aimed at the collapsed bar that opening moved a tool under keeps them open and picks nothing.
	 * → KEY: not while it points at the arrow of the tool's group: opening every tool would take the arrow away before
	 *   it could be clicked. That arrow opens its own menu on hover, as a group's does.
	 */
	function hoverOpensTools(el: HTMLElement) {
		if (!session.options.collapseTools) return
		// (Where the collapsed bar is as the pointer arrives: the spot a click aimed at it lands on.)
		const enter = (e: PointerEvent) => toolsHover.enter(e, toolsOpen ? null : el.getBoundingClientRect())
		const groupArrow = () => (toolsOpen ? null : el.querySelector('[data-tool-group] > .oxidian-drawing-tool-caret[aria-haspopup]'))
		// (On its way to the arrow it crosses the bar's edge above or below it.)
		const arrive = (e: PointerEvent) => {
			const arrow = groupArrow()?.getBoundingClientRect()
			if (!arrow || e.clientX <= arrow.left || e.clientX >= arrow.right) enter(e)
		}
		// (And from the arrow onto the tool in use, or the arrow for every tool.)
		const over = (e: PointerEvent) => {
			const button = (e.target as Element).closest('button')
			if (!toolsOpen && button && button !== groupArrow()) enter(e)
		}
		const leave = (e: PointerEvent) => toolsHover.leave(e)
		// (Captured on the bar, so the tool's own click handler never sees it.)
		const click = (e: MouseEvent) => {
			if (!toolsHover.click(e)) return
			e.stopPropagation()
			e.preventDefault()
			root?.focus({ preventScroll: true })
		}
		el.addEventListener('pointerenter', arrive)
		el.addEventListener('pointerover', over)
		el.addEventListener('pointerleave', leave)
		el.addEventListener('click', click, true)
		return () => {
			el.removeEventListener('pointerenter', arrive)
			el.removeEventListener('pointerover', over)
			el.removeEventListener('pointerleave', leave)
			el.removeEventListener('click', click, true)
		}
	}
	// A press anywhere but the toolbar and its pop-ups closes the opened toolbar again.
	$effect(() => {
		if (!toolsOpen || !root) return
		const doc = root.ownerDocument
		const away = (e: PointerEvent) => {
			const at = e.target as Node | null
			if (at && (toolbarEl?.contains(at) || toolMenuEl?.contains(at))) return
			toolsOpen = false
		}
		doc.addEventListener('pointerdown', away, true)
		return () => doc.removeEventListener('pointerdown', away, true)
	})

	/** The tool in use as the collapsed toolbar shows it. */
	const collapsedTool = $derived.by(() => {
		const t = toolById.get(tool) ?? toolById.get('select')!
		return { title: toolTitle(t), icon: t.icon }
	})
	/** The group the tool in use is in, whose menu the collapsed toolbar offers beside it (a pen's: the eraser). */
	const collapsedGroup = $derived.by(() => {
		const slot = toolbar.find((s) => 'group' in s && s.tools.includes(tool))
		return slot && 'group' in slot ? { id: slot.group, label: slot.label, open: toolMenu?.group === slot.group } : null
	})

	/** The collapsed toolbar's toggle (`ToolsToggle.svelte`): opens the tools, or collapses them again. */
	function toggleTools(viaKeyboard: boolean) {
		if (!toolsOpen) return openTools(viaKeyboard)
		toolsOpen = false
		toolMenu = null
		root?.focus({ preventScroll: true })
	}

	/** Opens the collapsed toolbar; from the keyboard, the focus goes to the tool in use, as a menu's does. */
	function openTools(viaKeyboard: boolean) {
		// (A menu opened beside the collapsed tool would be left where that was.)
		toolMenu = null
		toolsOpen = true
		// (Opened on purpose: it stays open when the pointer leaves.)
		toolsHover.settled()
		// (The button pressed goes as the bar opens: the focus stays in the editor, so Escape and the keys still reach it.)
		if (viaKeyboard) tick().then(() => toolbarEl?.querySelector<HTMLElement>('.oxidian-drawing-tool[aria-pressed="true"]')?.focus())
		else root?.focus({ preventScroll: true })
	}

	function pickTool(next: string) {
		toolMenu = null
		toolsOpen = false
		toolMenuHover.settled()
		if (readOnly && !looksOnly(next)) return
		root?.focus({ preventScroll: true })
		// (Not a tool to draw with: it asks for an image, and puts it in the middle of the view.)
		if (next === 'image') {
			void addPickedImage()
			return
		}
		// (Likewise: each asks what to show, then puts it there.)
		if (next === 'embed') {
			void addPickedEmbed()
			return
		}
		if (next === 'web') {
			void addAskedWebsite()
			return
		}
		if (next === 'mermaid') {
			void addAskedMermaid()
			return
		}
		// (Picked again, by its button or key, it asks for another icon.)
		if (next === 'icon') {
			tool = 'icon'
			void chooseIcon()
			return
		}
		// A host's tool passing presses through (selecting a PDF's text) leaves nothing selected here, or
		// copying, Backspace and the rest would act on shapes the person no longer sees as selected.
		if (hostToolById.get(next)?.passThrough) selected = new Set()
		tool = next
	}

	function onToolMenuKey(e: KeyboardEvent) {
		e.stopPropagation()
		const items = [...(toolMenuEl?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])]
		const i = items.indexOf(e.target as HTMLElement)
		if (e.key === 'Escape') {
			e.preventDefault()
			toolMenu = null
			;(toolMenuOpener ?? root)?.focus({ preventScroll: true })
		} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault()
			items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
		}
	}

	let elements: DrawingElement[] = $state.raw(untrack(() => session.drawing.elements))
	let lastSaved: ParsedDrawing = untrack(() => session.drawing)
	let selected: Set<string> = $state.raw(new Set())
	/** The tool in use: one of the editor's (`Tool`) or a host's (`HostTool.id`). */
	let tool = $state<string>('select')
	/** The host's tool in use, if it's one of theirs. */
	const hostTool = $derived(hostToolById.get(tool) ?? null)
	let camera = $state({ x: 0, y: 0, zoom: 1 })
	let editing: string | null = $state(null)
	let editText = $state('')
	/** Obsidian's editor for the text being edited (`markdown-editor.ts`); null with the plain field, or not editing. */
	let textEditor: TextEditor | null = $state.raw(null)
	/** Counts the editor's updates, so the formatting bar follows its text and selection. */
	let editorVersion = $state(0)
	/** Counts moves between a table's cells and cell selections (not updates of the editor), for the table bar. */
	let tableVersion = $state(0)
	/** Where the host can't open Obsidian's editor (or it failed): texts are edited in a plain field. */
	let plainField = $state(false)
	/** The next editor opened selects all its text (formatting a shape's whole text from the bar). */
	let selectOnOpen = false
	/** Where the text was clicked to edit it (client coordinates): the next editor opened puts the cursor there. */
	let caretOnOpen: { x: number; y: number } | null = null
	let guides: { x?: number; y?: number }[] = $state.raw([])
	let marquee: Rect | null = $state.raw(null)
	/** A lasso being drawn (Ctrl/Cmd + drag on empty space): the pointer's path, in world coordinates. */
	let lasso: Point[] | null = $state.raw(null)
	/**
	 * Where the end being dragged attaches, while it's over a shape or a line: a ring there, filled when it
	 * sits at a middle (a side's, or a line's). Null otherwise.
	 */
	let attachMark: { at: Point; middle: boolean } | null = $state.raw(null)
	let liveStroke: [number, number, number][] = $state.raw([])
	let livePressure = $state(false)
	/** When each point of the stroke being drawn came (ms), for width from speed; kept in step with `liveStroke`. */
	let liveTimes: number[] = []
	/** The id the stroke being drawn will get, so its wobble (`ink.ts`) doesn't change when it's saved. */
	let liveId = ''
	/** What the stroke being drawn became when held still (`shape-snap.ts`): the points it's saved with. */
	let liveShape: InkPoint[] | null = $state.raw(null)
	/** The size of a screen pixel in drawing units when the stroke being drawn began: a zoom midway doesn't change its pen. */
	let livePixel = $state(1)
	/** The shape as it formed, and where the pen was then: dragging on sizes and turns it from there (`adjustShape`). */
	let heldShape: { shape: SnappedShape; from: Point } | null = null
	/** Hold to make a shape: the wait, and where on screen the pointer last settled. */
	let holdTimer = 0
	let holdFrom: { x: number; y: number } | null = null
	let showValues = $state(false)
	/** Prefix for this editor's element ids (several drawings can be on screen). */
	const uid = `oxidian-drawing-${Math.random().toString(36).slice(2, 8)}`
	const labelId = `${uid}-label`
	const propertiesId = `oxidian-drawing-properties-${Math.random().toString(36).slice(2, 8)}`
	const menus = new StyleMenus(() => session.options.menusOnHover)

	/** The size new text boxes start at, and go back to when their size is cleared. */
	const newTextSize = untrack(() => host.newTextSize) ?? 20
	// The style new elements get; changed by the style bar.
	// (Text has a colour of its own, `textColor`: a line's colour or opacity changed isn't the next text's, nor the reverse.)
	let style = $state({ stroke: 'default', textColor: 'default', fill: 'none', strokeWidth: 2, strokeStyle: 'solid' as StrokeStyle, strokeEdges: 'round' as StrokeEdges, flow: 0, route: 'straight' as Route, fontSize: newTextSize, penSize: 4, widthBy: ['pressure'] as WidthSource[], brush: 'clean' as Brush, fadeBy: undefined as 'pressure' | undefined })

	// (Its undo and redo tell the comments which pins they take away and bring back.)
	const history = new DrawingHistory(() => host.comments)
	let historyVersion = $state(0)
	/** The undo step of the text being edited, held until editing ends (`TextEditStep`). */
	const textStep = new TextEditStep(history)
	const palm = new PalmRejection(untrack(() => session.options.palmRejection))
	/**
	 * Who can long-press the canvas for its menu: a finger, unless palm rejection has seen a pen (a resting
	 * hand isn't a press); then the pen itself, with the select tool (with other tools it draws).
	 */
	const longPressAccepts = (e: PointerEvent) =>
		!inEnteredChart(e.target) && (e.pointerType === 'touch' ? !(palm.enabled && (palm.penSeen || palm.pensDown)) : e.pointerType === 'pen' && tool === 'select')
	$effect(() => {
		palm.enabled = session.options.palmRejection
	})

	let root: HTMLDivElement | undefined = $state()
	let svg: SVGSVGElement | undefined = $state()
	let size = $state({ w: 800, h: 600 })

	// The note changed outside the editor: another note in this pane, or this one changed elsewhere (another
	// person or device, live; Markdown; another pane).
	let shownFile = untrack(() => session.file)
	/** The drawing taken from the session last: another one there is still to be taken (`takeGiven`). */
	let given = lastSaved
	$effect(() => {
		const next = session.drawing
		const file = session.file
		untrack(() => takeGiven(next, file))
	})

	/** Takes the drawing the session has, unless that is the one taken last, or this editor's own as saved. */
	function takeGiven(next: ParsedDrawing, file: string | null) {
		const taken = next === given
		given = next
		if (file !== shownFile) showOtherNote(next, file)
		else if (!taken && next !== lastSaved) takeElsewhere(next)
	}

	/**
	 * Another note in this pane: shown afresh. Undo history and any gesture in progress belong to the old
	 * drawing, so they're dropped: undoing would otherwise put the old drawing back and save it over this one.
	 */
	function showOtherNote(next: ParsedDrawing, file: string | null) {
		shownFile = file
		if (gesture) cancelGesture()
		history.clear()
		historyVersion++
		chartEditRemembered = false
		lastSaved = next
		elements = next.elements
		owedSizes.clear()
		selected = new Set()
		editing = null
		renaming = null
		requestAnimationFrame(restoreView)
	}

	/**
	 * This note changed elsewhere (bound live: many times a second while someone else draws). The change is
	 * played onto everything held (`remote-rebase.ts`): a gesture in progress carries on and is saved on top of
	 * it when it ends, what it changes staying as this person has it; a text or a frame's name being typed in stays
	 * open (and its shape, should the other side delete it); undo keeps its steps, taking back only this person's changes.
	 * The selection keeps what's still there.
	 */
	function takeElsewhere(next: ParsedDrawing) {
		// (Nothing in hand: what arrived is shown as it is, its own order and all.)
		const idle = !gesture && !editing && !renaming && elements === lastSaved.elements
		const before = gesture && 'before' in gesture ? gesture.before : null
		const pinned = heldByGesture()
		const held = takeRemote({ elements, gestureBefore: before, editBefore: textStep.before }, history, lastSaved.elements, next.elements, { pinned, editing: editing ?? renaming })
		if (gesture && 'before' in gesture && held.gestureBefore) {
			gesture.before = held.gestureBefore
			if (held.passed?.length) gesture.passed = new Set([...(gesture.passed ?? []), ...held.passed])
		}
		textStep.before = held.editBefore
		elements = idle ? next.elements : held.elements
		owedSizes.arrived(lastSaved.elements, next.elements)
		lastSaved = next
		historyVersion++
		// (The chart panel's open undo step ends, so one undo doesn't also take back what came in between.)
		chartEditRemembered = false
		const ids = new Set(elements.map((el) => el.id))
		if ([...selected].some((id) => !ids.has(id))) selected = new Set([...selected].filter((id) => ids.has(id)))
		if (editing && !ids.has(editing)) editing = null
	}

	/** The gesture in progress ends: what it leaves as it was is as the others have it by now, gone if they deleted it; what it changed has theirs under it. */
	function endHold() {
		if (gesture && 'before' in gesture && gesture.passed) {
			const now = letGo({ elements, before: gesture.before }, gesture.passed, lastSaved.elements)
			gesture.before = now.before
			// (Lines go to where what they are on is by now. With nothing changed they are there.)
			elements = now.elements === now.before ? now.elements : reroute(now.elements)
			const ids = new Set(elements.map((el) => el.id))
			if ([...selected].some((id) => !ids.has(id))) selected = new Set([...selected].filter((id) => ids.has(id)))
		}
		// (Once what the gesture changed is saved, and the others were told how it ended.)
		if (afterHold) queueMicrotask(afterHold)
		afterHold = null
	}

	/**
	 * The elements the gesture in progress is changing: they stay as this person has them while changes arrive
	 * from elsewhere (`takeRemote`'s `pinned`). The eraser's are those it has erased or cut so far.
	 */
	function heldByGesture(): Set<string> {
		const g = gesture
		if (!g) return new Set()
		switch (g.kind) {
			case 'move':
			case 'resize':
			case 'rotate':
				return new Set(g.ids)
			case 'create':
			case 'path':
			case 'point':
			case 'label':
				return new Set([g.id])
			case 'crop':
			case 'arc':
				return new Set([g.base.id])
			case 'erase': {
				const now = new Map(elements.map((el) => [el.id, el]))
				return new Set(g.before.filter((el) => now.get(el.id) !== el).map((el) => el.id))
			}
			default:
				return new Set()
		}
	}

	/**
	 * Auto-sized texts changed here (their text, size or sizing), whose size as measured is saved too, however
	 * late it settles (`measure`). Other sizes measured stay on screen until the next change (`OwedSizes`).
	 */
	const owedSizes = new OwedSizes()

	function save() {
		// (Read only: a change that got past every entry point is taken back, not saved, so what's shown never
		// differs from what everyone else has.)
		if (readOnly) {
			elements = lastSaved.elements
			return
		}
		if (!host.ownCoordinates) elements = asSaved(elements)
		const drawing: ParsedDrawing = { ...lastSaved, elements }
		owedSizes.saved(lastSaved.elements, elements)
		lastSaved = drawing
		session.onChange(drawing)
	}

	/** Records the state before a change, for undo (nothing while read-only: there's nothing to undo). */
	function remember(before = elements) {
		if (readOnly) return
		textStep.record(editing, before)
		historyVersion++
	}

	/** Set while a change is part of the undo step just taken (`asOneStep`). */
	let sameStep = false
	/** `historyVersion` as the last `asOneStep` left it: moved on, something else came after its step. */
	let stepLeftAt = -1

	/**
	 * Runs a change; with `again` it's part of the undo step taken last, not one of its own (a size stepped with the
	 * arrows), unless anything came in between: someone else's change, an undo, another step. Joined past those, one
	 * undo would take them back too.
	 */
	function asOneStep(again: boolean, change: () => void) {
		sameStep = again && historyVersion === stepLeftAt
		try {
			change()
		} finally {
			sameStep = false
			stepLeftAt = historyVersion
		}
	}

	function commit(next: DrawingElement[], before = elements) {
		if (readOnly) return
		// A canvas change between two chart-panel edits ends the panel's undo step, so one undo never takes both.
		chartEditRemembered = false
		// (Pins follow what they're on: gone with it, or their saved `x`/`y` kept up to date: `comment-pins.ts`.)
		// (Sticky notes this change touched fit their text: smaller letters, then a taller note, `sticky.ts`.)
		const after = followTargets(settled(fitStickies(next, before, measureLabelOf)), before)
		// (A colour picked for a text box being placed is part of placing it: no step of its own.)
		if (!sameStep && textStep.change(editing, before, after)) historyVersion++
		elements = after
		save()
		rememberTouchedLine(before, elements)
	}

	/** A gesture's change as one undo step, saved. One that ended where it began changed nothing: no step, so redo stays, and nothing to save. */
	function commitGesture(next: DrawingElement[], before: DrawingElement[]) {
		if (sameOnceSaved(next, before)) elements = before
		else commit(next, before)
	}

	// Turned read-only (bound live, or the link's access changed): whatever was in hand is put down, unsaved,
	// and only the tools that look stay. (A text being typed is taken back by `save`.)
	$effect(() => {
		if (!readOnly) return
		untrack(() => {
			if (gesture) cancelGesture()
			if (editing) finishEditing()
			if (renaming) finishRename()
			if (cropping) endCrop()
			if (enteredChart) leaveChart()
			if (chartEditing) closeChartEditor()
			if (plotEditing) closePlotEditor()
			toolMenu = null
			if (!looksOnly(tool)) tool = 'select'
		})
	})

	// ── The last line's look, for the next (`line-memory.ts`) ─────────────────────────────────────────

	/**
	 * The looks of the last line and arrow made or restyled, read afresh each time (another drawing open
	 * beside this one may have kept a newer one).
	 */
	const lineLooks = (): LineLooks => loadLineLooks(globalThis.localStorage)

	/** Keeps the look of the line or arrow a change made or restyled, for the next one drawn. */
	function rememberTouchedLine(before: readonly DrawingElement[], after: readonly DrawingElement[]) {
		const line = touchedLine(before, after)
		if (!line) return
		saveLineLooks(globalThis.localStorage, { ...lineLooks(), [line.type]: lineLookOf(line) })
	}

	/** A style picked with the line or arrow tool in hand (nothing selected): the next one's look. */
	function rememberToolStyle(change: Partial<DrawingElement>) {
		if (tool !== 'line' && tool !== 'arrow') return
		const looks = lineLooks()
		const look: Record<string, unknown> = { ...(looks[tool] ?? defaultLineLook(tool)) }
		for (const key of lineLookKeys) if (key in change) look[key] = change[key]
		// (Defaults aren't kept, as a line doesn't keep them: solid, still, straight, no end.)
		if (look.strokeStyle === 'solid') delete look.strokeStyle
		if (look.strokeEdges === 'round') delete look.strokeEdges
		if (!look.strokeStyle || look.flow === 0) delete look.flow
		if (look.route === 'straight') delete look.route
		for (const key of ['avoid', 'jump'] as const) if (look[key] === false) delete look[key]
		for (const key of ['startHead', 'endHead'] as const) if (look[key] === 'none') delete look[key]
		if (look.labelStyle === defaultLabelStyle) delete look.labelStyle
		saveLineLooks(globalThis.localStorage, { ...looks, [tool]: look })
	}

	/** A line's or arrow's look before any is remembered: the style bar's, with an arrow's end on an arrow. */
	function defaultLineLook(kind: 'line' | 'arrow'): LineLook {
		return {
			stroke: style.stroke,
			strokeWidth: style.strokeWidth,
			...(style.strokeStyle !== 'solid' ? { strokeStyle: style.strokeStyle, ...(style.flow ? { flow: style.flow } : {}) } : {}),
			...(style.strokeEdges !== 'round' ? { strokeEdges: style.strokeEdges } : {}),
			...(style.route !== 'straight' ? { route: style.route } : {}),
			...(kind === 'arrow' ? { endHead: 'arrow' as const } : {})
		}
	}

	/** The style bar's line settings from before the line or arrow tool was taken up, given back after it. */
	let styleBeforeLines: { stroke: string; strokeWidth: number; strokeStyle: StrokeStyle; strokeEdges: StrokeEdges; flow: number; route: Route } | null = null

	// Taking up the line or arrow tool shows its remembered look in the style bar (which draws the next one);
	// putting it down gives the other tools their own settings back.
	$effect(() => {
		const kind = tool
		untrack(() => {
			if (kind !== 'line' && kind !== 'arrow') {
				if (styleBeforeLines) Object.assign(style, styleBeforeLines)
				styleBeforeLines = null
				return
			}
			const look = lineLooks()[kind]
			if (!look) return
			styleBeforeLines ??= { stroke: style.stroke, strokeWidth: style.strokeWidth, strokeStyle: style.strokeStyle, strokeEdges: style.strokeEdges, flow: style.flow, route: style.route }
			style.stroke = look.stroke ?? 'default'
			style.strokeWidth = look.strokeWidth ?? 2
			style.strokeStyle = look.strokeStyle ?? 'solid'
			style.strokeEdges = look.strokeEdges ?? 'round'
			style.flow = look.flow ?? 0
			style.route = look.route ?? 'straight'
		})
	})

	/** A new element as the host has it (`DrawingHost.created`: a PDF stamps its page); as it is without one. */
	function hostCreated<T extends DrawingElement>(el: T): T {
		return host.created ? (host.created(el) as T) : el
	}

	// ── Arrows' ends on the host's things (`DrawingHost.attachTargets`, a PDF's highlights) ──────────────

	/**
	 * The host's things arrows attach to, by id, as boxes (`targetShape`); undefined without any. The host is
	 * asked once per use, at the first id looked up that isn't an element's.
	 */
	function attachTargets(): AttachTargets | undefined {
		if (!host.attachTargets) return undefined
		let byId: Map<string, DrawingElement> | null = null
		return (id) => {
			byId ??= new Map(host.attachTargets!().map((t): [string, DrawingElement] => [t.id, targetShape(t)]))
			return byId.get(id)
		}
	}

	/** What an arrow's end can be over (`attachableAt`): the host's things, under `list` (`withTargetsBelow`). */
	const withTargets = (list: readonly DrawingElement[]) => withTargetsBelow(list, host.attachTargets?.())

	/**
	 * How near (in drawing units, 8 pixels on screen) an arrow's end must come to the middle of a side or
	 * a line to snap there (`attachmentAt`).
	 */
	const attachSnap = () => 8 / camera.zoom

	/** The ring for a line's attached end (`attachMark`); null when that end isn't attached. */
	function markOf(el: DrawingElement | undefined, which: 'start' | 'end'): { at: Point; middle: boolean } | null {
		if (!el || !isPath(el)) return null
		const end = el[which]
		if (!end) return null
		const points = absolutePoints(el)
		const at = which === 'start' ? points[0] : points[points.length - 1]
		const middle = end.along === 0.5 || (!!end.at && (end.at[0] === 0.5 || end.at[1] === 0.5))
		return { at, middle }
	}

	// Edits as `edit.ts` makes them, keeping the host's things as arrows' ends: re-routing without them
	// would drop an arrow's end on a highlight, as an attachment to a shape that's gone.
	function reroute(next: readonly DrawingElement[]): DrawingElement[] {
		return rerouteElements(next, attachTargets())
	}
	function moveBy(from: readonly DrawingElement[], ids: ReadonlySet<string>, dx: number, dy: number): DrawingElement[] {
		return moveElements(from, ids, dx, dy, attachTargets())
	}
	function remove(from: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] {
		return removeElements(from, ids, attachTargets())
	}
	function update(from: readonly DrawingElement[], ids: ReadonlySet<string>, change: (el: DrawingElement) => DrawingElement | null): DrawingElement[] {
		return updateElements(from, ids, change, attachTargets())
	}

	// ── Mind maps (`mindmap.ts`): ideas are shapes; their sizes, places and branches are worked out ────

	/** A highlighter's ink: yellow for the default colour (at its opacity, `default/60` → `yellow/60`), else the colour. */
	const highlighterInk = (stroke: string) => (parseColor(stroke).base === 'default' ? withAlpha('yellow', alphaOf(stroke)) : stroke)

	/** Widths of text, for sizing ideas: measured in the font labels are drawn in, or guessed without a canvas. */
	const measureIdea: MeasureText = (() => {
		const context = typeof document !== 'undefined' ? document.createElement('canvas').getContext?.('2d') : null
		if (!context) return estimateText
		const known = new Map<string, number>()
		let family: string | null = null
		// The labels' font as the theme resolves it.
		// → GOTCHA: not `--font-text` read off an element: that's `var(…)` text, which a canvas won't take.
		const familyOf = () => {
			if (family) return family
			if (!root) return null
			const probe = root.ownerDocument.createElement('div')
			probe.className = 'oxidian-drawing-label'
			probe.style.cssText = 'position: absolute; visibility: hidden'
			root.append(probe)
			family = getComputedStyle(probe).fontFamily || 'sans-serif'
			probe.remove()
			return family
		}
		return (text, fontSize) => {
			const font = familyOf()
			if (!font) return estimateText(text, fontSize)
			const key = `${fontSize}|${text}`
			let width = known.get(key)
			if (width === undefined) {
				context.font = `${fontSize}px ${font}`
				// (A font the canvas refused leaves its old one: guessed instead.)
				if (!context.font.includes(`${fontSize}px`)) return estimateText(text, fontSize)
				// (A little over, for bold and links, which are measured as plain text.)
				width = context.measureText(text).width * 1.06 + 2
				if (known.size > 2000) known.clear()
				known.set(key, width)
			}
			return width
		}
	})()

	/** The elements with every mind map sized to its text and laid out, lines attached to its ideas following. */
	function settled(next: DrawingElement[]): DrawingElement[] {
		const out = settleMindMaps(next, measureIdea)
		return out === next ? next : reroute(out)
	}

	/**
	 * How tall a label's text is at a font size, wrapped to a width: its words measured as an idea's are,
	 * placed greedily on lines 1.5 font sizes tall (a label's line height). Close enough to fit a sticky note.
	 */
	function measureLabelOf(el: BoxElement): MeasureLabel {
		const lines = plainText(el.text ?? '').split('\n')
		return (fontSize, width) => {
			let rows = 0
			for (const line of lines) {
				rows++
				let used = 0
				for (const word of line.split(/\s+/).filter(Boolean)) {
					const w = measureIdea(`${word} `, fontSize)
					if (used > 0 && used + w > width) {
						rows++
						used = w
					} else used += w
				}
			}
			return rows * fontSize * 1.5
		}
	}

	/** Ideas being dragged: the layout leaves them (and theirs) where the pointer has them. */
	let mindHeld: ReadonlySet<string> = $state.raw(new Set())
	/**
	 * The idea what's being dragged would branch from, dropped now: the idea under the pointer, or the
	 * nearest whose ideas grow towards it (`from`, where its branch would leave, and `to`, the pointer).
	 */
	let mindDrop: { id: string; from: Point | null; to: Point } | null = $state.raw(null)

	function undo() {
		if (readOnly) return
		// A text box placed and still being typed in is finished first: left empty, it just goes, and that is the
		// undo; with text, the step undone is its own. (Undone while open, it came back empty with Redo.)
		if (editing && textStep.placing(editing)) {
			const id = editing
			finishEditing()
			if (!elements.some((x) => x.id === id)) return
		}
		const previous = history.undo(elements)
		if (!previous) return
		// (The chart editor's next change is a step of its own.)
		chartEditRemembered = false
		historyVersion++
		// (The host's own step was taken back (`DrawingSession.recordStep`): the elements are as they were.)
		if (previous === elements) return
		elements = previous
		selected = new Set([...selected].filter((id) => previous.some((el) => el.id === id)))
		save()
	}

	function redo() {
		if (readOnly) return
		textStep.settle(editing)
		const next = history.redo(elements)
		if (!next) return
		chartEditRemembered = false
		historyVersion++
		if (next === elements) return
		elements = next
		save()
	}

	/** `DrawingSession.recordStep`: the host's change joins the undo history, after everything before it. */
	function hostRecordStep(step: HostStep) {
		if (readOnly) return
		chartEditRemembered = false
		textStep.settle(editing)
		history.pushStep(step)
		historyVersion++
	}

	// What's shown: settings driven by values worked out. Never comment pins (`canvasElements`): this is what
	// is drawn, picked, fitted, exported and snapped to, and what the marquee and arrows reach.
	const shown: DrawingElement[] = $derived.by(() => drawnFrom(elements))

	/**
	 * `list` as shown (`shown` is the elements'; `drawn` is theirs with others' previews over them).
	 * @param moving - what others are dragging: a mind map's layout leaves it where they have it, as `mindHeld`
	 */
	function drawnFrom(list: readonly DrawingElement[], moving?: ReadonlySet<string>): DrawingElement[] {
		void session.valuesVersion
		const values = session.values
		const held = moving?.size ? new Set([...mindHeld, ...moving]) : mindHeld
		return drawnElements(list, {
			bind: values ? (el) => applyBindings(el, (expression) => bindingResult(expression, values, el.id)).element : undefined,
			// Mind maps as their layouts place them (saved that way too; this keeps them so while ideas are dragged).
			layout: (out) => layoutMindMaps(out, held),
			// Nor what the host hides (a PDF's ink turned off): drawn, picked, boxed by a marquee, all go by `shown`.
			hides: hostHides,
			// Arrows follow their shapes as shown, including shapes moved by values.
			route: reroute
		})
	}

	/** What the others in the note have in hand, as previews to lay over the drawing (`live-drafts.ts`). */
	let previews: Preview[] = $state.raw([])
	/**
	 * The elements with the others' previews over them, for DRAWING only: `shown` stays what's picked, snapped to,
	 * fitted and exported, and nothing here goes into `elements`, the undo history or the note. What this person
	 * has in hand themselves shows as they have it.
	 */
	const previewed = $derived.by(() => {
		if (!previews.length) return null
		const mine = heldByGesture()
		if (editing) mine.add(editing)
		if (renaming) mine.add(renaming)
		return withPreviews(elements, previews, mine)
	})
	/** What's drawn: `shown`, or (while others have something in hand) `shown` with their previews. */
	const drawn: DrawingElement[] = $derived(previewed ? drawnFrom(previewed.elements, previewed.moving) : shown)
	/** What a press can pick, a marquee box or a lasso select: `shown` without locked elements (the same array when none are). */
	const pickable: DrawingElement[] = $derived(shown.some((el) => el.locked) ? shown.filter((el) => !el.locked) : shown)
	const bindErrors = $derived.by(() => {
		void session.valuesVersion
		const values = session.values
		const errors = new Map<string, Partial<Record<BindableKey, string>>>()
		if (!values) return errors
		for (const el of elements) if (el.bind) errors.set(el.id, applyBindings(el, (e) => bindingResult(e, values, el.id)).errors)
		return errors
	})
	const shownById = $derived(new Map(shown.map((el) => [el.id, el])))
	const drawnById = $derived(previewed ? new Map(drawn.map((el) => [el.id, el])) : shownById)
	/** Mind maps' branches, from their ideas as shown. */
	const branches: Branch[] = $derived(mindBranches(shown))
	/** Mind map ideas drawn without their outline (on the line, or just text): their line width is their branch's. */
	const borderless = $derived(borderlessIdeas(shown))
	/** Branches and borderless ideas as drawn (others' previews included). */
	const drawnBranches: Branch[] = $derived(previewed ? mindBranches(drawn) : branches)
	const drawnBorderless = $derived(previewed ? borderlessIdeas(drawn) : borderless)

	// Pictures: the box shown, around everything or around one frame.
	const frameElement = $derived(frame ? frameNamed(shown, frame) : null)
	const pictureBox: Rect = $derived.by(() => {
		// (Routed lines' extent is known once their routes are worked out.)
		void routes
		if (frameElement) return boundsOf(frameElement)
		const all = boundsOfAll(shown)
		if (!all) return { x: 0, y: 0, w: 200, h: 100 }
		const pad = 16
		return { x: all.x - pad, y: all.y - pad - (shown.some((el) => el.type === 'frame') ? 22 : 0), w: all.w + pad * 2, h: all.h + pad * 2 + (shown.some((el) => el.type === 'frame') ? 22 : 0) }
	})

	// ── Screen and drawing coordinates ─────────────────────────────────────────

	function toWorld(clientX: number, clientY: number): Point {
		const r = svg!.getBoundingClientRect()
		return { x: (clientX - r.left - camera.x) / camera.zoom, y: (clientY - r.top - camera.y) / camera.zoom }
	}

	// Zoom as in Uidini: 100 px of wheel (lines and pages turned into pixels) is one 15% step; a button press
	// is 20%. A trackpad pinch (Ctrl-flagged without Ctrl held, small deltas) carries its own scale.
	// Unlike Uidini, one wheel event zooms one step at most: Windows sends more pixels per notch the more
	// lines it's set to scroll, which would otherwise make each notch zoom further.
	const wheelNotch = 100
	const zoomStep = 0.15
	const buttonZoomStep = 0.2
	const zoomDragSensitivity = 0.004
	const wheelPixels = (e: WheelEvent) => {
		const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1
		return { dx: e.deltaX * unit, dy: e.deltaY * unit }
	}
	let ctrlHeld = false
	$effect(() => {
		const win = root?.ownerDocument.defaultView
		if (!win) return
		const track = (e: KeyboardEvent) => (ctrlHeld = e.ctrlKey || e.metaKey)
		const reset = () => (ctrlHeld = false)
		win.addEventListener('keydown', track, true)
		win.addEventListener('keyup', track, true)
		win.addEventListener('blur', reset)
		return () => {
			win.removeEventListener('keydown', track, true)
			win.removeEventListener('keyup', track, true)
			win.removeEventListener('blur', reset)
		}
	})

	function zoomAt(screen: Point, factor: number) {
		const zoom = Math.min(8, Math.max(0.1, camera.zoom * factor))
		const k = zoom / camera.zoom
		camera = { zoom, x: screen.x - (screen.x - camera.x) * k, y: screen.y - (screen.y - camera.y) * k }
	}

	/** Back to where this person last looked in this drawing, or the whole drawing the first time. */
	function restoreView() {
		if (showPendingFrame() || frameJustShown()) return
		const saved = session.host.loadView?.()
		if (!saved || !size.w) return fitView()
		const zoom = Math.min(8, Math.max(0.1, saved.zoom))
		camera = { zoom, x: size.w / 2 - saved.cx * zoom, y: size.h / 2 - saved.cy * zoom }
	}

	// Where the view is, saved a moment after it stops moving (only once it was restored or fitted).
	$effect(() => {
		const { x, y, zoom } = camera
		if (mode !== 'edit' || !session.host.saveView || !size.w) return
		const path = untrack(() => session.path)
		const timer = setTimeout(() => {
			// (Not if the pane has moved on to another drawing meanwhile.)
			if (untrack(() => session.path) === path) session.host.saveView?.({ cx: (size.w / 2 - x) / zoom, cy: (size.h / 2 - y) / zoom, zoom })
		}, 400)
		return () => clearTimeout(timer)
	})

	function fitView() {
		void routes
		fitBox(boundsOfAll(shown))
	}

	/**
	 * The box fills the view (with room for the controls), centred; nothing to fit: the origin at 100%.
	 *
	 * @param padding - more room on each side, in screen pixels
	 * @param maxZoom - how far it zooms in: 200% for fitting a drawing (a small one isn't blown up), the
	 *   editor's largest zoom for a host's zoom to area
	 */
	function fitBox(box: Rect | null, padding = 0, maxZoom = 2) {
		if (!box || !svg) {
			camera = { x: size.w / 2, y: size.h / 2, zoom: 1 }
			return
		}
		const zoom = Math.min(maxZoom, Math.max(0.1, Math.min((size.w - 80 - padding * 2) / (box.w || 1), (size.h - 140 - padding * 2) / (box.h || 1))))
		camera = { zoom, x: size.w / 2 - (box.x + box.w / 2) * zoom, y: size.h / 2 - (box.y + box.h / 2) * zoom }
	}

	/** A frame the host asked to show (a link to `Drawing#Frame`): fitted once it and the view are there. */
	function showPendingFrame(): boolean {
		const name = session.pendingFrame
		// (Not before the editor's size is known: until then it's a guess.)
		if (!name || !fitted || !size.w) return false
		const el = frameNamed(shown, name)
		if (!el) return false
		session.pendingFrame = null
		frameShown = { box: boundsOf(el), at: performance.now() }
		fitBox(frameShown.box)
		return true
	}
	/**
	 * The frame last shown, and when: the saved view, restored right after (a new note), mustn't replace it,
	 * and while the editor is still settling into its size (editing in place grows it) it's fitted again.
	 */
	let frameShown: { box: Rect; at: number } | null = null
	const frameJustShown = () => !!frameShown && performance.now() - frameShown.at < 1000
	$effect(() => {
		void [session.pendingFrame, shown, size.w]
		untrack(showPendingFrame)
	})

	/** The editor has measured its size (and shown the first view): until then `size` is a guess. */
	let fitted = $state(false)
	$effect(() => {
		if (mode !== 'edit' || !root) return
		const observer = new ResizeObserver(() => {
			size = { w: root!.clientWidth, h: root!.clientHeight }
			if (!fitted && size.w > 0) {
				fitted = true
				const asked = viewOnceSized
				viewOnceSized = null
				untrack(asked ?? restoreView)
			} else if (frameJustShown() && !gesture) fitBox(frameShown!.box)
		})
		observer.observe(root)
		return () => observer.disconnect()
	})

	// ── The host's hold on the view, tools and selection (`DrawingSession.fitBox`, `setCamera`, …) ─────

	/** A view the host asked for before the editor knew its size: shown once it does, instead of the saved view. */
	let viewOnceSized: (() => void) | null = null

	/** A host's change of view, now, or once the editor knows its size (until then any fit is a guess). */
	function whenSized(change: () => void) {
		if (fitted) change()
		else viewOnceSized = change
	}

	/** A host's zoom to area: as Fit selection, but zooming in as far as the editor goes. */
	function hostFitBox(box: Rect, padding = 0) {
		whenSized(() => fitBox(box, padding, 8))
	}

	function hostSetCamera(next: { x: number; y: number; zoom: number }) {
		whenSized(() => (camera = { x: next.x, y: next.y, zoom: Math.min(8, Math.max(0.1, next.zoom)) }))
	}

	/** Picks a tool for the host, as its button would; a tool the editor doesn't offer is a mistake, reported. */
	function hostSetTool(id: string) {
		if (!toolById.has(id) || hiddenTools.includes(id)) {
			console.error(`[Oxidian] Drawing: the host asked for the tool "${id}", which this editor doesn't offer.`)
			return
		}
		pickTool(id)
	}

	function hostSelect(ids: string[]) {
		selected = selectableIds(elements, hostHides, ids)
	}

	// What the host hides while it's selected leaves the selection, so no key or menu acts on what can't be seen.
	$effect(() => {
		// (Nor anything locked: however it came to be selected, by a key, a menu, an undo or another person's lock.)
		const kept = withoutLocked(withoutHidden(selected, elements, hostHides), elements)
		if (kept !== selected) selected = kept
	})

	$effect(() => {
		if (mode !== 'edit') return
		session.fitBox = hostFitBox
		session.setCamera = hostSetCamera
		session.setTool = hostSetTool
		session.select = hostSelect
		session.relocate = hostRelocate
		session.afterHold = hostAfterHold
		session.insert = hostInsert
		session.edit = hostEdit
		session.recordStep = hostRecordStep
		session.cancelPress = cancelGesture
		return () => {
			if (session.fitBox === hostFitBox) session.fitBox = null
			if (session.setCamera === hostSetCamera) session.setCamera = null
			if (session.setTool === hostSetTool) session.setTool = null
			if (session.select === hostSelect) session.select = null
			if (session.relocate === hostRelocate) session.relocate = null
			if (session.afterHold === hostAfterHold) session.afterHold = null
			if (session.insert === hostInsert) session.insert = null
			if (session.edit === hostEdit) session.edit = null
			if (session.recordStep === hostRecordStep) session.recordStep = null
			if (session.cancelPress === cancelGesture) session.cancelPress = null
		}
	})

	/** `DrawingSession.insert`: elements added as one undoable step, each as the host has it (`created`). */
	function hostInsert(added: DrawingElement[], options?: { select?: boolean }) {
		if (!added.length) return
		if (gesture) cancelGesture()
		if (editing) finishEditing()
		if (renaming) finishRename()
		const made = added.map((el) => hostCreated(el))
		commit([...elements, ...made])
		if (options?.select) selected = new Set(made.map((el) => el.id))
	}

	/** `DrawingSession.edit`: elements changed or deleted for the host, as one undoable step. */
	function hostEdit(ids: readonly string[], change: (el: DrawingElement) => DrawingElement | null) {
		if (!ids.length || readOnly) return
		if (gesture) cancelGesture()
		if (editing) finishEditing()
		if (renaming) finishRename()
		const changed = update(elements, new Set(ids), change)
		commit(changed)
		selected = new Set(changed.flatMap((el) => (selected.has(el.id) ? [el.id] : [])))
	}

	/**
	 * `DrawingSession.relocate`: the host moved what's under the elements; they move with it, in the history too,
	 * which is kept. Not a change of the drawing, so nothing is saved.
	 * → KEY: a pan, a selection box or a pen stroke in hand holds none of the elements, so they move under it (`carryOn`). One that
	 *   changes elements is worked out from where they were as it began (`before`): the host waits for it (`hostAfterHold`).
	 */
	function hostRelocate(move: (el: DrawingElement) => DrawingElement, carryOn = false) {
		// (A drawing given a moment ago, which the effect above hasn't taken yet, is from before this move: taken after it, its elements
		// would be back where they were, and the next change would save each of them there.)
		takeGiven(session.drawing, session.file)
		if (gesture && (!carryOn || 'before' in gesture)) cancelGesture()
		const asSavedLast = elements === lastSaved.elements
		// (The undo step of a text being edited moves too, or undoing the edit would put things back where they were.)
		;({ elements, editBefore: textStep.before } = relocateHeld({ elements, editBefore: textStep.before }, history, move))
		// (What was saved last too: a change from elsewhere is told by it, and one that only the host moved isn't one.)
		lastSaved = { ...lastSaved, elements: asSavedLast ? elements : lastSaved.elements.map(move) }
	}

	/** What the host does once the gesture changing elements has ended; null: nothing. */
	let afterHold: (() => void) | null = null

	/** `DrawingSession.afterHold`. */
	function hostAfterHold(then: () => void): boolean {
		if (!gesture || !('before' in gesture)) return false
		afterHold = then
		return true
	}
	// The camera and the tool, for the host to follow (a plain copy: the host can't move the camera by it).
	$effect(() => {
		if (mode === 'edit') session.camera = { x: camera.x, y: camera.y, zoom: camera.zoom }
	})
	$effect(() => {
		if (mode === 'edit') session.activeTool = tool
	})
	$effect(() => {
		if (mode === 'edit') session.selectedIds = selected
	})

	// ── Others in the drawing (`presence.ts`), while the note is bound live ─────────────────────────

	/** Where the pointer last was over the canvas (client pixels), while bound live: the camera moving moves it in the drawing. */
	let pointerClient: { x: number; y: number } | null = null
	/** How far the move in hand has moved, snapped (`onPointerMove`): what its draft and samples carry. */
	let moveShift = { dx: 0, dy: 0 }
	/** Everyone else in the note, and where they are, as played back now (`drawing-presence.ts`). */
	let peers: Peer[] = $state.raw([])
	/** This person's presence (pointer, selection, what's in hand) and the others', while bound live. */
	let presence: DrawingPresence | null = $state.raw(null)
	/** What the host holds of its own gesture (`DrawingSession.hostDraft`), in its space; null when nothing. */
	let hostHeld: unknown = null
	$effect(() => {
		const live = session.live
		if (mode !== 'edit' || !live) return
		const own = untrack(
			() =>
				new DrawingPresence(
					live.awareness,
					{ selected: () => selected, inHand, holds, elements: () => elements, waitsFor: () => propertiesWaitOf(live) },
					(nextPeers, nextPreviews) => {
						peers = nextPeers
						// (Nothing to lay over and nothing was: the drawing isn't worked out again for it.)
						if (nextPreviews.length || previews.length) previews = nextPreviews
					},
					host.shared
				)
		)
		presence = own
		// The host's own gestures (a PDF's area being dragged, its text being marked) go through the same presence.
		session.hostDraft = {
			hold(body) {
				const had = hostHeld !== null
				hostHeld = body ?? null
				// (A new one goes at once, as a press does; one changing goes with the packets.)
				if (!had && hostHeld !== null) own.nudge()
			},
			drop(body) {
				hostHeld = null
				if (!readOnly) own.drop({ g: 'host', host: body })
			},
			cancel() {
				hostHeld = null
				own.cancel()
			}
		}
		// (Let go anywhere, and heard before whoever keeps it for itself: from then on the pointer is the bare pointer again.)
		const canvas = untrack(() => root)
		const stop = canvas && followWindow(canvas, (win) => {
			const lifted = () => (pressedElsewhere = false)
			win.addEventListener('pointerup', lifted, true)
			win.addEventListener('pointercancel', lifted, true)
			return () => {
				win.removeEventListener('pointerup', lifted, true)
				win.removeEventListener('pointercancel', lifted, true)
			}
		})
		return () => {
			stop?.()
			pressedElsewhere = false
			own.leave()
			if (presence === own) presence = null
			session.hostDraft = null
			hostHeld = null
			peers = []
			previews = []
			pointerClient = null
		}
	})
	// This person's place as bound (the others see them here), and the selection as it changes: at once.
	$effect(() => {
		const own = presence
		void selected
		untrack(() => own?.changed())
	})
	// The camera moving under a pointer held still (the wheel, a pinch): the pointer moves in the drawing.
	$effect(() => {
		void camera
		untrack(() => {
			if (presence && pointerClient) presence.point(toWorld(pointerClient.x, pointerClient.y), shiftInHand())
		})
	})
	// A text (or a frame's name) being typed: in hand from when it opens; when it closes, committed or not.
	$effect(() => {
		const id = editing ?? renaming
		const own = presence
		if (!id || !own) return
		const saved = untrack(() => lastSaved)
		untrack(() => own.nudge())
		return () =>
			untrack(() => {
				// (Nothing saved: left as it was, or a box placed and left empty. The others' preview goes at once.)
				if (lastSaved === saved) return own.cancel()
				// → GOTCHA: as saved, from `lastSaved` (a plain variable), never `elements`: a teardown sees state as it was
				//   before the writes that ended it, so `elements` here is the text before finishing (typed text gone).
				const el = lastSaved.elements.find((x) => x.id === id)
				own.drop(heldDraft('text', el ? [el] : [], el ? [] : [id]))
			})
	})

	/** The move in hand's offset, once it has moved: it rides the pointer's samples. */
	function shiftInHand(): { dx: number; dy: number } | null {
		return gesture?.kind === 'move' && gesture.moved ? moveShift : null
	}

	/**
	 * What this person has in hand and hasn't committed, as the others are shown it (`live-drafts.ts`): the gesture's
	 * elements as they are now, the stroke being drawn, the text being typed. Null when nothing (or read only).
	 */
	function inHand(): HeldDraft | null {
		if (readOnly) return null
		const g = gesture
		// (A press with a host's tool is a gesture of the editor's too: the host says what it holds.)
		if (hostHeld !== null && (!g || g.kind === 'host')) return { g: 'host', host: hostHeld }
		if (g) {
			switch (g.kind) {
				case 'move':
					if (!g.moved) return null
					// (In a host's space, as a PDF's, an offset means nothing on another device: the elements as moved.)
					return presence?.space === worldSpace || !presence ? moveDraft(g.before, g.ids, moveShift.dx, moveShift.dy) : elementsDraft('move', g.before, elements)
				case 'stroke':
					return liveStroke.length > 1 ? heldDraft('stroke', [liveStrokeElement()]) : null
				case 'resize':
				case 'rotate':
				case 'create':
				case 'path':
				case 'point':
				case 'label':
				case 'arc':
				case 'crop':
				case 'erase':
					return elementsDraft(g.kind, g.before, elements)
				default:
					return null
			}
		}
		if (editing) {
			const el = elements.find((x) => x.id === editing)
			return el ? heldDraft('text', [withTypedSize({ ...el, text: editText })]) : null
		}
		if (renaming) {
			const el = elements.find((x) => x.id === renaming)
			return el && isBox(el) ? heldDraft('rename', [{ ...el, name: renameText.trim() || el.name }]) : null
		}
		return null
	}

	/**
	 * Whether a gesture makes or changes something, by its kind: every kind is here, so a new one says it too.
	 * (A move only once it has moved: until then it's a click.)
	 */
	const gestureMakes: Record<Gesture['kind'], boolean> = {
		pan: false,
		zoom: false,
		marquee: false,
		move: true,
		arc: true,
		resize: true,
		rotate: true,
		create: true,
		path: true,
		point: true,
		label: true,
		stroke: true,
		erase: true,
		icon: true,
		host: true,
		crop: true
	}
	/**
	 * The pointer moved with a button (or a finger) down: with no gesture of the editor's, something on the host's layer may be being
	 * dragged. (Or two fingers move the view, or a palm rests there: which it is, isn't known.)
	 */
	let pressedElsewhere = false

	/**
	 * Whether this person has something in hand, though there may be nothing to show of it (`inHand`: a press that hasn't changed
	 * anything yet, too much of it to send, a tool that shows none). The pointer's way is what it makes all the same, so it
	 * goes as that and not as the bare pointer's.
	 */
	function holds(): boolean {
		if (readOnly) return false
		if (hostHeld !== null) return true
		if (gesture) return gestureMakes[gesture.kind] && (gesture.kind !== 'move' || gesture.moved)
		return pressedElsewhere
	}

	/** A press on the canvas: anything it took into hand goes to the others at once. */
	function pressed(e: PointerEvent) {
		onPointerDown(e)
		presence?.nudge()
	}

	/** The pointer moving over the canvas: sampled for the others, with the offset of a move in hand. */
	function pointerMoved(e: PointerEvent) {
		onPointerMove(e)
		sharePointer(e)
	}

	/** Shows the others where the pointer is, over the canvas or over the host's layer under it (`backgroundEl`). */
	function sharePointer(e: PointerEvent) {
		if (!presence || mode !== 'edit') return
		pointerClient = { x: e.clientX, y: e.clientY }
		pressedElsewhere = e.buttons !== 0
		presence.point(toWorld(e.clientX, e.clientY), shiftInHand())
	}

	/**
	 * The pointer left the canvas, or the host's layer: gone for the others, unless it went from one to the other. Over a
	 * PDF's words the canvas lets it through to them, and it's on the page still. So it is on the editor itself, which
	 * is what lies beside a page's words until the canvas takes the pointer again (`bareMoved`).
	 */
	function pointerLeft(e: PointerEvent) {
		const to = e.relatedTarget as Node | null
		if (svg?.contains(to) || backgroundEl?.contains(to) || (backgroundEl && to === root)) return
		pointerClient = null
		presence?.point(null)
	}

	/** The pointer moving over the editor itself, where the canvas lets it through and a host's layer has nothing to take it. */
	function bareMoved(e: PointerEvent) {
		if (backgroundEl && e.target === root) sharePointer(e)
	}

	/** The pointer going from the editor itself: to its tools or out of it, it's gone for the others. */
	function bareLeft(e: PointerEvent) {
		if (backgroundEl && e.target === root) pointerLeft(e)
	}

	/**
	 * A press ending: what it had in hand, if it was committed, goes to the others as dropped (they keep it until the
	 * change itself arrives); if nothing was committed (a line too short to keep), it's given up.
	 */
	function released(e: PointerEvent) {
		const final = presence && gesture ? inHand() : null
		const saved = lastSaved
		onPointerUp(e)
		// (A host's own gesture is dropped or given up by the host: its commits never move `lastSaved`.)
		if (!final || !presence || final.g === 'host') return
		if (lastSaved !== saved) presence.drop(final)
		else presence.cancel()
	}

	// ── The host's background (`DrawingHost.background`): a PDF's pages, under the elements ──────────

	const background = host.background ?? null
	let backgroundEl: HTMLDivElement | undefined = $state()

	// Its layer, given once, and taken back with the editor.
	$effect(() => {
		const el = backgroundEl
		if (!el || !background) return
		untrack(() => background.mount(el))
		return () => background.unmount()
	})
	// Where the camera is and how big the editor is, each time either changes, from when the editor knows its
	// size. (After the mount above: effects run in the order they're declared.)
	$effect(() => {
		if (!backgroundEl || !background || !fitted) return
		const view = { x: camera.x, y: camera.y, zoom: camera.zoom }
		const area = { width: size.w, height: size.h }
		untrack(() => background.view(view, area))
	})

	// ── The host's overlay and comments (`DrawingHost.overlay`, `.comments`): pins above everything ─────

	const overlay = host.overlay ?? null
	let overlayEl: HTMLDivElement | undefined = $state()

	// Its layer, given once, and taken back with the editor (as the background's).
	$effect(() => {
		const el = overlayEl
		if (!el || !overlay) return
		untrack(() => overlay.mount(el))
		return () => overlay.unmount()
	})

	/** The comment pins, placed on what's drawn now (live through a drag): `comment-pins.ts`. */
	const placedPins = $derived.by(() => {
		if (!host.comments) return []
		// (A pin on a routed line is placed along its route, known once routes are worked out.)
		void routes
		return placePins(elements, shownById)
	})
	// The pins and the camera, each time either changes, from when the editor knows its size.
	$effect(() => {
		const comments = host.comments
		if (!comments || mode !== 'edit' || !fitted) return
		const pins = placedPins
		const view = { x: camera.x, y: camera.y, zoom: camera.zoom }
		untrack(() => comments.view(pins, view))
	})

	/** A point in the overlay (pixels from the canvas's top-left), in the drawing. */
	const overlayToWorld = (p: Point): Point => ({ x: (p.x - camera.x) / camera.zoom, y: (p.y - camera.y) / camera.zoom })

	/** What the host's comments change pins with: each change one undo step, as any other edit. */
	const pinEditing: PinEditing = {
		spotAt: (screenPoint, canvas) => pinSpotAt(shown, overlayToWorld(screenPoint), canvas),
		add(pin) {
			// (Its element deleted while the first message was typed: on the canvas where it was.)
			const kept = !pin.on || elements.some((el) => el.id === pin.on!.id) ? pin : movedPin(pin, { x: pin.x, y: pin.y })
			commit([...elements, hostCreated(kept)])
		},
		move(thread, spot: PinSpot) {
			if (!elements.some((el) => isComment(el) && el.thread === thread)) return
			commit(elements.map((el) => (isComment(el) && el.thread === thread ? movedPin(el, spot) : el)))
		},
		remove(thread) {
			if (!elements.some((el) => isComment(el) && el.thread === thread)) return
			commit(elements.filter((el) => !(isComment(el) && el.thread === thread)))
		}
	}
	$effect(() => {
		if (mode !== 'edit' || !host.comments) return
		session.pins = pinEditing
		return () => {
			if (session.pins === pinEditing) session.pins = null
		}
	})

	const gridSize = $derived(session.options.gridSize)
	const snapping = (e: { altKey: boolean }) => session.options.grid && !e.altKey
	const snapPoint = (p: Point, e: { altKey: boolean }): Point => (snapping(e) ? { x: snap(p.x, gridSize), y: snap(p.y, gridSize) } : p)

	// ── Pointers ───────────────────────────────────────────────────────────────

	type Gesture =
		/** `tap`: a finger's press that is a tap until it moves (`DrawingHost.fingerPans`), where it was pressed (world). */
		| { kind: 'pan'; start: Point; camera: { x: number; y: number }; tap?: { at: Point; moved: boolean } }
		| { kind: 'zoom'; anchor: Point }
		/**
		 * `snaps`: to other shapes and the grid (not ideas their map places); `edit`: an idea, edited if it was just clicked;
		 * `shift`: pressed with Shift, what's selected once it's known to be a click or a drag (`shift-axis.ts`).
		 */
		| { kind: 'move'; start: Point; before: DrawingElement[]; ids: Set<string>; moved: boolean; snaps: boolean; edit: string | null; cycle: { at: Point; before: Set<string> } | null; shift: { clicked: Set<string>; dragged: Set<string> } | null }
		| { kind: 'marquee'; start: Point; add: boolean; lasso: boolean }
		| { kind: 'arc'; before: DrawingElement[]; base: BoxElement; which: 'from' | 'to' }
		| { kind: 'resize'; handle: Handle; before: DrawingElement[]; box: Rect & { angle?: number }; ids: string[]; grab: Point }
		| { kind: 'rotate'; before: DrawingElement[]; ids: string[]; center: Point; start: number; box: Rect; angle: number }
		| { kind: 'create'; before: DrawingElement[]; id: string; start: Point }
		| { kind: 'path'; before: DrawingElement[]; id: string; start: Point }
		| { kind: 'point'; before: DrawingElement[]; id: string; index: number; start: Point }
		| { kind: 'label'; before: DrawingElement[]; id: string }
		| { kind: 'stroke'; pointerId: number }
		| { kind: 'erase'; before: DrawingElement[]; changed: boolean; last?: Point }
		| { kind: 'icon'; start: Point; icon: string }
		/** A press with a host's tool: its own `move` and `up` follow it. */
		| { kind: 'host'; tool: HostTool }
		| { kind: 'crop'; before: DrawingElement[]; base: BoxElement; handle: CropHandle; from: Point; start: Rect; whole: Rect }

	/** The gesture in progress. `passed`: what changed elsewhere of the elements it holds, since it began: not shown until it ends (`heldByGesture`, `endHold`). */
	let gesture: (Gesture & { passed?: Set<string> }) | null = null
	/** The line Shift keeps the drag in hand to (`shared/axis-lock.ts`), and a point on it (world), for the dashed guide; null while it's free. */
	let axis: { ray: Ray; through: Point } | null = $state.raw(null)
	/** The last move of the pointer pressing now, for Shift pressed or let go with the pointer still (`shiftChanged`). */
	let lastMove: PointerEvent | null = null
	/** The last press was a finger: the selection's grab areas are bigger. */
	let coarse = $state(false)
	/** How far a press moves before it's a drag (screen pixels): a finger wobbles more than a mouse, and a tap on a link shouldn't become a tiny move. */
	const dragReach = () => (coarse ? 8 : 3)
	const pointers = new Map<number, { x: number; y: number; type: string }>()
	let pinch: { distance: number; mid: Point; camera: { x: number; y: number; zoom: number } } | null = null

	function cancelGesture() {
		// (A press on a link that turned into something else, a long-press menu or a pinch, isn't a click on it.)
		pressedLink = null
		if (gesture?.kind === 'zoom') releaseZoomCursor()
		if (gesture && 'before' in gesture) elements = gesture.before
		endHold()
		const hostPress = gesture?.kind === 'host' ? gesture.tool : null
		// (What it had in hand, the others are shown no more; a host's tool gives up its own, `cancel` below.)
		if (gesture && gesture.kind !== 'host') presence?.cancel()
		gesture = null
		liveStroke = []
		liveShape = null
		heldShape = null
		stopHold()
		marquee = null
		lasso = null
		attachMark = null
		guides = []
		axis = null
		turning = null
		iconDraft = null
		mindHeld = new Set()
		mindDrop = null
		// (Last, with the gesture gone: a host starting something from it isn't cancelled along with it.)
		hostPress?.cancel?.()
	}

	/**
	 * A line's point kept to one of the eight lines out of `from` while Shift is held, and on the grid along it; as the
	 * pointer has it otherwise (null: the caller snaps it as ever).
	 * @param pressed - where the drag began when that is `from` too: nothing is kept to a line within a click's reach of it
	 */
	function pointOnAxis(from: Point, world: Point, e: PointerEvent, pressed?: Point): Point | null {
		const travelled = !pressed || Math.hypot(world.x - pressed.x, world.y - pressed.y) * camera.zoom >= dragReach()
		const { at, ray } = keepToRay(from, world, e.shiftKey && (travelled || !!axis), axis?.ray ?? null, camera.zoom)
		axis = ray && { ray, through: from }
		return ray && gridAlong(at, ray, snapping(e) ? gridSize : 0)
	}

	/** Shift pressed or let go during a drag, the pointer still: the drag answers at once, as if the pointer had moved. */
	function shiftChanged(e: KeyboardEvent) {
		if (e.key !== 'Shift' || !lastMove || !gesture || !['move', 'path', 'point'].includes(gesture.kind)) return
		if (lastMove.shiftKey === e.shiftKey) return
		const { pointerId, pointerType, clientX, clientY, altKey, ctrlKey, metaKey } = lastMove
		onPointerMove(new PointerEvent('pointermove', { pointerId, pointerType, clientX, clientY, altKey, ctrlKey, metaKey, shiftKey: e.shiftKey }))
	}
	// (On the window, before anything stops the key: Shift alone is nobody's shortcut.)
	$effect(() => {
		if (!root) return
		return followWindow(root, (win) => {
			win.addEventListener('keydown', shiftChanged, true)
			win.addEventListener('keyup', shiftChanged, true)
			return () => {
				win.removeEventListener('keydown', shiftChanged, true)
				win.removeEventListener('keyup', shiftChanged, true)
			}
		})
	})

	/** Several shapes turning together: their box turns with them until the drag ends. */
	let turning: { box: Rect; angle: number } | null = $state(null)

	/** The direction from `from` to `to`, in degrees. */
	const angleTo = (from: Point, to: Point) => (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI



	// The cursor stays put while zooming by dragging (Pointer Lock, as Uidini does in a browser); if that's
	// refused, the cursor moves and the zoom works the same.
	function lockZoomCursor() {
		try {
			;(svg?.requestPointerLock() as Promise<void> | undefined)?.catch?.(() => {})
		} catch {
			// Refused: the cursor moves, the zoom works the same.
		}
	}
	function releaseZoomCursor() {
		if (svg && svg.ownerDocument.pointerLockElement === svg) svg.ownerDocument.exitPointerLock()
	}
	// The lock arrives a moment after it's asked for: if the drag already ended (a quick Alt + middle
	// click), it's let go at once, as Uidini does, so the cursor is never left stuck.
	$effect(() => {
		const doc = svg?.ownerDocument
		if (!doc) return
		const onLockChange = () => {
			if (doc.pointerLockElement === svg && gesture?.kind !== 'zoom') doc.exitPointerLock()
		}
		doc.addEventListener('pointerlockchange', onLockChange)
		return () => doc.removeEventListener('pointerlockchange', onLockChange)
	})

	function startPinch() {
		const [a, b] = [...pointers.values()]
		const r = svg!.getBoundingClientRect()
		pinch = {
			distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
			mid: { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top },
			camera: { ...camera }
		}
	}

	/**
	 * Whether a press with Select is on what answers it itself (`finger-pan.ts`): an element selected, the
	 * selection's handles, an image being cropped, a task's box, an idea's buttons.
	 */
	function pressedOnOwn(e: PointerEvent, world: Point): boolean {
		if (cropping || (e.target as Element).closest?.('[data-handle], input.task-list-item-checkbox, [data-mind-fold], [data-mind-add]')) return true
		const hit = pickAt(world, 6 / camera.zoom)
		return !!hit && selected.has(hit.id)
	}

	/**
	 * A finger's tap where it would have panned (`DrawingHost.fingerPans`): a link in drawn text is followed, else
	 * what a click there selects is selected (nothing over nothing).
	 */
	function tapped(at: Point, link: PressedLink | null, e: PointerEvent) {
		if (link && isClickOn(link, e)) {
			followLink(link, e)
			return
		}
		const hit = pickAt(at, 6 / camera.zoom)
		selected = hit ? selectionFor(elements, hit) : new Set()
	}

	/** Whether a press zooms by dragging: Alt and a mouse's middle button, about the press point, as in Uidini. */
	const zoomsByDrag = (e: PointerEvent) => e.button === 1 && e.altKey && e.pointerType === 'mouse'

	function onPointerDown(e: PointerEvent) {
		// Pens report their eraser end as button 5; other buttons beyond the middle one are left alone.
		if (mode !== 'edit' || (e.button > 1 && e.pointerType !== 'pen')) return
		// A host's tool passing presses through to the background gets none here (the canvas lets them by), and
		// none is captured or stopped, which would end the background's text selection before it starts. Alt and
		// the middle button still zoom: a host hands the canvas those presses while Alt is held (a PDF's
		// `text-hover.ts`).
		if (hostTool?.passThrough && !zoomsByDrag(e)) return
		// (An entered chart keeps its own presses: one reaching the canvas was outside it, which leaves it.)
		enteredChart = null
		// (Text selected in an embed's note stays selected otherwise, and Ctrl+C would copy it, not the shapes.)
		if (selectionInEmbed()) root?.ownerDocument.getSelection()?.removeAllRanges()
		if (editing) finishEditing()
		root?.focus({ preventScroll: true })
		const role = palm.down(e.pointerId, e.pointerType)
		if (role === 'ignore') return
		coarse = e.pointerType === 'touch'
		lastMove = null
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType })
		try {
			svg!.setPointerCapture(e.pointerId)
		} catch {
			// The pointer is already gone (or the event was made up by a script); nothing to capture.
		}

		// Two fingers: pinch to zoom and pan, dropping what the first finger started.
		const touches = [...pointers.values()].filter((p) => p.type === 'touch')
		if (touches.length === 2 && pointers.size === 2) {
			cancelGesture()
			startPinch()
			return
		}
		if (pointers.size > 1) return

		const world = toWorld(e.clientX, e.clientY)
		// Alt + middle-drag zooms about the press point, as in Uidini; the middle button alone pans.
		if (zoomsByDrag(e)) {
			e.preventDefault()
			const r = svg!.getBoundingClientRect()
			gesture = { kind: 'zoom', anchor: { x: e.clientX - r.left, y: e.clientY - r.top } }
			lockZoomCursor()
			return
		}
		const pans = pressPan({ pointerType: e.pointerType, button: e.button, tool, role, hostTool: !!hostTool, fingerPans: !!host.fingerPans, onOwn: () => pressedOnOwn(e, world) })
		if (pans) {
			gesture = { kind: 'pan', start: { x: e.clientX, y: e.clientY }, camera: { x: camera.x, y: camera.y } }
			if (pans === 'tap-or-pan') {
				gesture.tap = { at: world, moved: false }
				// (A link in drawn text is followed if the finger lets go there, `onPointerUp`.)
				pressedLink = linkAt(e.target as Element, e)
			}
			return
		}
		e.preventDefault()
		const tolerance = 6 / camera.zoom

		// Read only: a press selects, or draws a marquee, and nothing more.
		if (readOnly) {
			if (tool === 'select') pressToLook(e, world, tolerance)
			return
		}

		// A pen's eraser end (or eraser button) erases, whatever the tool.
		if (e.pointerType === 'pen' && (e.buttons & 32) !== 0) {
			gesture = { kind: 'erase', before: elements, changed: false }
			eraseAt(world)
			return
		}

		// A host's tool handles its own presses.
		if (hostTool) {
			gesture = { kind: 'host', tool: hostTool }
			hostTool.down?.(world, e)
			return
		}

		switch (tool) {
			case 'comment': {
				// A new thread on what's under the press (Alt: on the canvas); nothing is written until its first
				// message is sent. The host puts the tool back to Select (`DrawingCommentHost.place`).
				if (e.button !== 0 || !host.comments) return
				const r = svg!.getBoundingClientRect()
				host.comments.place(pinSpotAt(shown, world, e.altKey), { x: e.clientX - r.left, y: e.clientY - r.top })
				return
			}
			case 'icon': {
				// (Right-click picks another icon: `onContextMenu`.)
				if (e.button !== 0) return
				if (!placingIcon) {
					void chooseIcon()
					return
				}
				gesture = { kind: 'icon', start: snapPoint(world, e), icon: placingIcon }
				return
			}
			case 'select': {
				const target = e.target as Element
				// Cropping an image: its crop box's sides, corners and inside; a press anywhere else ends the crop.
				if (cropping) {
					const cropHandle = target.closest('[data-crop]')?.getAttribute('data-crop') as CropHandle | null
					const base = cropHandle && e.button === 0 ? elements.find((x) => x.id === cropping!.id) : undefined
					if (base && isImage(base)) {
						const from = rotate(world, center(base), -(base.angle ?? 0))
						gesture = { kind: 'crop', before: elements, base, handle: cropHandle!, from, start: { x: base.x, y: base.y, w: base.w, h: base.h }, whole: wholePictureRect(base) }
						return
					}
					endCrop()
				}
				// A task's checkbox in a text: ticks it, rather than selecting or moving.
				const box = target.closest('input.task-list-item-checkbox')
				if (box && e.button === 0) {
					tickTask(box as HTMLInputElement)
					return
				}
				// An idea's fold button: collapses what branches from it, or shows it again.
				const fold = target.closest('[data-mind-fold]')?.getAttribute('data-mind-fold')
				if (fold && e.button === 0) {
					toggleFold(fold)
					return
				}
				// A selected idea's "+": a new idea branching from it (on that side of the root), or beside it.
				const add = target.closest('[data-mind-add]')?.getAttribute('data-mind-add')
				if (add && singleIdea && e.button === 0) {
					const idea = singleIdea
					const parent = mindOf(idea)?.parent
					if ((add === 'before' || add === 'after') && parent) addIdeaTo(parent, { [add]: idea.id })
					else {
						const side = add.slice('child:'.length)
						addIdeaTo(idea.id, { side: side === 'left' || side === 'right' ? side : undefined })
					}
					return
				}
				// A link in drawn text: followed if this press ends as a click (`onPointerUp`); a drag still moves its shape.
				// (Not with Shift: that adds the text to the selection.)
				pressedLink = e.button === 0 && !e.shiftKey ? linkAt(target, e) : null
				const handle = target.closest('[data-handle]')?.getAttribute('data-handle')
				if (handle?.startsWith('rotate') && selectionBox && 'box' in selectionBox && selectionBox.box) {
					const ids = [...selected]
					const c = center(selectionBox.box)
					gesture = { kind: 'rotate', before: elements, ids, center: c, start: angleTo(c, world), box: selectionBox.box, angle: selectionBox.angle }
					return
				}
				if ((handle === 'arc-from' || handle === 'arc-to') && single && isArc(single)) {
					gesture = { kind: 'arc', before: elements, base: single as BoxElement, which: handle === 'arc-from' ? 'from' : 'to' }
					return
				}
				if (handle?.startsWith('point-')) {
					const id = [...selected][0]
					gesture = { kind: 'point', before: elements, id, index: Number(handle.slice(6)), start: world }
					return
				}
				const hit = pickAt(world, tolerance)
				// On a selected stroke, or a shape too thin to have room inside its grab areas: that's a move.
				// (On a short shape the top and bottom bands would cover it all, on a narrow one the sides; the
				// other zones still resize.)
				const thin = (side: number) => side * camera.zoom < 3 * grabSize()
				const moveInstead =
					!!hit && selected.has(hit.id) && (isStroke(hit) || (thin(hit.h) && (handle === 'n' || handle === 's')) || (thin(hit.w) && (handle === 'e' || handle === 'w')))
				if (handle && !moveInstead) {
					const ids = [...selected]
					const single = ids.length === 1 ? shownById.get(ids[0]) : undefined
					const box: Rect & { angle?: number } = single ? { x: single.x, y: single.y, w: single.w, h: single.h, angle: single.angle } : unionOf(ids.map((id) => boundsOf(shownById.get(id)!)))!
					const h = handle as Handle
					// How far from the edge it was grabbed, in the box's own (unturned) frame.
					const q = rotate(world, center(box), -(box.angle ?? 0))
					const edge = { x: h.includes('w') ? box.x : h.includes('e') ? box.x + box.w : q.x, y: h.includes('n') ? box.y : h.includes('s') ? box.y + box.h : q.y }
					gesture = { kind: 'resize', handle: h, before: elements, box, ids, grab: { x: q.x - edge.x, y: q.y - edge.y } }
					return
				}
				// On the label of the line already selected: that moves the label along the line.
				if (hit && isPath(hit) && !e.shiftKey && selected.size === 1 && selected.has(hit.id) && lineLabelAt(world)?.id === hit.id) {
					gesture = { kind: 'label', before: elements, id: hit.id }
					return
				}
				// (What was selected before this press: an Alt-click cycles from there, `onPointerUp`.)
				const selectedBefore = selected
				if (hit) {
					const group = selectionFor(elements, hit)
					const wasSelected = selected.size === 1 && selected.has(hit.id)
					const onText = (e.ctrlKey || e.metaKey) && !!hit.text
					// (With Shift, a click changes the selection and a drag keeps to a line: which it is, the release or the drag says.)
					const shift = e.shiftKey ? { clicked: shiftClicked(selected, group), dragged: shiftDragged(selected, group, hit.id) } : null
					if (shift && onText) selected = shift.clicked
					else if (!shift && !selected.has(hit.id)) selected = group
					if (onText) return
					const ids = movingIds(elements, shift?.dragged ?? selected)
					// Ideas their map lays out go where it puts them: dragging them snaps to nothing.
					const trees = mindTrees(elements)
					const placed = [...ids].some((id) => {
						const tree = treeOf(trees, id)
						return !!tree && tree.look.layout !== 'free'
					})
					// A click (no drag) on an idea, it alone selected, puts the cursor in its text there. A tap (finger
					// or pen) only on an idea already selected, so tapping around a map doesn't keep opening the keyboard.
					const tapped = e.pointerType === 'mouse' || wasSelected
					const edit = mindOf(hit) && tapped && !e.shiftKey && selected.size === 1 && selected.has(hit.id) ? hit.id : null
					// (Alt-click, released without moving, picks what's stacked under the pointer: `onPointerUp`. Alt-drag
					// still moves, without snapping.)
					const cycle = e.altKey && !e.shiftKey ? { at: world, before: selectedBefore } : null
					gesture = { kind: 'move', start: world, before: elements, ids, moved: false, snaps: !placed, edit, cycle, shift }
					mindHeld = ids
				} else {
					if (!e.shiftKey) selected = new Set()
					// (Ctrl/Cmd: a lasso, any shape, instead of a box.)
					const byLasso = e.ctrlKey || e.metaKey
					gesture = { kind: 'marquee', start: world, add: e.shiftKey, lasso: byLasso }
					if (byLasso) lasso = [world]
				}
				return
			}
			case 'sticky': {
				// A click places a note there and starts its text; the tool goes back to Select.
				if (e.button !== 0) return
				const at = snapPoint(world, e)
				const note = hostCreated(newSticky(newId(), at.x, at.y))
				commit([...elements, note])
				selected = new Set([note.id])
				tool = 'select'
				startEditing(note.id)
				return
			}
			case 'bucket': {
				// The fill chosen in the style bar (none, too: that takes a fill away), given to the shape clicked.
				if (e.button !== 0) return
				const hit = pickAt(world, tolerance)
				if (!hit || !takesFill(hit)) return
				const fill = style.fill
				commit(update(elements, new Set([hit.id]), (el) => ({ ...el, fill })))
				return
			}
			case 'rectangle':
			case 'ellipse':
			case 'diamond':
			case 'frame': {
				const start = snapPoint(world, e)
				const el: BoxElement = hostCreated({
					id: newId(),
					type: tool,
					x: start.x,
					y: start.y,
					w: 0,
					h: 0,
					...(tool === 'frame' ? { name: nextFrameName() } : { stroke: style.stroke, fill: style.fill, strokeWidth: style.strokeWidth }),
					...(tool !== 'frame' && style.strokeStyle !== 'solid' ? { strokeStyle: style.strokeStyle, ...(style.flow ? { flow: style.flow } : {}) } : {}),
					...(tool !== 'frame' && style.strokeEdges !== 'round' ? { strokeEdges: style.strokeEdges } : {}),
					...(tool === 'rectangle' ? { radius: 6 } : {})
				})
				gesture = { kind: 'create', before: elements, id: el.id, start }
				elements = tool === 'frame' ? [el, ...elements] : [...elements, el]
				return
			}
			case 'chart': {
				const start = snapPoint(world, e)
				// (A click, without a drag, gets the default size on release.)
				const el: ChartElement = hostCreated({ id: newId(), type: 'chart', x: start.x, y: start.y, w: 0, h: 0, chart: defaultChart() })
				gesture = { kind: 'create', before: elements, id: el.id, start }
				elements = [...elements, el]
				return
			}
			case 'plot': {
				const start = snapPoint(world, e)
				// (A click, without a drag, gets a chart's default size on release.)
				const el: PlotElement = hostCreated({ id: newId(), type: 'plot', x: start.x, y: start.y, w: 0, h: 0, plot: defaultPlotSource })
				gesture = { kind: 'create', before: elements, id: el.id, start }
				elements = [...elements, el]
				return
			}
			case 'line':
			case 'arrow': {
				const target = attachableAt(withTargets(shown), world, '', tolerance)
				const start = target ? world : snapPoint(world, e)
				const el: PathElement = hostCreated({
					id: newId(),
					type: tool,
					x: start.x,
					y: start.y,
					w: 0,
					h: 0,
					points: [
						[0, 0],
						[0, 0]
					],
					// (The last line's or arrow's look: `line-memory.ts`.)
					...(lineLooks()[tool] ?? defaultLineLook(tool)),
					...(target ? { start: attachmentAt(target, world, attachSnap()) } : {})
				})
				gesture = { kind: 'path', before: elements, id: el.id, start }
				elements = [...elements, el]
				return
			}
			case 'mindmap': {
				if (e.button !== 0) return
				const hit = pickAt(world, tolerance)
				// On an idea: a new idea from it. On a shape: a map starting from it. Elsewhere: a new map.
				if (hit && mindOf(hit)) {
					addIdeaTo(hit.id)
					return
				}
				if (hit && canBeIdea(hit)) {
					const started = startMap(elements, hit.id, measureIdea, session.options.mapDefaults)
					if (started) commit(started)
					selected = new Set([hit.id])
					tool = 'select'
					return
				}
				const rootIdea = hostCreated(newRoot(newId(), snapPoint(world, e), measureIdea, style.stroke, session.options.mapDefaults))
				remember()
				elements = [...elements, rootIdea]
				startEditing(rootIdea.id, true)
				return
			}
			case 'table': {
				const at = snapPoint(world, e)
				const el: BoxElement = hostCreated({ id: newId(), type: 'text', x: at.x, y: at.y, w: 320, h: style.fontSize * 4.5, text: tableTemplate, fontSize: style.fontSize, stroke: style.textColor })
				remember()
				elements = [...elements, el]
				startEditing(el.id, true)
				return
			}
			case 'text': {
				const hit = pickAt(world, tolerance)
				if (hit && (hit.type === 'text' || (isBox(hit) && !isImage(hit) && !isIcon(hit) && !isGraph(hit) && !isEmbed(hit) && !isPdfPart(hit) && !isPiece(hit)))) {
					startEditing(hit.id, false, e)
					return
				}
				if (hit && isPath(hit)) {
					labelLine(hit, world, e)
					return
				}
				placeText(snapPoint(world, e))
				return
			}
			case 'pen':
			case 'highlighter': {
				const pressure = pressureOf(e)
				livePressure = pressure !== null
				livePixel = 1 / camera.zoom
				liveStroke = [[world.x, world.y, pressure ?? 0.5]]
				liveTimes = [e.timeStamp]
				liveId = newId()
				liveShape = null
				heldShape = null
				armHold(e.clientX, e.clientY)
				gesture = { kind: 'stroke', pointerId: e.pointerId }
				return
			}
			case 'eraser': {
				gesture = { kind: 'erase', before: elements, changed: false }
				eraseAt(world)
				return
			}
		}
	}

	/**
	 * A press with Select while read-only: selects what's under it (with its group; Shift adds or takes away)
	 * or starts a marquee over nothing. No handle, box, idea or task answers it, and nothing moves: a link in
	 * a text is followed when the press ends as a click (`onPointerUp`), as a drag never starts.
	 */
	function pressToLook(e: PointerEvent, world: Point, tolerance: number) {
		pressedLink = e.button === 0 && !e.shiftKey ? linkAt(e.target as Element, e) : null
		const hit = pickAt(world, tolerance)
		if (!hit) {
			if (!e.shiftKey) selected = new Set()
			gesture = { kind: 'marquee', start: world, add: e.shiftKey, lasso: false }
			return
		}
		const group = selectionFor(elements, hit)
		if (e.shiftKey) selected = shiftClicked(selected, group)
		else if (!selected.has(hit.id)) selected = group
	}

	function onPointerMove(e: PointerEvent) {
		if (mode !== 'edit') return
		trackEraser(e)
		if (tool === 'icon' && placingIcon && e.pointerType !== 'touch') iconHover = snapPoint(toWorld(e.clientX, e.clientY), e)
		const pointer = pointers.get(e.pointerId)
		if (!pointer) return
		pointer.x = e.clientX
		pointer.y = e.clientY

		if (pinch && pointers.size === 2) {
			const [a, b] = [...pointers.values()]
			const r = svg!.getBoundingClientRect()
			const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1
			const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top }
			const zoom = Math.min(8, Math.max(0.1, (pinch.camera.zoom * distance) / pinch.distance))
			const k = zoom / pinch.camera.zoom
			camera = { zoom, x: mid.x - (pinch.mid.x - pinch.camera.x) * k, y: mid.y - (pinch.mid.y - pinch.camera.y) * k }
			return
		}
		if (!gesture) return
		lastMove = e
		const world = toWorld(e.clientX, e.clientY)

		switch (gesture.kind) {
			case 'zoom': {
				// The move projected onto the up-right / down-left diagonal: up and right zoom in, down and left
				// out; straight up, down or sideways at 1/√2 the speed. `movement` is the real motion, also
				// while the cursor is held still.
				const proj = (e.movementX - e.movementY) / Math.SQRT2
				if (proj) zoomAt(gesture.anchor, Math.exp(proj * zoomDragSensitivity))
				return
			}
			case 'pan':
				// (A finger's press that may still be a tap pans once it's gone past a tap's reach, from there, as a
				// phone's pages start to scroll.)
				if (gesture.tap && !gesture.tap.moved) {
					if (Math.hypot(e.clientX - gesture.start.x, e.clientY - gesture.start.y) < tapReach) return
					gesture.tap.moved = true
					gesture.start = { x: e.clientX, y: e.clientY }
					gesture.camera = { x: camera.x, y: camera.y }
				}
				camera = { ...camera, x: gesture.camera.x + e.clientX - gesture.start.x, y: gesture.camera.y + e.clientY - gesture.start.y }
				return
			case 'move': {
				const start = gesture.start
				if (!gesture.moved && Math.hypot(world.x - start.x, world.y - start.y) * camera.zoom < dragReach()) return
				if (!gesture.moved && gesture.shift) selected = gesture.shift.dragged
				gesture.moved = true
				// (Shapes only, both moving and lined up with: `moveSnapping`.)
				const { moving, others } = moveSnapping(gesture.before, gesture.ids)
				const box = boundsOfAll(moving)
				const { at, ray } = keepToRay(start, world, e.shiftKey, axis?.ray ?? null, camera.zoom)
				// (The guide runs through the middle of what moves, which stays on it.)
				axis = ray && { ray, through: box ? center(box) : start }
				const snaps = !e.altKey && gesture.snaps ? { others, reach: 6 / camera.zoom, grid: session.options.grid ? gridSize : 0 } : null
				const placed = placeMove({ dx: at.x - start.x, dy: at.y - start.y }, ray, box, snaps)
				const { dx, dy } = placed
				guides = placed.guides
				moveShift = { dx, dy }
				const before = gesture.before
				const moved = moveBy(before, gesture.ids, dx, dy)
				elements = moved.map((el, i) => (gesture!.kind === 'move' && gesture!.ids.has(el.id) ? keepBound(before[i], el) : el))
				// (Alt places it where it is, joining nothing: as it turns snapping off.)
				mindDrop = e.altKey ? null : ideaUnder(world, gesture.ids, gesture.before)
				return
			}
			case 'marquee':
				if (gesture.lasso) lasso = simplifyLasso([...(lasso ?? [gesture.start]), world], 3 / camera.zoom)
				else marquee = rectFrom(gesture.start, world)
				return
			case 'icon': {
				// (A few pixels' wobble is still a click.)
				const end = snapPoint(world, e)
				const square = squareFrom(gesture.start, end)
				iconDraft = square.w * camera.zoom < 4 ? null : square
				return
			}
			case 'create': {
				let end = snapPoint(world, e)
				let r = rectFrom(gesture.start, end)
				if (e.shiftKey) {
					const side = Math.max(r.w, r.h)
					end = { x: gesture.start.x + Math.sign(end.x - gesture.start.x || 1) * side, y: gesture.start.y + Math.sign(end.y - gesture.start.y || 1) * side }
					r = rectFrom(gesture.start, end)
				}
				const id = gesture.id
				elements = elements.map((el) => (el.id === id ? { ...el, ...r } : el))
				return
			}
			case 'path': {
				const id = gesture.id
				const el = elements.find((x) => x.id === id) as PathElement
				const target = attachableAt(withTargets(shown), world, id, 8 / camera.zoom)
				// (Held at a place on a shape or line, the line starts there rather than where it was pressed.)
				const from = el.start?.at || el.start?.along !== undefined ? absolutePoints(el)[0] : gesture.start
				if (target) axis = null
				const end = target ? world : (pointOnAxis(from, world, e) ?? snapPoint(world, e))
				let next: PathElement = withPoints(el, [gesture.start, end])
				next = target ? { ...next, end: attachmentAt(target, world, attachSnap()) } : { ...next, end: undefined }
				elements = reroute(elements.map((x) => (x.id === id ? clean(next) : x)))
				attachMark = markOf(elements.find((x) => x.id === id), 'end')
				return
			}
			case 'label': {
				const id = gesture.id
				const el = shownById.get(id)
				if (!el || !isPath(el)) return
				const at = Math.round(nearestAlong(lineOf(el), world) * 1000) / 1000
				elements = gesture.before.map((x) => (x.id === id ? { ...x, labelAt: at } : x))
				return
			}
			case 'point': {
				const id = gesture.id
				const index = gesture.index
				const el = gesture.before.find((x) => x.id === id) as PathElement
				const points = absolutePoints(el)
				// (A closed line's first and last points are corners like any other: they never attach.)
				const isEnd = !el.closed && (index === 0 || index === points.length - 1)
				const target = isEnd ? attachableAt(withTargets(shown), world, id, 8 / camera.zoom) : null
				// With Shift, an end keeps to the lines out of the point before it, a bend to those out of where it was.
				const neighbour = isEnd ? points[index === 0 ? 1 : index - 1] : null
				const was = index === -1 ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 } : points[index]
				if (target) axis = null
				const place = target ? world : (pointOnAxis(neighbour ?? was, world, e, neighbour ? undefined : gesture.start) ?? snapPoint(world, e))
				// The middle handle of a straight line adds a bend there.
				if (index === -1) points.splice(1, 0, place)
				else points[index] = place
				let next: PathElement = withPoints(el, points)
				if (index === 0 && !el.closed) next = target ? { ...next, start: attachmentAt(target, world, attachSnap()) } : { ...next, start: undefined }
				if (index > 0 && index === points.length - 1 && !el.closed) next = target ? { ...next, end: attachmentAt(target, world, attachSnap()) } : { ...next, end: undefined }
				elements = reroute(gesture.before.map((x) => (x.id === id ? clean(next) : x)))
				attachMark = isEnd ? markOf(elements.find((x) => x.id === id), index === 0 ? 'start' : 'end') : null
				return
			}
			case 'arc': {
				// One end of the slice follows the pointer round the ellipse; 15° steps with Shift or the grid, Alt free.
				const g = gesture
				const step = e.altKey ? 0 : e.shiftKey || session.options.grid ? 15 : 1
				const next = withArcEnd(g.base, g.which, arcAngleAt(g.base, world), step)
				elements = reroute(g.before.map((el) => (el.id === g.base.id ? next : el)))
				return
			}
			case 'crop': {
				const g = gesture
				const at = rotate(world, center(g.base), -(g.base.angle ?? 0))
				const shown = croppedTo(g.base, dragCrop(g.start, g.handle, g.from, at, g.whole))
				elements = reroute(g.before.map((el) => (el.id === g.base.id ? shown : el)))
				return
			}
			case 'resize': {
				const g = gesture
				const c = center(g.box)
				const q = rotate(world, c, -(g.box.angle ?? 0))
				const at = rotate({ x: q.x - g.grab.x, y: q.y - g.grab.y }, c, g.box.angle ?? 0)
				// (Pictures, icons and moved parts of a page keep their shape; Shift lets them stretch.)
				const pictures = g.ids.every((id) => {
					const type = shownById.get(id)?.type
					return type === 'image' || type === 'icon' || type === 'piece'
				})
				const box = resizeBox(g.box, g.handle, at, pictures ? !e.shiftKey : e.shiftKey)
				const target = snapping(e) && !g.box.angle ? snapRect(box, g.handle) : box
				const ids = new Set(g.ids)
				const scaleX = g.box.w ? target.w / g.box.w : 1
				const scaleY = g.box.h ? target.h / g.box.h : 1
				elements = reroute(
					g.before.map((el) => {
						if (!ids.has(el.id)) return el
						if (g.ids.length === 1) return keepBound(el, fitTo(el, target))
						// Several: each scales within the group's box.
						if (!el.angle) {
							const r = { x: target.x + (el.x - g.box.x) * scaleX, y: target.y + (el.y - g.box.y) * scaleY, w: el.w * scaleX, h: el.h * scaleY }
							return keepBound(el, fitTo(el, r))
						}
						// Turned: its centre moves with the box, and its sides stretch by how much the box stretches along them.
						const a = (el.angle * Math.PI) / 180
						const along = Math.hypot(Math.cos(a) * scaleX, Math.sin(a) * scaleY)
						const across = Math.hypot(Math.sin(a) * scaleX, Math.cos(a) * scaleY)
						const mid = center(el)
						const nc = { x: target.x + (mid.x - g.box.x) * scaleX, y: target.y + (mid.y - g.box.y) * scaleY }
						const w = el.w * along
						const hh = el.h * across
						return keepBound(el, fitTo(el, { x: nc.x - w / 2, y: nc.y - hh / 2, w, h: hh }))
					})
						// (A text sized to its text gets a fixed width once its width is dragged: it wraps in it then.)
						.map((el, i) => fixedByResize(g.before[i], el))
				)
				return
			}
			case 'rotate': {
				const g = gesture
				const snapTurn = e.shiftKey || snapping(e)
				let delta = angleTo(g.center, world) - g.start
				// One shape snaps its own angle; several snap how far they turn together.
				if (snapTurn) delta = Math.round((g.angle + delta) / 15) * 15 - g.angle
				const ids = new Set(g.ids)
				elements = reroute(g.before.map((el) => (ids.has(el.id) ? keepBound(el, turned(el, g.center, delta)) : el)))
				turning = g.ids.length > 1 ? { box: g.box, angle: delta } : null
				return
			}
			case 'stroke': {
				if (e.pointerId !== gesture.pointerId) return
				// Once it's a shape it stays one until the pen lifts; moving on sizes and turns it.
				if (heldShape) {
					liveShape = adjustShape(heldShape.shape, heldShape.from, world)
					return
				}
				const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : []
				const fresh = events.length ? events : [e]
				let width = liveStroke[liveStroke.length - 1]?.[2] ?? 0.5
				const added = fresh.map((ev) => {
					const p = toWorld(ev.clientX, ev.clientY)
					width = widthFrom(pressureOf(ev), livePressure ? width : null)
					return [p.x, p.y, width] as [number, number, number]
				})
				liveTimes.push(...fresh.map((ev) => ev.timeStamp))
				liveStroke = [...liveStroke, ...added]
				// Moving on starts the wait for a hold again.
				if (!holdFrom || Math.hypot(e.clientX - holdFrom.x, e.clientY - holdFrom.y) > 5) armHold(e.clientX, e.clientY)
				return
			}
			case 'erase':
				eraseAt(world)
				return
			case 'host':
				gesture.tool.move?.(world, e)
				return
		}
	}

	function onPointerUp(e: PointerEvent) {
		palm.up(e.pointerId)
		// A finger lifted leaves nothing to hover: its circle goes with it.
		if (e.pointerType === 'touch') eraserAt = null
		const wasPinch = pinch !== null
		pointers.delete(e.pointerId)
		if (pinch) {
			if (pointers.size >= 2) return
			pinch = null
			// (Where a finger pans, the one left down after a pinch pans on, as a reader's pages do.)
			const [left] = pointers.values()
			if (host.fingerPans && left?.type === 'touch') gesture = { kind: 'pan', start: { x: left.x, y: left.y }, camera: { x: camera.x, y: camera.y } }
			return
		}
		const link = pressedLink
		pressedLink = null
		// (Ctrl/Cmd on a text starts nothing, so its link is followed here; any other press without a gesture
		// left was one cancelled, which isn't a click.)
		// (Read only, a press on a text starts nothing either: its link is followed on a plain click.)
		if (!wasPinch && !gesture && link && (isMod(e) || readOnly) && isClickOn(link, e)) {
			followLink(link, e)
			return
		}
		if (wasPinch || !gesture) return
		endHold()
		const g = gesture
		gesture = null
		guides = []
		axis = null
		attachMark = null

		switch (g.kind) {
			case 'zoom':
				releaseZoomCursor()
				return
			case 'pan':
				if (g.tap && !g.tap.moved) tapped(g.tap.at, link, e)
				else host.panReleased?.(e)
				return
			case 'move': {
				const drop = mindDrop
				mindDrop = null
				mindHeld = new Set()
				// (Back where it was, an idea isn't dropped anywhere: its place among the others isn't numbered again.)
				if (g.moved) commitGesture(sameOnceSaved(elements, g.before) ? elements : dropIdeas(elements, g.ids, drop, toWorld(e.clientX, e.clientY)), g.before)
				else if (g.shift) selected = g.shift.clicked
				// Alt-click: the next of what's stacked under the pointer, below what's selected there (`stackAt`).
				else if (g.cycle) {
					const stacked = nextInStack(stackAt(pickable, g.cycle.at, 6 / camera.zoom), g.cycle.before)
					if (stacked) selected = selectionFor(elements, stacked)
				}
				// (A click on a link in its text follows the link, as in a note.)
				else if (link && isClickOn(link, e)) followLink(link, e)
				// (A click on an idea: straight into its text, the cursor where it was clicked.)
				else if (g.edit && e.button === 0) startEditing(g.edit, false, e)
				return
			}
			case 'marquee': {
				const box = marquee
				const path = lasso
				marquee = null
				lasso = null
				// Anything it touches, or (the setting) only what's wholly in it (`marquee.ts`, `lasso.ts`), lines as drawn.
				const mode = session.options.marqueeContains ? 'contain' : 'touch'
				void routes
				if (g.lasso) {
					if (!path || path.length < 3) return
					const caught = pickable.filter((el) => lassoSelects(path, el, mode)).flatMap((el) => [...selectionFor(elements, el)])
					selected = new Set([...(g.add ? selected : []), ...caught])
					return
				}
				if (!box) return
				const inside = pickable.filter((el) => selectedByBox(box, el, mode)).flatMap((el) => [...selectionFor(elements, el)])
				selected = new Set([...(g.add ? selected : []), ...inside])
				// (And the host's own marks it touches: a PDF's cleared areas.)
				host.marks?.marqueed(box, g.add)
				return
			}
			case 'icon': {
				const box = iconDraft ?? { x: g.start.x - iconSide / 2, y: g.start.y - iconSide / 2, w: iconSide, h: iconSide }
				iconDraft = null
				placeIcon(box, g.icon, e.shiftKey)
				return
			}
			case 'create': {
				const el = elements.find((x) => x.id === g.id)!
				let next = el
				// A click without dragging makes a shape of a default size.
				if (el.w < 4 && el.h < 4) next = isGraph(el) ? { ...el, ...defaultChartSize } : { ...el, w: el.type === 'frame' ? 400 : 140, h: el.type === 'frame' ? 300 : 80 }
				elements = elements.map((x) => (x.id === g.id ? next : x))
				commit(elements, g.before)
				selected = new Set([g.id])
				tool = 'select'
				// A new chart: its data and look are picked next, in the chart editor.
				if (isChart(next)) openChartEditor(next.id)
				// A new plot: its lines are written next, in the plot panel.
				if (isPlot(next)) openPlotEditor(next.id)
				return
			}
			case 'path': {
				const el = elements.find((x) => x.id === g.id) as PathElement
				if (el.w < 3 && el.h < 3) {
					elements = g.before
					return
				}
				commit(elements, g.before)
				selected = new Set([g.id])
				tool = 'select'
				return
			}
			case 'point':
			case 'arc':
			case 'label':
			case 'resize':
			case 'crop':
			case 'rotate':
				turning = null
				commitGesture(elements, g.before)
				return
			case 'stroke': {
				stopHold()
				if (!liveStroke.length) return
				// A dot: two points, so it has an outline.
				if (liveStroke.length === 1) {
					const [x, y, p] = liveStroke[0]
					liveStroke = [liveStroke[0], [x + 0.1 * livePixel, y + 0.1 * livePixel, p]]
					liveTimes = [liveTimes[0], liveTimes[0]]
				}
				const stroke = liveStrokeElement()
				liveStroke = []
				liveShape = null
				heldShape = null
				commit([...elements, hostCreated(host.drawn ? host.drawn(stroke) : stroke)])
				return
			}
			case 'erase':
				if (g.changed) commit(elements, g.before)
				return
			case 'host':
				g.tool.up?.(toWorld(e.clientX, e.clientY), e)
				return
		}
	}

	function onPointerCancel(e: PointerEvent) {
		palm.up(e.pointerId)
		pointers.delete(e.pointerId)
		pinch = null
		// The system took the pointer: nothing hovers where it was.
		eraserAt = null
		cancelGesture()
	}

	// ── Pen strokes as they're drawn: the ink (`ink.ts`), and hold to make a shape (`shape-snap.ts`).

	/** How long the pen must rest at the end of a stroke before it becomes a shape, in ms. */
	const holdDelay = 500

	/** Starts the wait for a hold again, from where the pointer is now (`x`, `y` on screen). */
	function armHold(x: number, y: number) {
		window.clearTimeout(holdTimer)
		holdFrom = { x, y }
		if (session.options.shapeSnap) holdTimer = window.setTimeout(snapHeldStroke, holdDelay)
	}

	function stopHold() {
		window.clearTimeout(holdTimer)
		holdFrom = null
	}

	/** The stroke being drawn, held still: it becomes the shape it looks like, if it looks like one. */
	function snapHeldStroke() {
		if (gesture?.kind !== 'stroke' || liveShape || liveStroke.length < 4) return
		const shape = recognizeShape(liveStroke, camera.zoom, tool !== 'highlighter')
		if (!shape) return
		const [x, y] = liveStroke[liveStroke.length - 1]
		heldShape = { shape, from: { x, y } }
		liveShape = shape.points
	}

	/** A shape is drawn evenly (its points share one width), unless its width is meant to wander. */
	const shapeWidthBy = (): WidthSource[] => (style.widthBy.includes('varied') ? ['varied'] : [])
	/** Highlighters stay clean, flat ink. */
	const liveBrush = (): Brush => (tool === 'highlighter' ? 'clean' : style.brush)
	/** (And even: only a pen's opacity follows its pressure.) */
	const liveFadeBy = () => (tool === 'highlighter' ? undefined : style.fadeBy)
	/**
	 * How wide the stroke being drawn is, in drawing units. The pen's size is what it is on SCREEN, at any zoom:
	 * zoomed in, it writes finer, as a pen held closer to the paper. (In drawing units it grew with the zoom, so
	 * small writing, which is what one zooms in for, came out as blots.) Once drawn, a stroke scales with the drawing.
	 */
	const livePenSize = () => penUnits(tool === 'highlighter' ? style.penSize * highlighterWidth : style.penSize, 1 / livePixel)

	/**
	 * The stroke being drawn as the element it's saved as (before the host's `drawn` and `created`): what the pen's
	 * lift commits, and what the others are shown while it's drawn (`inHand`), under the id it will keep.
	 */
	function liveStrokeElement(): StrokeElement {
		const highlighter = tool === 'highlighter'
		return strokeDrawn(inkedLive(), livePixel, {
			size: livePenSize(),
			stroke: highlighter ? highlighterInk(style.stroke) : style.stroke,
			pressure: livePressure,
			highlighter,
			id: liveId,
			widthBy: liveShape ? shapeWidthBy() : style.widthBy,
			brush: liveBrush(),
			fadeBy: liveFadeBy()
		})
	}

	/** The stroke being drawn, as it will be saved: its shape, or its points steadied (`steadyLine`), with widths. */
	function inkedLive(): InkPoint[] {
		if (liveShape) return liveShape
		// (Where the opacity follows the pressure it's kept, too, whether or not the width does: `inkPath` then draws the width evenly.)
		const byPressure = (style.widthBy.includes('pressure') || !!liveFadeBy()) && livePressure
		const speeds = style.widthBy.includes('speed') ? speedWidths(liveStroke, liveTimes, 1 / livePixel) : null
		const widened = liveStroke.map((p, i) => {
			// Pressure and speed together: each scales the other (a speed width of 0.55 is a steady pace).
			const width = (byPressure ? p[2] : 0.5) * (speeds ? speeds[i] / 0.55 : 1)
			return [p[0], p[1], Math.min(1, Math.max(0.05, width))]
		})
		return steadyLine(widened, livePixel)
	}

	/** The box of the stroke being drawn, in the drawing. */
	function liveBounds(): Rect {
		let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
		for (const [x, y] of liveStroke) {
			left = Math.min(left, x)
			top = Math.min(top, y)
			right = Math.max(right, x)
			bottom = Math.max(bottom, y)
		}
		return { x: left, y: top, w: right - left, h: bottom - top }
	}

	/** The eraser's radius on screen, in CSS pixels: the circle it shows, and what it takes. */
	const eraserRadius = 10

	/** Erases what the eraser's circle touches on its way from the gesture's last point (`eraseFromStroke`). */
	function eraseAt(world: Point) {
		if (gesture?.kind !== 'erase') return
		void routes
		const radius = eraserRadius / camera.zoom
		const from = gesture.last
		gesture.last = world
		// (Never a comment pin: `eraseElements`.)
		const next = eraseElements(elements, (el) => {
			// What the host hides can't be seen, so it isn't erased.
			if (hostHides?.(el)) return null
			// Value-driven strokes are erased whole, hit where their values put them (`shownById`), which
			// `eraseFromStroke` can't see.
			if (isStroke(el) && !el.bind) return eraseFromStroke(el, world, radius, from)
			return elementAt([shownById.get(el.id) ?? el], world, radius) ? [] : null
		})
		if (!next) return
		gesture.changed = true
		elements = reroute(next)
	}

	function onWheel(e: WheelEvent) {
		if (mode !== 'edit') return
		e.preventDefault()
		const r = svg!.getBoundingClientRect()
		const { dx, dy } = wheelPixels(e)
		const at = { x: e.clientX - r.left, y: e.clientY - r.top }
		if (e.ctrlKey || e.metaKey) {
			const pinch = !ctrlHeld && Math.abs(dy) < wheelNotch
			const notches = Math.sign(dy) * Math.min(Math.abs(dy), wheelNotch) / wheelNotch
			zoomAt(at, pinch ? Math.exp(-dy / wheelNotch) : (1 + zoomStep) ** -notches)
		} else if (!host.scrollWheel?.(e)) camera = { ...camera, x: camera.x - dx, y: camera.y - dy }
	}

	function onDoubleClick(e: MouseEvent) {
		// (Read only: a double-click edits, adds a text, or opens an editor panel; none of it is offered.)
		if (mode !== 'edit' || tool !== 'select' || readOnly) return
		// (Ticking a task twice quickly isn't asking to edit its text. Timed, not by target: with the
		// pointer captured, the double-click may arrive at the svg rather than the checkbox.)
		if (performance.now() - lastTick < 500) return
		const world = toWorld(e.clientX, e.clientY)
		const hit = pickAt(world, 6 / camera.zoom)
		if (hit && (isBox(hit) || isPath(hit))) {
			// A chart: entered, so its legend and zoom answer (see `chart-element.ts`), with its editor open on the right.
			if (isChart(hit)) {
				openChartEditor(hit.id)
				enterChart(hit)
				return
			}
			// A plot likewise: entered (taps show values), with its panel open on the right.
			if (isPlot(hit)) {
				openPlotEditor(hit.id)
				enterChart(hit)
				return
			}
			// A PDF part opens its PDF at the region or passage it shows.
			if (isPdfPart(hit)) {
				const target = pdfPartTarget(hit.link)
				if (target) host.openLink(target, Keymap.isModEvent(e))
				return
			}
			// An embed: its content is already live (`DrawingEmbed.svelte`); a double-click on its title bar
			// or caption points it at something else.
			if (isEmbed(hit)) {
				void changeEmbedTarget(hit.id)
				return
			}
			if (isImage(hit)) {
				startCrop(hit.id)
				return
			}
			if (isIcon(hit) || isPiece(hit)) return
			if (hit.type === 'frame') {
				renameFrame(hit.id)
				return
			}
			if (isPath(hit)) {
				// On one of its ends: that end's arrowhead on or off (as Excalidraw); anywhere else, its label.
				const end = !hit.closed ? lineEndNear(hit, world, 10 / camera.zoom) : null
				if (end) toggleHeadOf(hit, end === 'start')
				else labelLine(hit, world, e)
				return
			}
			startEditing(hit.id, false, e)
			return
		}
		if (!hit && host.textOnDoubleClick !== false) placeText(snapPoint(world, e))
	}

	/** What the Fill tool fills: shapes, sticky notes and closed lines (a polygon); not texts, pictures, charts or frames. */
	const takesFill = (el: DrawingElement) => el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond' || (isPath(el) && !!el.closed)

	/** When a task was last ticked (`performance.now()`): a double-click right after isn't for editing. */
	let lastTick = -Infinity

	/** Ticks (or unticks) the task whose checkbox this is, in its element's text. */
	function tickTask(box: HTMLInputElement) {
		lastTick = performance.now()
		const owner = box.closest('[data-id]')
		const id = owner?.getAttribute('data-id')
		const el = id ? elements.find((x) => x.id === id) : undefined
		if (!owner || !el?.text) return
		// Boxes an embedded note or a plugin's code block draws aren't this text's tasks.
		const own = (b: Element) => !b.closest('.internal-embed, .markdown-embed, [class*="block-language-"]')
		if (!own(box)) return
		const next = toggleTask(el.text, [...owner.querySelectorAll('input.task-list-item-checkbox')].filter(own).indexOf(box))
		if (next !== null) commit(update(elements, new Set([el.id]), (x) => ({ ...x, text: next })))
	}

	/**
	 * A checkbox shows its task's text, which the press already changed: its click toggles nothing, and
	 * reaches no other handler (caught on the way down, before any Obsidian may have put on it, which
	 * would act on a line of the note rather than of this text).
	 */
	function onClickCapture(e: MouseEvent) {
		const target = e.target as Element
		// (Drawn text only: the open editor ticks its own checkboxes.)
		if (!svg?.contains(target) || !target.closest?.('input.task-list-item-checkbox')) return
		// (A live embed's tasks are its note's: Obsidian ticks them there.)
		if (inEnteredChart(target)) return
		e.preventDefault()
		e.stopPropagation()
	}

	function onClick(e: MouseEvent) {
		const link = (e.target as Element).closest('a')
		if (!link) return
		// In the editor, the press already followed it (`onPointerUp`: the canvas holds the pointer, so a click
		// rarely even lands here); in pictures, a click follows it.
		if (mode === 'edit') {
			e.preventDefault()
			return
		}
		e.preventDefault()
		e.stopPropagation()
		const href = link.getAttribute('data-href') ?? link.getAttribute('href') ?? ''
		if (href) session.host.openLink(href, Keymap.isModEvent(e))
	}

	/** A link pressed in drawn text: where it goes, and where the press was (a click must end near it). */
	interface PressedLink {
		href: string
		x: number
		y: number
	}
	/** The link under the last press, if any. */
	let pressedLink: PressedLink | null = null

	/**
	 * The link (to a note, or a web address) under a press in drawn text; null elsewhere.
	 * → GOTCHA: read at the press, not on the click: the canvas captures the pointer when it's pressed, so
	 *   the release and the click land on the canvas, never on the link.
	 */
	function linkAt(target: Element, e: PointerEvent): PressedLink | null {
		const link = target.closest?.('a')
		if (!link || !svg?.contains(link)) return null
		const href = link.getAttribute('data-href') ?? link.getAttribute('href') ?? ''
		return href ? { href, x: e.clientX, y: e.clientY } : null
	}

	/** The pointer let go about where the link was pressed: a click, not a drag. */
	const isClickOn = (link: PressedLink, e: PointerEvent) => e.button === 0 && Math.hypot(e.clientX - link.x, e.clientY - link.y) < (coarse ? 10 : 5)

	/** The platform's own modifier held: Cmd on a Mac (where Ctrl+click is a right-click), Ctrl elsewhere. */
	const isMod = (e: MouseEvent) => (Platform.isMacOS ? e.metaKey : e.ctrlKey)

	/** Follows a clicked link, as a note does: here, or where Obsidian's modifiers say (a tab, a split, a window). */
	function followLink(link: PressedLink, e: PointerEvent) {
		session.host.openLink(link.href, Keymap.isModEvent(e))
	}

	/**
	 * Hovering a link to a note in drawn text: Obsidian's page preview (Ctrl/Cmd held, by default). Pressing
	 * Ctrl/Cmd once already hovering is Obsidian's own to handle: it listens for that key on the document, so the
	 * drawing lets it through (`onKeyDown`).
	 * (Not in the open editor: Obsidian's editor shows its own.)
	 */
	function onLinkHover(e: MouseEvent) {
		const link = (e.target as Element | null)?.closest?.('a.internal-link') as HTMLElement | null
		if (!link || link.closest('.oxidian-drawing-md-editor')) return
		const linktext = link.getAttribute('data-href') ?? link.getAttribute('href') ?? ''
		if (linktext) session.host.hoverLink?.(e, link, linktext)
	}


	// ── Text ───────────────────────────────────────────────────────────────────

	let newTextId: string | null = null
	/** The text being edited as it was when it was opened: left as that, somebody else's words for it stay. */
	let openedText = ''
	/** A text's words as they're kept: one left with none but its rules, as a table emptied by hand, is empty, its rules gone with it. */
	const wordsKept = (typed: string) => {
		const text = typed.replace(/\s+$/, '')
		return hasWords(text) ? text : ''
	}

	/**
	 * Starts editing an element's text. `clicked` is where it was clicked (or double-clicked) to edit it, in
	 * client coordinates: the cursor goes there, in a table into the cell clicked.
	 */
	function startEditing(id: string, isNew = false, clicked?: MouseEvent) {
		const el = elements.find((x) => x.id === id)
		if (!el) return
		caretOnOpen = clicked && !isNew ? { x: clicked.clientX, y: clicked.clientY } : null
		// The hidden editor formatting the selected text goes first: closed after the new editor has focus,
		// letting go of Obsidian's active editor could take the focus with it (typing then went nowhere).
		closeFormatter()
		// (Its undo step, taken only if the text changes: a click on an idea edits it, and reading one shouldn't fill
		// the undo history or clear redo. A new one's was taken as it was made.)
		textStep.begin(id, isNew ? null : elements)
		newTextId = isNew ? id : null
		editing = id
		editText = openedText = el.text ?? ''
		selected = new Set([id])
		tool = 'select'
	}

	/**
	 * Places a new, empty text box at `at` (world units) and edits it (the Text tool's click, a double-click on
	 * empty canvas). Its undo step waits until editing ends: one left empty, or only white space, goes as if it
	 * had never been placed, with no step to undo and redo kept, even after a colour was picked for it while it
	 * was typed in (`TextEditStep`).
	 */
	function placeText(at: Point) {
		// (Sized to its text as it's typed: `text-size.ts`.)
		const el: BoxElement = hostCreated({ id: newId(), type: 'text', x: at.x, y: at.y - style.fontSize * 0.75, w: style.fontSize, h: style.fontSize * 1.5, text: '', fontSize: style.fontSize, stroke: style.textColor, autoSize: true })
		const before = elements
		elements = [...elements, el]
		startEditing(el.id, true)
		// (The drawing without it: the step taken once it has text, kept up to date through changes made elsewhere
		// and pages moving under it.)
		textStep.begin(el.id, before, true)
	}

	/** Edits a line's label; a line without one gets one where it was clicked. */
	function labelLine(line: PathElement, world: Point, clicked?: MouseEvent) {
		if (line.text) {
			startEditing(line.id, false, clicked)
			return
		}
		const before = elements
		const at = Math.round(nearestAlong(lineOf(line), world) * 1000) / 1000
		elements = elements.map((x) => (x.id === line.id ? { ...x, labelAt: at } : x))
		startEditing(line.id)
		// (Its undo step is the line without the place, taken once the label has words.)
		textStep.begin(line.id, before)
	}

	function finishEditing() {
		const id = editing
		if (!id) return
		editing = null
		// (Left as it was opened: its words are those it has by now, in the size it has.)
		const left = wordsKept(editText) === wordsKept(openedText)
		if (left) typedSize = null
		// (A text sized to its text takes the size it was typed at.)
		if (typedSize?.id === id) elements = elements.map((x) => (x.id === id ? withTypedSize(x) : x))
		typedSize = null
		const el = elements.find((x) => x.id === id)
		if (!el) {
			textStep.end(id, 'same')
			return
		}
		const text = wordsKept(left ? (el.text ?? '') : editText)
		const typedEmbed = embedFromText(el, text)
		const emptied = el.type === 'text' && !text.trim()
		// (An existing text left as it was: no undo step, nothing to save. One that becomes an embed changed.)
		const unchanged = !typedEmbed && (el.text ?? '').replace(/\s+$/, '') === text && !emptied
		const end = textStep.end(id, emptied ? 'emptied' : unchanged ? 'same' : 'changed')
		if (end.untouched) {
			// (Deleted elsewhere while it was open: gone here too. A line is as it was saved, without the place its label was to have.)
			const now = lastSaved.elements.find((x) => x.id === id)
			if (!now || isPath(el)) {
				elements = elements.flatMap((x) => (x.id === id ? (now ?? []) : [x]))
				if (!now) selected = new Set()
				return
			}
		}
		const mind = mindOf(el)
		if (emptied) {
			elements = elements.filter((x) => x.id !== id)
			selected = new Set()
			// Placed and left empty: gone as if never placed. No undo step, and nothing to save unless it was saved
			// meanwhile (a style picked for it while typing).
			if (end.vanished) {
				newTextId = null
				historyVersion++
				if (lastSaved.elements.some((x) => x.id === id)) save()
				return
			}
		} else if (typedEmbed) {
			// (A text holding only `![[Note]]` or `![caption](url)`: the embed it names, as if inserted.)
			elements = reroute(elements.map((x) => (x.id === id ? typedEmbed : x)))
			selected = new Set([id])
		} else if (mind && !text.trim() && newTextId === id) {
			// A new idea left empty isn't wanted (Escape, or Enter again, after adding one): its parent is selected.
			elements = settled(elements.filter((x) => x.id !== id))
			selected = mind.parent && elements.some((x) => x.id === mind.parent) ? new Set([mind.parent]) : new Set()
		} else if (mind) {
			elements = settled(elements.map((x) => (x.id === id ? { ...x, text } : x)))
		} else {
			const next = { ...el }
			if (text) next.text = text
			else delete next.text
			// (A line's label goes back to the middle once it's gone.)
			if (!text && isPath(el)) delete next.labelAt
			// (A sticky note fits what was typed into it.)
			elements = fitStickies(
				elements.map((x) => (x.id === id ? next : x)),
				elements,
				measureLabelOf
			)
		}
		newTextId = null
		if (end.untouched) return
		if (end.step) remember(end.step)
		save()
	}

	/** The next editor opened puts the cursor at the start of its text (not the end). */
	let caretAtStart = false

	/** Edits an idea's text, the cursor at its start or end (moving between ideas with the keyboard). */
	function editIdea(id: string, at: 'start' | 'end') {
		startEditing(id)
		caretAtStart = at === 'start'
		revealIdea(id)
	}

	/**
	 * Pans the view just enough to bring an idea into it, once laid out (moving between ideas with the
	 * keyboard, or adding them, can go off screen; mind map apps keep the one in hand in view).
	 */
	function revealIdea(id: string) {
		requestAnimationFrame(() => {
			const el = shownById.get(id)
			if (!el) return
			const margin = 48
			// (Clear of the bars at the bottom too.)
			const bottom = 88
			const a = screen({ x: el.x, y: el.y })
			const b = screen({ x: el.x + el.w, y: el.y + el.h })
			const dx = a.x < margin ? margin - a.x : b.x > size.w - margin ? Math.max(margin - a.x, size.w - margin - b.x) : 0
			const dy = a.y < margin ? margin - a.y : b.y > size.h - bottom ? Math.max(margin - a.y, size.h - bottom - b.y) : 0
			if (dx || dy) camera = { ...camera, x: camera.x + dx, y: camera.y + dy }
		})
	}

	/**
	 * Where the cursor is in the text being edited, with nothing selected: at its very start or end, on its
	 * first or last line as shown (wrapped lines count), and whether the text is empty. Null with a selection.
	 */
	function caretPlace(): { start: boolean; end: boolean; top: boolean; bottom: boolean; empty: boolean } | null {
		const view = textEditor?.view
		if (view) {
			const range = view.state.selection.main
			if (!range.empty) return null
			const length = view.state.doc.length
			const top = (pos: number) => view.coordsAtPos(pos)?.top
			const here = top(range.head)
			const line = view.state.doc.lineAt(range.head).number
			// (On the same line as shown as the text's first or last letter; by lines of text, if not laid out.)
			const same = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) < 2
			return {
				start: range.head === 0,
				end: range.head === length,
				top: here === undefined ? line === 1 : same(here, top(0)),
				bottom: here === undefined ? line === view.state.doc.lines : same(here, top(length)),
				empty: length === 0
			}
		}
		const area = root?.querySelector<HTMLTextAreaElement>('textarea.oxidian-drawing-textarea')
		if (!area || area.selectionStart !== area.selectionEnd) return null
		const at = area.selectionStart
		const value = area.value
		return { start: at === 0, end: at === value.length, top: !value.slice(0, at).includes('\n'), bottom: !value.slice(at).includes('\n'), empty: !value }
	}

	/**
	 * An idea moved by Alt+arrow, the way the arrow points on screen: past the sibling lying that way (↑/↓
	 * in the side layouts, ←/→ in the tree, any way around the middle), or else across: a level up when
	 * the arrow points towards the root (`outdent`), down under the sibling before it otherwise (`indent`).
	 * The same elements when it can't move.
	 */
	function restructured(id: string, key: string): DrawingElement[] {
		const tree = treeOf(mindTrees(shown), id)
		const el = tree?.byId.get(id)
		if (!tree || !el || !tree.parent.has(id)) return elements
		const layout = tree.look.layout
		const direction = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } }[key]
		if (!direction) return elements
		const mid = center(el)
		const along = layout === 'down' ? direction.x !== 0 : layout === 'radial' || layout === 'free' ? null : direction.y !== 0

		// Past the sibling before or after it in order that lies the way the arrow points (by more that way
		// than across it).
		const near = siblingsInOrder(shown, id)
		const at = near.indexOf(id)
		for (const by of [-1, 1] as const) {
			const other = shownById.get(near[at + by] ?? '')
			if (!other || along === false) continue
			const delta = { x: center(other).x - mid.x, y: center(other).y - mid.y }
			const ahead = delta.x * direction.x + delta.y * direction.y
			if (ahead > 0 && ahead >= Math.abs(delta.x * direction.y - delta.y * direction.x)) return moveAmongSiblings(elements, id, by, measureIdea)
		}
		// (Along its siblings with none that way: it's at the end, and stays.)
		if (along) return elements
		const rootMid = center(tree.root)
		const towardRoot = (rootMid.x - mid.x) * direction.x + (rootMid.y - mid.y) * direction.y > 0
		return towardRoot ? outdent(elements, id, measureIdea) : indent(elements, id, measureIdea)
	}

	/** Whether the cursor is on a line of a list (`- `, `1. `, `- [ ] `) in the text being edited: Tab and Enter are the list's there. */
	function caretOnListLine(): boolean {
		const listLine = /^\s*(?:[-*+]|\d+[.)])\s/
		const view = textEditor?.view
		if (view) return listLine.test(view.state.doc.lineAt(view.state.selection.main.head).text)
		const area = root?.querySelector<HTMLTextAreaElement>('textarea.oxidian-drawing-textarea')
		if (!area) return false
		const before = area.value.slice(0, area.selectionStart)
		return listLine.test(area.value.slice(before.lastIndexOf('\n') + 1))
	}

	/**
	 * Keys while an idea's text is edited, before the editor has them, so a map is written like a list:
	 * - Enter: the next idea beside it (Shift+Enter is a new line). Tab: one branching from it. Shift+Tab: it
	 *   moves up a level.
	 * - An arrow at the edge of the text (← at its start, → at its end, ↑ on its first line, ↓ on its last):
	 *   into the next idea that way.
	 * - Alt+arrows: it moves (among its siblings, or a level up or down), still being edited. Not on macOS,
	 *   where Option+arrows move the cursor by words (the idea moves once selected, after Escape).
	 * - Backspace in an empty idea (without ideas of its own): it goes, and the idea before it is edited.
	 * (Ctrl/Cmd+/ collapses it: `shortcut`. Escape, the editor's own, ends editing: it stays selected.)
	 * → GOTCHA: Obsidian's keys run first. A key they used (picking a link suggestion after `[[`, say) arrives
	 *   here already handled, and is left alone; so are keys in a table, and Tab and Enter on a list line.
	 */
	function onIdeaEditorKey(e: KeyboardEvent) {
		const id = editing
		const el = id ? elements.find((x) => x.id === id) : undefined
		const mind = el && mindOf(el)
		if (!id || !mind || e.isComposing || e.defaultPrevented || e.ctrlKey || e.metaKey) return
		if ((e.target as Element | null)?.closest?.('.cm-table-widget')) return
		// Enter and Tab in a maths field are the field's (Tab: its next box); the idea keys with Alt are the map's.
		if ((e.key === 'Enter' || e.key === 'Tab') && (e.target as Element | null)?.closest?.('math-field')) return
		const handled = () => {
			e.preventDefault()
			e.stopPropagation()
		}
		const parent = mind.parent && elements.some((x) => x.id === mind.parent) ? mind.parent : null
		const hasIdeas = foldInfo.has(id)

		if (e.altKey) {
			if (e.shiftKey || !e.key.startsWith('Arrow') || Platform.isMacOS) return
			handled()
			finishEditing()
			if (!elements.some((x) => x.id === id)) {
				root?.focus({ preventScroll: true })
				return
			}
			const next = restructured(id, e.key)
			if (next !== elements) commit(next)
			editIdea(id, 'end')
			return
		}

		switch (e.key) {
			case 'Enter':
			case 'Tab': {
				if ((e.key === 'Enter' && e.shiftKey) || caretOnListLine()) return
				handled()
				finishEditing()
				// (A new idea left empty is gone: Enter twice ends adding.)
				if (!elements.some((x) => x.id === id)) {
					root?.focus({ preventScroll: true })
					return
				}
				if (e.key === 'Tab' && e.shiftKey) {
					const next = outdent(elements, id, measureIdea)
					if (next !== elements) commit(next)
					editIdea(id, 'end')
				} else if (e.key === 'Tab' || !parent) addIdeaTo(id)
				else addIdeaTo(parent, { after: id })
				return
			}
			case 'Backspace': {
				if (e.shiftKey || !caretPlace()?.empty || hasIdeas) return
				const to = ideaBefore(elements, id)
				if (!to) return
				handled()
				const wasNew = newTextId === id
				finishEditing()
				// (A new idea left empty went as editing ended; one that had text goes now.)
				if (!wasNew && elements.some((x) => x.id === id)) commit(remove(elements, new Set([id])))
				editIdea(to, 'end')
				return
			}
			case 'ArrowLeft':
			case 'ArrowRight':
			case 'ArrowUp':
			case 'ArrowDown': {
				if (e.shiftKey) return
				const place = caretPlace()
				const atEdge = place && { ArrowLeft: place.start, ArrowRight: place.end, ArrowUp: place.top, ArrowDown: place.bottom }[e.key]
				if (!atEdge) return
				const direction = e.key.slice(5).toLowerCase() as 'left' | 'right' | 'up' | 'down'
				const to = ideaToward(shown, id, direction)
				if (!to) return
				handled()
				finishEditing()
				editIdea(to, direction === 'left' || direction === 'up' ? 'end' : 'start')
				return
			}
		}
	}

	/**
	 * In the plain field, a typed `$` or `;` is written as the note's editor writes it (`\$`, `,`), so a text
	 * means the same whichever field it was typed in (`plainFieldTyping` in variables).
	 */
	function onFieldBeforeInput(e: InputEvent) {
		if (e.inputType !== 'insertText' || e.isComposing || (e.data !== '$' && e.data !== ';')) return
		const area = e.currentTarget as HTMLTextAreaElement
		const written = session.host.plainFieldTyping?.(area.value.slice(0, area.selectionStart), e.data)
		if (!written) return
		e.preventDefault()
		area.setRangeText(written, area.selectionStart, area.selectionEnd, 'end')
		editText = area.value
	}

	function onEditorKey(e: KeyboardEvent) {
		onIdeaEditorKey(e)
		if (e.defaultPrevented) return
		if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
			e.preventDefault()
			e.stopPropagation()
			finishEditing()
			root?.focus()
		}
		e.stopPropagation()
	}

	const editingElement = $derived(editing ? shownById.get(editing) : undefined)

	// An idea grows (and its map makes room) as its text is typed; the text itself is saved when editing ends.
	$effect(() => {
		const text = editText
		const id = editing
		if (!id) return
		untrack(() => {
			const el = elements.find((x) => x.id === id)
			if (!el || !mindOf(el)) return
			const grown = settled(elements.map((x) => (x.id === id ? { ...x, text } : x)))
			elements = grown.map((x) => (x.id === id ? { ...x, text: el.text } : x))
		})
	})

	/**
	 * Opens Obsidian's editor in the text box being edited; falls back to the plain field when it can't.
	 * Leaving it (focus going anywhere but a menu, such as a formatting option's) ends editing.
	 * → GOTCHA: all of it is untracked. The editor reports changes synchronously (even the selection set
	 *   here), and `editorVersion++` read inside this attachment's effect would re-run it: a new editor,
	 *   another update, again, until Svelte gives up.
	 * → GOTCHA: but it does follow `editing`. Going straight from one text to another in one go (Enter or
	 *   Tab in a mind map idea adds the next and edits it) keeps the box on screen, so without that the
	 *   first text's editor would stay, its text typed into the next.
	 */
	function mountTextEditor(container: HTMLElement) {
		const editingId = editing
		return untrack(() => {
			if (!editingId) return
			const created = session.host.createTextEditor?.(container, {
				value: editText,
				// (The `{{` list in the text reads the note's variables above this text, `text-variables.ts`.)
				variables: (own) => textVariables(session.values, editingId, own),
				onUpdate: (text) =>
					untrack(() => {
						editText = text
						editorVersion++
					}),
				onDone: () => {
					finishEditing()
					root?.focus()
				},
				onTableChange: () =>
					untrack(() => {
						tableVersion++
					})
			})
			if (!created) {
				plainField = true
				return
			}
			textEditor = created
			created.select(selectOnOpen)
			selectOnOpen = false
			if (caretAtStart) created.view.dispatch({ selection: { anchor: 0 } })
			caretAtStart = false
			created.focus()

			const win = container.ownerDocument.defaultView ?? window
			// (Once it's laid out: until then nothing of it is at the point clicked.)
			const caret = caretOnOpen
			caretOnOpen = null
			// Focus dropping to the canvas or the page just after opening (a press still settling, or what was
			// selected letting go of Obsidian's active editor) isn't leaving: the text keeps it.
			const openedAt = performance.now()
			const doc = container.ownerDocument
			const regained = () => {
				const settling = performance.now() - openedAt < 400
				if (!settling || textEditor !== created || container.contains(doc.activeElement)) return false
				if (doc.activeElement !== root && doc.activeElement !== doc.body && doc.activeElement !== null) return false
				created.focus()
				return true
			}
			const frame = win.requestAnimationFrame(() => {
				if (textEditor !== created) return
				regained()
				if (caret) created.placeCaret(caret.x, caret.y)
			})
			let timer = 0
			const onFocusOut = (e: FocusEvent) => {
				// Decided once focus has landed: a menu (Obsidian's `.menu`) keeps the editor open.
				// → GOTCHA: focus going nowhere (no `relatedTarget`) is also what a table does when the cell being
				//   edited goes (its row or column deleted): it focuses the next cell a moment later. So that's
				//   given a moment before it counts as leaving.
				//   And a menu opened then (right-clicking the file list, say) isn't one of the text's: once it's
				//   gone, focus is checked again, since no other focusout will come.
				win.clearTimeout(timer)
				const lostToNowhere = !e.relatedTarget
				const check = () => {
					// (The text's own maths field floating outside it, for a formula in a callout, is the text's too.)
					const inText = focusIsText(container, created.view, doc.activeElement)
					if (textEditor !== created || inText || regained()) return
					if (doc.querySelector('.menu')) {
						if (lostToNowhere) timer = win.setTimeout(check, 200)
						return
					}
					finishEditing()
				}
				timer = win.setTimeout(check, lostToNowhere ? 150 : 0)
			}
			const stopFollowingFocus = onFocusLeavingText(container, created.view, onFocusOut)
			return () => {
				win.cancelAnimationFrame(frame)
				win.clearTimeout(timer)
				stopFollowingFocus()
				if (textEditor === created) textEditor = null
				created.destroy()
			}
		})
	}

	/**
	 * The editor to format with: the open one, or one opened on the selected element's text with all of it
	 * selected (so the format applies to the whole text). Null when there's nothing to format.
	 */
	function editorForFormatting(): EditorView | null {
		if (editing && textEditor) return textEditor.view
		// (Editing in the plain field: starting again would drop what's been typed.)
		if (editing) return null
		const target = formatTarget
		if (!target || plainField || !session.host.createTextEditor) return null
		selectOnOpen = true
		startEditing(target.id)
		// (Mounted now, so the format applies at once.)
		flushSync()
		return textEditor?.view ?? null
	}

	/** When the plain field was opened: focus dropping to the canvas just after isn't leaving it (see `regained` above). */
	let plainOpenedAt = 0

	/**
	 * Puts the caret in the plain field as soon as it's there, so typing goes into a text just placed.
	 * → GOTCHA: `autofocus` does nothing for a field added after the page loaded, so it's focused here,
	 *   and again a frame later when the press that placed it hands focus back to the canvas.
	 */
	function focusField(area: HTMLTextAreaElement) {
		const selectAll = selectOnOpen
		const atStart = caretAtStart
		selectOnOpen = false
		caretAtStart = false
		plainOpenedAt = performance.now()
		const place = () => {
			area.focus()
			if (selectAll) area.select()
			else {
				const at = atStart ? 0 : area.value.length
				area.setSelectionRange(at, at)
			}
		}
		place()
		const win = area.ownerDocument.defaultView ?? window
		const frame = win.requestAnimationFrame(() => {
			if (area.isConnected && area.ownerDocument.activeElement !== area) place()
		})
		return () => win.cancelAnimationFrame(frame)
	}

	/** The plain field losing focus ends editing, except to the canvas or the page just after it opened. */
	function onFieldBlur(e: FocusEvent) {
		const area = e.currentTarget as HTMLTextAreaElement
		const to = e.relatedTarget
		const settling = performance.now() - plainOpenedAt < 400
		if (settling && (to === null || to === root)) {
			const win = area.ownerDocument.defaultView ?? window
			win.requestAnimationFrame(() => {
				if (area.isConnected) area.focus()
			})
			return
		}
		// (A size typed in a menu for the text: the menu gives the focus back as it closes.)
		if ((to as Element | null)?.closest?.('.menu')) return
		finishEditing()
	}

	/** Where CSS can't size a field to its text (`field-sizing`; Safari before 26.2), it's sized as it changes. */
	const sizesItself = typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content')
	function fitToText(area: HTMLTextAreaElement) {
		if (sizesItself) return
		const fit = () => {
			area.style.height = 'auto'
			area.style.height = `${area.scrollHeight}px`
		}
		// Again when the zoom or the box changes.
		void [camera.zoom, editingElement?.w]
		fit()
		area.addEventListener('input', fit)
		return () => area.removeEventListener('input', fit)
	}

	/**
	 * Renders a text's Markdown through the host; again when the text or values change. An answer's menu
	 * edits the text through it, as one undo step (`variables/answer-menu.ts`).
	 */
	function markdown(el: HTMLElement, params: { text: string; id: string; version: number }) {
		const edit = (change: (text: string) => string | null) => {
			const element = elements.find((x) => x.id === params.id)
			const next = element ? change(element.text ?? '') : null
			if (element && next !== null && next !== element.text) commit(update(elements, new Set([element.id]), (x) => ({ ...x, text: next })))
		}
		let cleanup = session.host.renderText(el, params.text, params.id, edit)
		return {
			update(next: { text: string; id: string; version: number }) {
				params = next
				cleanup()
				cleanup = session.host.renderText(el, next.text, next.id, edit)
			},
			destroy() {
				cleanup()
			}
		}
	}

	/**
	 * Text elements grow and shrink with their text: as tall as it, and as wide as it when sized to it
	 * (`text-size.ts`; such a text is laid out unwrapped, `.is-auto`).
	 */
	function measure(el: HTMLElement, id: string) {
		let current = id
		let frame = 0
		// Measured after the observer returns: changing the size inside it would make it fire again at once.
		const observer = new ResizeObserver(() => {
			cancelAnimationFrame(frame)
			frame = requestAnimationFrame(resize)
		})
		const resize = () => {
			// (Shown as someone else has it, typing or dragging: its size here is theirs, not this side's to keep.)
			if (previewed?.previewed.has(current)) return
			const element = elements.find((x) => x.id === current)
			// Nothing to measure while hidden (a background tab), or before the text is rendered.
			if (!element || element.type !== 'text' || !el.isConnected || el.offsetHeight === 0 || !el.textContent?.trim()) return
			// (A pixel over its laid-out width: offsets are rounded, and the box mustn't clip its last letter.)
			const size = fittedSize(element, { w: el.offsetWidth + 1, h: el.offsetHeight })
			if (!size) return
			elements = elements.map((x) => (x.id === current ? { ...x, ...size } : x))
			// Only on screen: the size is saved with the next real change, so just opening a drawing never
			// rewrites it (devices with different fonts would otherwise keep overwriting each other). An
			// auto-sized text changed here is that change: its size is saved whenever it settles (`OwedSizes`).
			if (owedSizes.owes(element) && !gesture) save()
		}
		observer.observe(el)
		return {
			update(next: string) {
				current = next
			},
			destroy() {
				cancelAnimationFrame(frame)
				observer.disconnect()
			}
		}
	}

	/**
	 * The size of the text sized to its text being typed, as the editor lays it out (`followTypedSize`): its
	 * background is drawn to it, and it's given to the element as editing ends (`finishEditing`).
	 * → NOTE: held apart from `elements` while typing: every derived reading the elements (all of a PDF's ink)
	 *   would otherwise be worked out again at each letter.
	 */
	let typedSize: ({ id: string } & FittedSize) | null = $state.raw(null)

	/** The element with the size it's being typed at (`typedSize`), when it's the one being typed. */
	const withTypedSize = <T extends DrawingElement>(el: T): T => (typedSize?.id === el.id ? { ...el, ...typedSize, id: el.id } : el)

	/**
	 * While a text sized to its text is typed, its size follows the editor's (`typedSize`), once a frame at most;
	 * it's saved with the text as editing ends, then measured again as rendered (`measure`).
	 * → GOTCHA: it follows `editing`, as `mountTextEditor` does: going straight from one text to the next keeps
	 *   the box, so without that the first text's size would be given to the next.
	 */
	function followTypedSize(box: HTMLElement) {
		const id = editing
		return untrack(() => {
			if (!id) return
			const win = box.ownerDocument.defaultView ?? window
			let frame = 0
			const follow = () => {
				const stored = elements.find((x) => x.id === id)
				if (!stored || !isAutoSized(stored) || !box.isConnected || box.offsetWidth === 0) return
				const element = withTypedSize(stored)
				const zoom = camera.zoom
				const size = fittedSize(element, { w: (box.offsetWidth + 1) / zoom, h: box.offsetHeight / zoom })
				if (size) typedSize = { id, w: element.w, h: element.h, ...size }
			}
			// (Measured after the observer returns, as in `measure`.)
			const observer = new ResizeObserver(() => {
				win.cancelAnimationFrame(frame)
				frame = win.requestAnimationFrame(follow)
			})
			observer.observe(box)
			return () => {
				win.cancelAnimationFrame(frame)
				observer.disconnect()
			}
		})
	}

	// ── Commands ───────────────────────────────────────────────────────────────

	const selectedElements = $derived(elements.filter((el) => selected.has(el.id)))
	const single = $derived(selectedElements.length === 1 ? selectedElements[0] : undefined)
	/** What the formatting options act on: the text being edited, or the one selected element with text. */
	const formatTarget = $derived(editingElement ?? (single && holdsText(single) ? single : undefined))
	/** The colour its text is set to ('' for its line's colour). */
	/** Whose text colour the style bar shows: the text being formatted, or the first selected element with text. */
	const textColorSource = $derived(formatTarget ?? selectedElements.find(holdsText))
	/** The line whose label the style bar's label background acts on. */
	const labelTarget = $derived(formatTarget && isPath(formatTarget) ? formatTarget : null)
	/** A tool that makes a text box (a table is one). */
	const textTool = $derived(tool === 'text' || tool === 'table')
	const textColorValue = $derived(
		textColorSource ? (textColorOf(textColorSource) ?? '') : textTool && style.textColor !== 'default' ? style.textColor : ''
	)

	// ── Formatting without editing ─────────────────────────────────────────────
	//
	// While one element with text is selected (and not being edited), a hidden Obsidian editor holds its
	// text with all of it selected, and is Obsidian's active editor. The text bar's options and Obsidian's
	// own hotkeys (Ctrl/Cmd+B, I…) act on it, as in a note; each change is saved to the element at once.
	// → GOTCHA: as in `mountTextEditor`, everything the editor calls back runs untracked, or the effect
	//   below would re-run on its own writes.

	/**
	 * Whether two texts are the same, line breaks aside: the editor writes `\n`, while text pasted on
	 * Windows can hold `\r\n`. (Compared exactly, the two would keep re-syncing, and each re-sync was saved
	 * as a change, so undo could never get past it.)
	 */
	const sameText = (a: string, b: string) => a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n')
	/** Set while the hidden editor takes the element's text: its update isn't a change to save. */
	let syncing = false

	/** The hidden editor, and the element whose text it holds. */
	let formatter: TextEditor | null = $state.raw(null)
	let formatterFor = ''
	/** Counts its updates, so the bar shows the text's formatting. */
	let formatterVersion = $state(0)
	let formatterHost: HTMLElement | undefined = $state()
	/** What it's for: one selected element with text, not being edited. (Empty text: the bar opens the editor instead.) */
	const formatterTarget = $derived(!editing && single && holdsText(single) && hasWords(single.text) ? single : null)

	$effect(() => {
		const host = formatterHost
		const id = formatterTarget?.id
		const text = formatterTarget?.text ?? ''
		untrack(() => syncFormatter(host, id, text))
	})

	/** Keeps the hidden editor on the target's text: a new one for another element, the text replaced for the same one. */
	function syncFormatter(host: HTMLElement | undefined, id: string | undefined, text: string) {
		if (!host || !id || plainField || !session.host.createTextEditor) {
			closeFormatter()
			return
		}
		const open = formatter
		if (open && formatterFor === id) {
			// (Changed from elsewhere, an undo say; its own changes are already the element's.)
			if (!sameText(open.view.state.doc.toString(), text)) {
				syncing = true
				try {
					open.setText(text)
					open.select(true)
				} finally {
					syncing = false
				}
			}
			return
		}
		closeFormatter()
		const created = session.host.createTextEditor(host, {
			value: text,
			onUpdate: (next, change) => untrack(() => onFormatted(id, next, change.docChanged)),
			onDone: () => {}
		})
		if (!created) {
			plainField = true
			return
		}
		formatter = created
		formatterFor = id
		created.select(true)
		if (root?.contains(root.ownerDocument.activeElement)) created.activate()
	}

	/** A change in the hidden editor: saved to its element, and everything selected again for the next format. */
	function onFormatted(id: string, text: string, docChanged: boolean) {
		formatterVersion++
		if (!docChanged || syncing) return
		const el = elements.find((x) => x.id === id)
		if (!el || sameText(el.text ?? '', text)) return
		commit(update(elements, new Set([id]), (x) => ({ ...x, text })))
		const current = formatter
		// (Not from inside the editor's own update.)
		queueMicrotask(() => {
			if (formatter === current && formatterFor === id) current?.select(true)
		})
	}

	function closeFormatter() {
		formatter?.destroy()
		formatter = null
		formatterFor = ''
	}

	/** Focus coming into the drawing makes the hidden editor Obsidian's active one again (hotkeys act on it). */
	function onFocusIn() {
		if (!editing) formatter?.activate()
	}

	/** Focus leaving the drawing (into the note around it, say): hotkeys are the note's again. */
	function onFocusOut(e: FocusEvent) {
		if (!root?.contains(e.relatedTarget as Node | null)) formatter?.deactivate()
	}

	/** The table cell being edited, for the table bar (as in notes: only while a table is being edited). */
	const tableCell = $derived.by(() => {
		void editorVersion
		void tableVersion
		return editing ? (textEditor?.tableCell() ?? null) : null
	})

	/**
	 * Each table option's state for the cell or the selected cells.
	 * → GOTCHA: read the counters here too. Selecting cells keeps the same cell (the same object, so
	 *   `tableCell` doesn't change); only the table's selection does, which nothing here can see.
	 */
	const tableStates = $derived.by(() => {
		void editorVersion
		void tableVersion
		const cell = tableCell
		return cell ? new Map(tableOptions.flat().map((option) => [option, tableOptionState(cell, option)])) : null
	})
	const anyTableActive = $derived(!!tableStates && [...tableStates.values()].some((state) => state.active))

	function runTable(option: TableOption) {
		const cell = textEditor?.tableCell()
		if (cell) runTableOption(cell, option)
		tableVersion++
	}

	/**
	 * The table style bar (fill, borders, numbers, merge, …), as in notes, one row above the table bar. The text
	 * box keeps its cells' rules at the end of its own Markdown (`ownSection`), not in the note.
	 */
	let tableStyleBar: TableStyleBar | null = null
	function mountTableStyleBar(host: HTMLElement) {
		const bar = new TableStyleBar(host.ownerDocument, {
			view: () => textEditor?.view ?? null,
			cell: () => (editing ? (textEditor?.tableCell() ?? null) : null),
			hover: () => session.options.menusOnHover,
			showActive: () => session.options.showActiveStyle,
			ownSection: true
		})
		host.append(bar.dom)
		tableStyleBar = bar
		// (Untracked: what it reads would otherwise make the attachment rebuild the bar, dropping a held painter.)
		untrack(() => bar.refresh())
		return () => {
			bar.destroy()
			if (tableStyleBar === bar) tableStyleBar = null
		}
	}
	// (Its buttons follow the cell and the selection, as the table bar's do.)
	$effect(() => {
		void editorVersion
		void tableVersion
		void tableCell
		tableStyleBar?.refresh()
	})

	/** The editor the bar's options act on: the one being edited, or the hidden one. */
	const formatView = $derived.by(() => textEditor?.view ?? formatter?.view ?? null)

	/** The formatting at the editor's selection, as the notes' bar shows it (all of the text, when not editing). */
	const formatting = $derived.by(() => {
		void editorVersion
		void formatterVersion
		return formatView ? formatState(formatView.state) : null
	})

	/**
	 * Options each kind of text doesn't get: a line's label is a short line (no comments, headings, lists,
	 * quotes or callouts), and a shape's label has no quotes or callouts. Text boxes get them all.
	 */
	const notFor: Record<'line' | 'shape' | 'text', readonly string[]> = {
		line: ['comment', 'heading', 'bullet-list', 'numbered-list', 'task', 'quote', 'callout'],
		shape: ['quote', 'callout'],
		text: []
	}
	const formatKind = $derived(!formatTarget ? 'text' : isPath(formatTarget) ? 'line' : formatTarget.type === 'text' ? 'text' : 'shape')

	/** The notes' formatting options for this kind of text, but text colour (a drawing's own button covers both kinds). */
	const noteFormats = $derived(formatItems.filter((item) => item.id !== 'color' && (!item.textStyles || session.options.textStyles) && !notFor[formatKind].includes(item.id)))

	/**
	 * Wires one of the notes' formatting options. Not editing, a click opens the editor on the selected
	 * text (all of it selected) first; options with a menu then open it.
	 */
	const formatButton = (item: FormatItem) => (button: HTMLElement) => {
		if (item.icon) setIcon(button, item.icon)
		else button.replaceChildren(createSpan({ cls: 'oxidian-format-glyph', text: item.glyph ?? '' }))
		const view = formatView
		if (view) {
			const state = () => formatState(view.state)
			return menus.attach(button, {
				menu: item.menu && (() => item.menu!(view, state())),
				run: item.menu ? undefined : () => item.run?.(view, state()),
				clear: item.clear && (() => item.clear!(view, state()))
			})
		}
		// (No text yet: the editor opens, to type the text into.)
		return menus.attach(button, {
			run: () => {
				const opened = editorForFormatting()
				if (!opened) return
				// Wired again for the open editor by now: its click opens the menu.
				if (item.menu) queueMicrotask(() => button.click())
				else item.run?.(opened, formatState(opened.state))
			}
		})
	}


	function deleteSelected() {
		if (!selected.size) return
		// An idea goes with what branches from it; deleting one idea selects the next one (the sibling after
		// it, else before it, else its parent), so Delete can be pressed again.
		const next = singleIdea ? neighbourOf(elements, singleIdea.id) : null
		commit(remove(elements, withIdeas(elements, selected)))
		selected = next && elements.some((el) => el.id === next) ? new Set([next]) : new Set()
	}

	/**
	 * Delete, Backspace and the menu's *Delete*: the selection, and the host's marks selected with it
	 * (`DrawingHost.marks`), as one undo step. (Not a cut's: the host's marks aren't copied, so they stay.)
	 */
	function deleteSelectedAndMarks() {
		const deleteOwn = () => {
			const had = selected.size > 0
			deleteSelected()
			return had
		}
		if (!deleteWithHostMarks(history, deleteOwn, readOnly ? undefined : host.marks)) return
		chartEditRemembered = false
		historyVersion++
	}

	/** What copying, cutting or duplicating the selection takes: it, and the ideas branching from its ideas. */
	function selectionWithIdeas(): DrawingElement[] {
		// (Never a comment pin: those on copied shapes come along through `copiesWithPins`.)
		return copiedElements(elements, withIdeas(elements, selected))
	}

	/** What a copy or a cut puts on the clipboard: `selectionWithIdeas`, moved parts of a page with a link to their source. */
	const copiedSelection = () => copiedPieces(selectionWithIdeas(), host.pieces)

	function duplicateSelected() {
		if (!selected.size) return
		const source = selectionWithIdeas()
		// The pins on what's duplicated come along under new threads, whose lines the host's comments copy
		// (after the shapes, so `made[i]` is still the copy of `source[i]`).
		const comments = host.comments?.writable() ? host.comments : null
		const copied = comments ? copiesWithPins([...source, ...pinsOn(elements, new Set(source.map((el) => el.id)))], 20, 20) : null
		// (A host keeping pins itself gets them handed over, to add after their lines: `pinsHandedOver`.)
		// (A copy of "Step 1" is "Step 2", as in Excalidraw: `numberedCopies`.)
		const { elements: made, pins } = pinsHandedOver(numberedCopies(copied?.elements ?? copies(source, 20, 20)).map(hostCreated), comments?.ownPins)
		commit([...elements, ...made])
		if (comments && copied?.threads.size) comments.copied({ threads: copied.threads, kept: copied.kept, ...(pins.length ? { pins } : {}) })
		// (The copies of what was selected; ideas copied along with them aren't.)
		const copyOf = new Map(source.map((el, i) => [el.id, made[i].id]))
		selected = new Set([...selected].map((id) => copyOf.get(id)!).filter(Boolean))
	}

	/** The one idea selected, if that's what's selected. */
	const singleIdea = $derived(single && mindOf(single) ? (single as BoxElement) : null)
	/** Only ideas selected: they size and turn with their map, so they have no handles. */
	const ideasOnly = $derived(selectedElements.length > 0 && selectedElements.every((el) => !!mindOf(el)))
	/** A map an idea selected belongs to: its look is in the style bar. */
	const mindSelected = $derived.by(() => {
		const idea = selectedElements.find((el) => mindOf(el))
		if (!idea) return null
		const tree = treeOf(mindTrees(elements), idea.id)
		return tree ? { id: idea.id, look: tree.look, rootId: tree.root.id } : null
	})

	/**
	 * A new idea branching from `parentId`, its text edited at once (one undo step with what's typed).
	 *
	 * @param options.after - One of its ideas: the new one goes just after it.
	 * @param options.side - Which side of the root, for a first idea in the `map` layout.
	 */
	function addIdeaTo(parentId: string, options: { after?: string; before?: string; side?: 'left' | 'right' } = {}) {
		const id = newId()
		const next = addIdea(elements, parentId, id, measureIdea, options)
		if (!next) return
		remember()
		elements = reroute(next.map((el) => (el.id === id ? hostCreated(el) : el)))
		startEditing(id, true)
		revealIdea(id)
	}

	/**
	 * What of a drag can be dropped on an idea to branch from it: the ideas dragged (not those going along
	 * with their parent), or one shape dragged alone. Shapes dragged with others stay as they are, so moving
	 * a diagram across a map doesn't turn it into ideas.
	 */
	function joiners(from: readonly DrawingElement[], moved: ReadonlySet<string>): string[] {
		const byId = new Map(from.map((el) => [el.id, el]))
		const tops = [...moved].filter((id) => {
			const el = byId.get(id)
			const parent = el && mindOf(el)?.parent
			return el && canBeIdea(el) && !(parent && moved.has(parent))
		})
		const ideas = tops.filter((id) => mindOf(byId.get(id)!))
		return ideas.length ? ideas : moved.size === 1 ? tops : []
	}

	/** How near an idea's growing side a dragged idea must be dropped to branch from it, in drawing units. */
	const dropReach = 160

	/**
	 * The idea what's being dragged would branch from, dropped now: the idea under the pointer; or else,
	 * for ideas (a whole map dragged by its root too, joining another map; not plain shapes), the nearest
	 * idea whose ideas grow towards the pointer.
	 */
	function ideaUnder(world: Point, moving: ReadonlySet<string>, before: readonly DrawingElement[]): { id: string; from: Point | null; to: Point } | null {
		const tops = joiners(elements, moving)
		if (!tops.length) return null
		const point = { x: world.x, y: world.y, w: 0, h: 0 }
		for (let i = shown.length - 1; i >= 0; i--) {
			const el = shown[i]
			if (!moving.has(el.id) && mindOf(el) && contains(boundsOf(el), point)) return { id: el.id, from: null, to: world }
		}
		// (Ideas, whole maps too, by their root: plain shapes only join dropped right on an idea.)
		const byId = new Map(elements.map((el) => [el.id, el]))
		if (!tops.every((id) => mindOf(byId.get(id)!))) return null
		// (Still over where the one idea dragged was: that's a reorder, or a wobbly click, never a new parent.)
		const was = tops.length === 1 ? before.find((el) => el.id === tops[0]) : undefined
		// (A whole map joins another only brought close: maps are often placed side by side.)
		const wholeMap = tops.some((id) => !mindOf(byId.get(id)!)?.parent)
		const near = nearestParent(shown, moving, world, wholeMap ? dropReach / 3 : dropReach, was)
		return near ? { id: near.id, from: near.from, to: world } : null
	}

	/**
	 * Where dragged shapes end up, for mind maps: dropped on an idea they branch from it (last); dropped
	 * near one, they branch from it, placed among its ideas by where they were dropped; an idea dropped far
	 * from any goes back among its siblings.
	 */
	function dropIdeas(next: DrawingElement[], moved: ReadonlySet<string>, drop: { id: string; from: Point | null } | null, at: Point): DrawingElement[] {
		const byId = new Map(next.map((el) => [el.id, el]))
		const tops = joiners(next, moved)
		// (Near its own parent again: it stays its idea, only its place among its siblings can change.)
		const ownParent = tops.length === 1 ? mindOf(byId.get(tops[0])!)?.parent : undefined
		if (drop && tops.length && !(drop.from && drop.id === ownParent)) {
			const attached = attach(next, tops, drop.id, measureIdea, at)
			return drop.from && tops.length === 1 ? reorder(attached, tops[0], at, measureIdea) : attached
		}
		const ideas = tops.filter((id) => mindOf(byId.get(id)!))
		if (ideas.length !== 1 || !mindOf(byId.get(ideas[0])!)?.parent) return next
		const el = byId.get(ideas[0])!
		return reorder(next, el.id, { x: el.x + el.w / 2, y: el.y + el.h / 2 }, measureIdea)
	}

	/** Changes the look of the selected idea's map. */
	/**
	 * The selected map back to the default look (the settings'): only what differs, so ideas aren't restyled (losing
	 * colours set on them) for a choice that's already the default.
	 */
	function resetLook() {
		if (!mindSelected) return
		const defaults = session.options.mapDefaults.look
		const now = mindSelected.look
		const change = Object.fromEntries((Object.keys(defaults) as (keyof MindLook)[]).filter((key) => now[key] !== defaults[key]).map((key) => [key, defaults[key]])) as Partial<MindLook>
		if (Object.keys(change).length) changeLook(change)
	}

	function changeLook(change: Partial<MindLook>) {
		if (!mindSelected) return
		commit(setLook(elements, mindSelected.id, change, measureIdea, session.options.mapDefaults.colour))
	}

	/**
	 * Keys on a selected idea (not being edited):
	 * - Tab (or Insert): an idea branching from it. Shift+Tab: it moves up a level. Enter: the next idea after it;
	 *   Shift+Enter: one before it.
	 * - Arrows: to the next idea that way. Alt+arrows: it moves (as while editing). Shift+arrows nudge it.
	 * - Space or F2: edit its text. Typing: its text replaced by what's typed.
	 * (Delete, Ctrl/Cmd+/ and the rest are the canvas's own: `onKeyDown`, `shortcut`.)
	 *
	 * @returns Whether the key was used.
	 */
	function onIdeaKey(e: KeyboardEvent, idea: BoxElement): boolean {
		const parent = mindOf(idea)?.parent
		const hasParent = !!parent && elements.some((el) => el.id === parent)
		if (e.altKey) {
			if (!e.key.startsWith('Arrow')) return false
			const next = restructured(idea.id, e.key)
			if (next !== elements) commit(next)
			return true
		}
		switch (e.key) {
			case 'Insert':
				// (As Tab: Insert adds an idea in XMind and MindManager.)
				addIdeaTo(idea.id)
				return true
			case 'Tab':
				if (e.shiftKey) {
					const next = outdent(elements, idea.id, measureIdea)
					if (next !== elements) commit(next)
				} else addIdeaTo(idea.id)
				return true
			case 'Enter':
				if (!hasParent) addIdeaTo(idea.id)
				else addIdeaTo(parent!, e.shiftKey ? { before: idea.id } : { after: idea.id })
				return true
			case ' ':
			case 'F2':
				editIdea(idea.id, 'end')
				return true
			case 'ArrowLeft':
			case 'ArrowRight':
			case 'ArrowUp':
			case 'ArrowDown': {
				// (Shift with an arrow still nudges it, in the free layout.)
				if (e.shiftKey) return false
				const next = ideaToward(shown, idea.id, e.key.slice(5).toLowerCase() as 'left' | 'right' | 'up' | 'down')
				if (next) {
					selected = new Set([next])
					revealIdea(next)
				}
				return true
			}
		}
		// A letter, number or sign typed: the idea's text, replaced by it (as in other mind map apps).
		if (e.key.length === 1) {
			editIdea(idea.id, 'end')
			editText = e.key
			return true
		}
		return false
	}

	/**
	 * Gives the selected elements a style, and the next ones made.
	 * @param own - what an element takes of its own instead, where one value isn't right for all (its colour, faded)
	 */
	function setStyle(change: Partial<DrawingElement>, own?: (el: DrawingElement) => Partial<DrawingElement>) {
		for (const [key, value] of Object.entries(change)) if (key in style) (style as Record<string, unknown>)[key] = value
		if (!selected.size) {
			rememberToolStyle(change)
			return
		}
		// (A mind map idea's new colour goes to its branch: `followColours`.)
		const recolour = (next: DrawingElement[]) => ('stroke' in change ? followColours(elements, next, selected) : next)
		commit(
			recolour(update(elements, selected, (el) => {
				// (Images, charts and plots have no line, fill or text to style; icons only a line colour and width.)
				if (isImage(el) || isGraph(el) || isEmbed(el) || isPiece(el)) return el
				if (isIcon(el)) return { ...el, ...iconStyle(el.icon ?? '', { ...change, ...own?.(el) }) }
				const next: Record<string, unknown> = { ...el, ...change, ...own?.(el) }
				// (A line's colour is the shapes' selected: a text box's `stroke` is its text's, which has a menu of its own.)
				if (el.type === 'text' && 'stroke' in change) next.stroke = el.stroke
				if (isStroke(el) && 'strokeWidth' in change) {
					// (Selected with lines and shapes, in the drawing's units as theirs; strokes alone get a pen size, `setWidth`.)
					next.size = change.strokeWidth! * 2
					delete next.strokeWidth
				}
				// (A pen stroke can be filled, as a shape is; a highlighter can't.)
				if (isStroke(el) && el.highlighter && 'fill' in change) delete next.fill
				// Width sources and brush are only strokes'.
				if (!isStroke(el)) for (const key of ['widthBy', 'brush', 'fadeBy']) if (key in change) delete next[key]
				if (next.brush === 'clean') delete next.brush
				// (Opacity by pressure is only for a stroke that has pressure to follow: any other keeps the look it has.)
				if (isStroke(el) && change.fadeBy && !hasPressure(el)) Object.assign(next, { widthBy: el.widthBy, fadeBy: undefined })
				if (!next.widthBy) delete next.widthBy
				if (!next.fadeBy) delete next.fadeBy
				if (next.strokeStyle === 'solid') delete next.strokeStyle
				// (Pen strokes end as their ink does; text has no line.)
				if (next.strokeEdges === 'round' || isStroke(el) || el.type === 'text') delete next.strokeEdges
				// Dashes only move on dashed lines; heads, routes, avoiding and jumps are for lines.
				if (next.flow === 0 || !next.strokeStyle || isStroke(el)) delete next.flow
				if (!isPath(el)) for (const key of ['startHead', 'endHead', 'route', 'avoid', 'jump', 'labelStyle', 'labelFill']) if (key in change) delete next[key]
				if (next.route === 'straight') delete next.route
				if (next.avoid === false) delete next.avoid
				if (next.jump === false) delete next.jump
				if (next.labelStyle === defaultLabelStyle) delete next.labelStyle
				if (next.labelFill === undefined) delete next.labelFill
				if (next.startHead === 'none') delete next.startHead
				if (next.endHead === 'none') delete next.endHead
				// (Text boxes are as tall as their text; labels default to the middle.)
				if ('valign' in change && (el.type === 'text' || next.valign === 'middle')) delete next.valign
				if (!isBox(el) || el.type === 'frame') {
					if ('align' in change) delete next.align
					if ('valign' in change) delete next.valign
				}
				return next as DrawingElement
			}))
		)
	}

	function setBinding(key: BindableKey, expression: string) {
		if (!single) return
		const id = single.id
		commit(
			update(elements, new Set([id]), (el) => {
				const bind = { ...(el.bind ?? {}) }
				if (expression.trim()) bind[key] = expression.trim()
				else delete bind[key]
				const next = { ...el, bind }
				if (!Object.keys(bind).length) delete (next as Record<string, unknown>).bind
				return next
			})
		)
		session.valuesVersion++
	}

	function nextFrameName() {
		let n = elements.filter((el) => el.type === 'frame').length + 1
		while (frameNamed(elements, `Frame ${n}`)) n++
		return `Frame ${n}`
	}

	let renaming: string | null = $state(null)
	let renameText = $state('')
	/** The frame's name as it was when it was opened: left as that, it stays what it is by now. */
	let openedName = ''
	function renameFrame(id: string) {
		const el = elements.find((x) => x.id === id)
		if (!el) return
		renaming = id
		renameText = openedName = typeof el.name === 'string' ? el.name : ''
	}
	/**
	 * The name's field takes the focus as it opens, its text selected.
	 * → GOTCHA: `autofocus` does nothing for a field added after the page loaded (as for `focusField`): the name
	 *   couldn't be typed, and every key was dead, as the editor leaves its keys to the field while it's open.
	 */
	const takeFocus = (field: HTMLInputElement) => {
		field.focus({ preventScroll: true })
		field.select()
	}
	function finishRename() {
		const id = renaming
		renaming = null
		const el = elements.find((x) => x.id === id)
		if (!id || !el) return
		// (Deleted elsewhere while its name was open: it is gone here too, unless it has another name now. Undoing that, it is gone.)
		const before = lastSaved.elements.some((x) => x.id === id) ? elements : elements.filter((x) => x.id !== id)
		const name = renameText === openedName ? '' : frameNameTyped()
		if (!name || name === el.name || readOnly) {
			if (before === elements) return
			elements = before
			selected = new Set([...selected].filter((x) => x !== id))
			return
		}
		const old = typeof el.name === 'string' ? el.name.trim() : ''
		commit(update(elements, new Set([id]), (x) => ({ ...x, name })), before)
		if (old && old.toLowerCase() !== name.toLowerCase()) session.host.frameRenamed?.(old, name)
	}

	/** The name typed for a frame, without what a name can't have (said when there was some). */
	function frameNameTyped(): string {
		const typed = renameText.trim()
		const name = typed.replace(new RegExp(unsafeFrameName.source, 'g'), '').trim()
		if (name !== typed) {
			new Notice(
				name
					? 'Oxidian: frame names can’t have | # ^ [ or ] (they’d break links to the frame), so those were left out.'
					: 'Oxidian: frame names can’t have | # ^ [ or ] (they’d break links to the frame), so the name wasn’t changed.'
			)
		}
		return name
	}

	function snapRect(box: Rect, handle: Handle): Rect {
		let { x, y, w, h } = box
		if (handle.includes('w')) {
			const nx = snap(x, gridSize)
			w += x - nx
			x = nx
		}
		if (handle.includes('e')) w = snap(x + w, gridSize) - x
		if (handle.includes('n')) {
			const ny = snap(y, gridSize)
			h += y - ny
			y = ny
		}
		if (handle.includes('s')) h = snap(y + h, gridSize) - y
		return { x, y, w: Math.max(1, w), h: Math.max(1, h) }
	}

	function clean<T extends DrawingElement>(el: T): T {
		const out = { ...el }
		for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key]
		return out
	}

	/** Ctrl/Cmd shortcuts; true when handled. */
	/** The selected frame's name, when it's the only thing selected and its link can be copied; else null. */
	function embeddableFrame(): string | null {
		if (single?.type !== 'frame' || !session.host.frameEmbedLink) return null
		return typeof single.name === 'string' && single.name ? single.name : null
	}

	/** "Copy embed link" (Ctrl/Cmd+Shift+C): a link to the selected frame, to show it in a note. */
	function copyFrameEmbedLink() {
		const name = embeddableFrame()
		if (!name) return
		if (unsafeFrameName.test(name)) {
			new Notice('Oxidian: this frame’s name has | # ^ [ or ], which links can’t hold. Rename the frame first.')
			return
		}
		void navigator.clipboard.writeText(session.host.frameEmbedLink!(name)).then(
			() => new Notice('Embed link copied: paste it into a note to show this frame there.'),
			(error: unknown) => console.error('[Oxidian] Drawing: could not copy the embed link', error)
		)
	}

	/**
	 * Bold or italic on the whole text of each selected element (`whole-text-format.ts`), as Markdown. Only where
	 * Obsidian's own editor can't: several texts selected, or one with no hidden editor (empty, or the plain
	 * field). False when it's Obsidian's to do, or there's no text to format.
	 */
	function formatWholeTexts(kind: WholeTextKind): boolean {
		const texts = selectedElements.filter((el) => holdsText(el) && hasWords(el.text))
		if (!texts.length || (texts.length === 1 && formatter)) return false
		const next = toggleWholeTexts(texts.map((el) => el.text ?? ''), kind)
		const byId = new Map(texts.map((el, i) => [el.id, next[i]]))
		commit(update(elements, new Set(byId.keys()), (el) => ({ ...el, text: byId.get(el.id) ?? el.text })))
		return true
	}

	/** Whether the page's selected text lies in an embed's content (copying it is the browser's, not the drawing's). */
	function selectionInEmbed(): boolean {
		const sel = root?.ownerDocument.getSelection()
		if (!sel || sel.isCollapsed || !sel.anchorNode) return false
		const at = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode.parentElement
		return !!at?.closest('.oxidian-drawing-embed-body')
	}

	function shortcut(key: string, shift: boolean): boolean {
		// Ctrl/Cmd+/ and F2 on an idea also while its text is edited: taken here, before Obsidian's own
		// hotkeys run on the open editor ("Toggle comment" would hide the idea's text; F2 renames the note).
		const ideaEdited = editing && mode === 'edit' ? elements.find((el) => el.id === editing && mindOf(el)) : undefined
		if (ideaEdited && (key === '/' || key === 'F2')) {
			if (key === 'F2') return true
			finishEditing()
			if (foldInfo.has(ideaEdited.id)) toggleFold(ideaEdited.id)
			root?.focus({ preventScroll: true })
			return true
		}
		if (mode !== 'edit' || editing || renaming || inField(root?.ownerDocument.activeElement ?? null)) return false
		// (A view the host left out: its key goes on, to the host's own or Obsidian's.)
		if ((key === "'" && !offers('grid')) || (key.toLowerCase() === 'f' && !shift && !offers('find'))) return false
		// Read only: select all and copying stay; any other key that would change the drawing is taken and does
		// nothing (handed on, Obsidian's own would act on the note's Markdown: Ctrl+D deletes a paragraph).
		// (Find and the command palette only look: they work read-only too.)
		if (readOnly && key.toLowerCase() === 'f' && !shift) {
			findOpen = true
			findAsked++
			return true
		}
		if (readOnly && (key === '/' || (key.toLowerCase() === 'p' && shift))) {
			openCommands()
			return true
		}
		// (Ordering keys change nothing read-only: handed on, as Cmd+Shift+] and [ switch tabs on a Mac.)
		if (readOnly && (key === ']' || key === '[' || key === '}' || key === '{')) return false
		if (readOnly && key.toLowerCase() !== 'a' && key.toLowerCase() !== 'c') return true
		// Keys inside an embed's content are its own (undo in an embedded sheet, select all in a note), and so
		// is copying text selected there (the drawing has the keyboard then: the text isn't focusable).
		if (root?.ownerDocument.activeElement?.closest('.oxidian-drawing-embed-body')) return false
		if (key.toLowerCase() === 'c' && selectionInEmbed()) return false
		switch (key.toLowerCase()) {
			case 'b':
			case 'i':
				return !shift && formatWholeTexts(key.toLowerCase() === 'b' ? 'bold' : 'italic')
			case '/':
				// Collapses (or opens) the selected idea's branches; anywhere else, the drawing's command palette.
				if (!singleIdea || !foldInfo.has(singleIdea.id)) {
					openCommands()
					return true
				}
				toggleFold(singleIdea.id)
				return true
			case 'f2':
				// Edits the selected idea's text (rather than renaming the note, Obsidian's F2).
				if (!singleIdea) return false
				editIdea(singleIdea.id, 'end')
				return true
			case 'c':
				// (Only with Shift: Ctrl/Cmd+C is the copy event's, below.)
				if (!shift || !embeddableFrame()) return false
				copyFrameEmbedLink()
				return true
			case 'z':
				shift ? redo() : undo()
				return true
			case 'y':
				redo()
				return true
			case 'a':
				// (While a host's tool passes presses through, select all is the background's: a page's text.)
				if (hostTool?.passThrough) return false
				selected = selectableIds(elements, hostHides)
				return true
			case 'd':
				duplicateSelected()
				return true
			case 'g':
				if (shift) commit(ungroup(elements, selected))
				else commit(group(elements, selected))
				return true
			case 'l':
				// (Ctrl/Cmd+L alone is Obsidian's "toggle checkbox": only with Shift.)
				if (!shift) return false
				lockSelected()
				return true
			case "'":
				toggleGrid()
				return true
			case 'f':
				// Find in the drawing (a host with its own Find, a PDF's, hears Ctrl/Cmd+F first).
				if (shift) return false
				findOpen = true
				// (Already open: its field takes the keys again.)
				findAsked++
				return true
			case 'p':
				if (!shift) return false
				openCommands()
				return true
			case ']':
			case '}':
				// (Shift: all the way, as Bring to front. Shift turns ] into } on many layouts.)
				if (!selected.size) return false
				commit(shift ? bringToFront(elements, selected) : bringForward(elements, selected))
				return true
			case '[':
			case '{':
				if (!selected.size) return false
				commit(shift ? sendToBack(elements, selected) : sendBackward(elements, selected))
				return true
		}
		return false
	}

	/** The grid on or off (Ctrl/Cmd+'), saved to the settings where the host can (`DrawingHost.saveSettings`). */
	function toggleGrid() {
		const grid = !session.options.grid
		session.options.grid = grid
		session.host.saveSettings?.({ grid })
	}

	/** Zen: the corners, tools and style bar hidden, the drawing alone (Alt+Z; the button left in their place, or Escape, ends it). */
	let zen = $state(false)

	// The keys stay the editor's when the focus was dropped from it (`keep-keys.ts`).
	$effect(() => {
		if (mode === 'edit' && root) return keepKeys(root, { activeView: () => host.activeView?.() ?? null })
	})

	// (Neither is in the drawing before it's ended.)
	$effect(() => holdsWork('words being typed in a drawing', () => editing !== null || renaming !== null))

	$effect(() => {
		if (mode !== 'edit') return
		session.handleShortcut = shortcut
		const finishTyping = () => {
			finishEditing()
			finishRename()
		}
		session.finishTyping = finishTyping
		return () => {
			if (session.handleShortcut === shortcut) session.handleShortcut = null
			if (session.finishTyping === finishTyping) session.finishTyping = null
		}
	})

	function onKeyDown(e: KeyboardEvent) {
		// (Keys typed into a field over the canvas are the field's: a letter picks no tool there, nor does
		// Backspace delete the selection. The editor's own panels stop theirs; a host's fields may not.)
		if (mode !== 'edit' || editing || renaming || inField(e.target)) return
		// A modifier alone means nothing here, and goes on: Obsidian listens for Ctrl/Cmd pressed over a hovered
		// link to show its preview (stopping every key below once hid that).
		if (e.key === 'Control' || e.key === 'Meta' || e.key === 'Shift' || e.key === 'Alt') return
		const mod = e.ctrlKey || e.metaKey
		const key = e.key.toLowerCase()
		if (mod && shortcut(key, e.shiftKey)) {
			e.preventDefault()
		} else if (e.altKey && !mod && !e.shiftKey && ((e.code === 'KeyZ' && offers('zen')) || (e.code === 'KeyM' && offers('minimap')) || (e.code === 'Slash' && offers('fields')))) {
			// Zen (Alt+Z), the map (Alt+M) and the position fields (Alt+/), read-only too: they only look. (By the
			// key's place: Alt+Z types Ω on a Mac.)
			e.preventDefault()
			if (e.code === 'KeyZ') zen = !zen
			else if (e.code === 'KeyM') setPanel('minimap', !panels.minimap)
			else setPanel('fields', !panels.fields)
		} else if (readOnly && e.key !== 'Escape') {
			// Read only: a bare key picks Select or Move the view, or hides or shows comments; nothing else
			// (Delete, Enter, the arrows, an idea's keys) is acted on.
			const action = !mod && !e.altKey ? bareKey(key, e.shiftKey, shownHostTools, hiddenTools, commenting) : null
			if (action) e.preventDefault()
			if (action?.kind === 'toggle-comments') host.comments?.toggle()
			else if (action) pickTool(action.tool)
		} else if (e.key === 'Delete' || e.key === 'Backspace') {
			e.preventDefault()
			// Inside an entered chart these keys mean nothing to the drawing: leave the chart rather than delete it.
			if (enteredChart) leaveChart()
			// (With nothing selected, a hovered comment pin: pins are never selected.)
			else if (!selected.size && !host.marks?.selected() && host.comments?.deleteHovered()) return void e.stopPropagation()
			else deleteSelectedAndMarks()
		} else if (e.key === 'Escape') {
			// First a tool pop-up, the selection, then the style row (as Escape closes the formatting bar), then
			// editing in place.
			if (toolMenu) {
				toolMenu = null
				e.stopPropagation()
				return
			}
			if (toolsOpen) {
				toolsOpen = false
				e.stopPropagation()
				return
			}
			// Cropping ends first (the image stays selected).
			if (cropping) {
				endCrop()
				e.stopPropagation()
				return
			}
			// An entered chart is left first (it stays selected), as a pop-up would close.
			if (enteredChart) {
				leaveChart()
				e.stopPropagation()
				return
			}
			// (Placing icons: Escape puts the tool down, and nothing more.)
			if (tool === 'icon') {
				tool = 'select'
				e.stopPropagation()
				return
			}
			if (selected.size) selected = new Set()
			else if (zen) zen = false
			else if (styleOpen && styleContext) styleOpen = false
			else session.host.done?.()
			tool = 'select'
		} else if (singleIdea && !mod && e.target === root && onIdeaKey(e, singleIdea)) {
			// (Keys on the canvas itself: a focused button of the bars keeps its Tab and Space.)
			e.preventDefault()
		} else if (e.key === 'Enter' && single && isChart(single)) {
			e.preventDefault()
			// Shift+Enter enters the chart (the keyboard's double-click), so its points can be read with the arrows.
			if (e.shiftKey) enterChart(single)
			else openChartEditor(single.id)
		} else if (e.key === 'Enter' && single && isPlot(single)) {
			e.preventDefault()
			// Shift+Enter enters the plot; Enter opens its panel.
			if (e.shiftKey) enterChart(single)
			else openPlotEditor(single.id)
		} else if (e.key === 'Enter' && single && isEmbed(single)) {
			e.preventDefault()
			void changeEmbedTarget(single.id)
		} else if (e.key === 'Enter' && single && isImage(single)) {
			e.preventDefault()
			if (cropping) endCrop()
			else startCrop(single.id)
		} else if (e.key === 'Enter' && single && isBox(single) && !isImage(single) && !isIcon(single) && !isPdfPart(single) && !isPiece(single)) {
			e.preventDefault()
			if (single.type === 'frame') renameFrame(single.id)
			else startEditing(single.id)
		} else if (e.key.startsWith('Arrow') && single && mod && !e.shiftKey && !e.altKey && isFlowShape(single)) {
			// Ctrl/Cmd+arrow: the next shape that way, joined by an arrow (`flowchart.ts`), selected.
			e.preventDefault()
			flowStep(single.id, arrowDirection(e.key))
		} else if (e.key.startsWith('Arrow') && single && e.altKey && !mod && !e.shiftKey) {
			// Alt+arrow: to the shape joined to this one that way.
			e.preventDefault()
			const next = connectedNeighbour(shown, single.id, arrowDirection(e.key))
			if (next) selected = new Set([next])
		} else if (e.key.startsWith('Arrow') && selected.size > 1 && mod && e.shiftKey) {
			// Ctrl/Cmd+Shift+arrow: lines the selection up on that side.
			e.preventDefault()
			const edges: Record<string, AlignEdge> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }
			const edge = edges[e.key] ?? 'left'
			arrange((els, ids) => alignElements(els, ids, edge))
		} else if (e.shiftKey && !mod && !e.altKey && (key === 'h' || key === 'v') && selected.size) {
			// Shift+H and Shift+V flip the selection (they'd pick Move the view or Select otherwise).
			e.preventDefault()
			arrange((els, ids) => flipElements(els, ids, key === 'h' ? 'horizontal' : 'vertical'))
		} else if (e.key.startsWith('Arrow') && selected.size) {
			e.preventDefault()
			const step = e.shiftKey ? gridSize : 1
			const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
			const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
			const before = elements
			const ids = movingIds(elements, selected)
			commit(moveBy(before, ids, dx, dy).map((el, i) => (ids.has(el.id) ? keepBound(before[i], el) : el)))
		} else if (!mod && !e.altKey) {
			// (Shift+C hides or shows comments in this pane; C alone is the Comment tool: `bareKey`.)
			const action = bareKey(key, e.shiftKey, shownHostTools, hiddenTools, commenting)
			if (action) e.preventDefault()
			if (action?.kind === 'toggle-comments') host.comments?.toggle()
			else if (action) pickTool(action.tool)
		}
		e.stopPropagation()
	}

	/** Right-click (or long-press): what can be done with the selection, or with what's under the pointer. */
	function onContextMenu(e: MouseEvent) {
		// (A press that opens a menu, Ctrl+click on a Mac too, isn't a click on a link.)
		pressedLink = null
		// Only the canvas (or the editor itself, from the keyboard); fields and buttons over it keep their own.
		if (e.target !== root && !svg?.contains(e.target as Node)) return
		e.preventDefault()
		// (Read only: every item of the menu changes the drawing.)
		if (mode !== 'edit' || readOnly) return
		// The system's own long-press menu from a palm resting while a pen writes (Android): not a request.
		if (palm.enabled && palm.pensDown && e.target !== root) return
		// Placing an icon: right-click picks another.
		if (tool === 'icon') {
			if (gesture) cancelGesture()
			void chooseIcon()
			return
		}
		if (editing) finishEditing()
		// A long-press also started a gesture with that finger or pen: the menu replaces it.
		if (gesture) cancelGesture()
		const fromKeyboard = e.target === root
		const r = svg!.getBoundingClientRect()
		const world = fromKeyboard ? toWorld(r.left + size.w / 2, r.top + size.h / 2) : toWorld(e.clientX, e.clientY)
		// A locked element under the pointer: picking skips it, so the menu offers to unlock it instead.
		let lockedHit: DrawingElement | null = null
		if (!fromKeyboard) {
			const point = { x: world.x, y: world.y, w: 0, h: 0 }
			const hit = pickAt(world, 6 / camera.zoom) ?? [...pickable].reverse().find((el) => el.type === 'frame' && contains(boundsOf(el), point))
			// As in most editors: what's under the pointer becomes the selection, unless it's already in it.
			if (hit && !selected.has(hit.id)) selected = selectionFor(elements, hit)
			else if (!hit) selected = new Set()
			// (The topmost thing under the pointer, picked or not: a locked shape inside a frame still offers Unlock.)
			// (Or a locked frame the pointer is inside, as the frame would be picked there were it not locked.)
			const top = elementAt(shown, world, 6 / camera.zoom) ?? [...shown].reverse().find((el) => el.type === 'frame' && contains(boundsOf(el), point))
			if (top?.locked) lockedHit = top
		}
		const has = selected.size > 0
		const clipboard = navigator.clipboard
		const menu = new Menu()
		menu.addItem((i) =>
			i.setTitle('Cut').setIcon('lucide-scissors').setDisabled(!has).onClick(() => {
				// (The copy records that it's a cut, so its first paste moves the pins' threads.)
				cutting = true
				try {
					copySelection()
				} finally {
					cutting = false
				}
				deleteSelected()
			})
		)
		menu.addItem((i) => i.setTitle('Copy').setIcon('lucide-copy').setDisabled(!has).onClick(copySelection))
		if (embeddableFrame()) {
			menu.addItem((i) => i.setTitle(titleWithShortcut('Copy embed link', ['Mod', 'Shift', 'C'])).setIcon('lucide-link').onClick(copyFrameEmbedLink))
		}
		menu.addItem((i) => i.setTitle('Paste').setIcon('lucide-clipboard-paste').onClick(async () => pasteText(await clipboard.readText(), world)))
		menu.addItem((i) => i.setTitle('Duplicate').setIcon('lucide-copy-plus').setDisabled(!has).onClick(duplicateSelected))
		menu.addItem((i) => i.setTitle('Delete').setIcon('lucide-trash-2').setDisabled(!has && !host.marks?.selected()).onClick(deleteSelectedAndMarks))
		if (single?.type === 'frame') {
			const frameEl = single
			menu.addSeparator()
			menu.addItem((i) => i.setTitle('Rename frame').setIcon('lucide-pencil').onClick(() => renameFrame(frameEl.id)))
		}
		if (single && isChart(single)) {
			const chartId = single.id
			menu.addSeparator()
			menu.addItem((i) => i.setTitle('Edit chart…').setIcon('lucide-chart-column').onClick(() => openChartEditor(chartId)))
		}
		if (single && isPlot(single)) {
			const plotId = single.id
			menu.addSeparator()
			menu.addItem((i) => i.setTitle('Edit plot…').setIcon('lucide-chart-spline').onClick(() => openPlotEditor(plotId)))
		}
		if (single && isImage(single)) {
			const imageId = single.id
			const cropped = isCropped(single)
			menu.addSeparator()
			menu.addItem((i) => i.setTitle(titleWithShortcut('Crop', ['Enter'])).setIcon('lucide-crop').onClick(() => startCrop(imageId)))
			if (cropped) menu.addItem((i) => i.setTitle('Show the whole picture').setIcon('lucide-maximize').onClick(() => resetCrop(imageId)))
		}
		if (single && isEmbed(single)) {
			const embed = single
			const web = isWebSrc(embed.src)
			menu.addSeparator()
			menu.addItem((i) => i.setTitle(titleWithShortcut(web ? 'Change the address…' : 'Change the note…', ['Enter'])).setIcon('lucide-replace').onClick(() => void changeEmbedTarget(embed.id)))
			menu.addItem((i) => i.setTitle(web ? 'Open in the browser' : 'Open the note').setIcon('lucide-external-link').onClick(() => openEmbedSource(embed.src, false)))
			menu.addItem((i) => i.setTitle(embed.caption ? 'Change the caption…' : 'Add a caption…').setIcon('lucide-captions').onClick(() => void askEmbedCaption()))
			menu.addItem((i) => i.setTitle(embed.header === false ? 'Show the title bar' : 'Hide the title bar').setIcon('lucide-panel-top').onClick(() => setEmbedLook({ header: embed.header === false })))
			menu.addItem((i) => i.setTitle(embed.border === false ? 'Show the border' : 'Hide the border').setIcon('lucide-square-dashed').onClick(() => setEmbedLook({ border: embed.border === false })))
			// The content's size, a step at a time (the box keeps its size; the note or page inside scales).
			const now = zoomOf(embed)
			const step = embedZooms.indexOf(now as (typeof embedZooms)[number])
			const larger = embedZooms[step + 1]
			const smaller = embedZooms[step - 1]
			if (larger) menu.addItem((i) => i.setTitle(`Larger content (${Math.round(larger * 100)}%)`).setIcon('lucide-zoom-in').onClick(() => setEmbedZoom(larger)))
			if (smaller) menu.addItem((i) => i.setTitle(`Smaller content (${Math.round(smaller * 100)}%)`).setIcon('lucide-zoom-out').onClick(() => setEmbedZoom(smaller)))
		}
		if (host.pieces && selectedElements.some(isPiece)) {
			menu.addSeparator()
			host.pieces.menu(menu, selectedElements)
		}
		if (singleIdea) {
			const idea = singleIdea
			const parent = mindOf(idea)?.parent
			const isRoot = !parent || !elements.some((el) => el.id === parent)
			const hasIdeas = elements.some((el) => mindOf(el)?.parent === idea.id)
			menu.addSeparator()
			menu.addItem((i) => i.setTitle(titleWithShortcut('Add an idea', ['Tab'])).setIcon('lucide-git-branch-plus').onClick(() => addIdeaTo(idea.id)))
			const fold = foldInfo.get(idea.id)
			if (fold) {
				const title = fold.collapsed ? `Show its ideas (${fold.under})` : 'Collapse its ideas'
				menu.addItem((i) => i.setTitle(titleWithShortcut(title, ['Mod', '/'])).setIcon(fold.collapsed ? 'lucide-chevrons-up-down' : 'lucide-chevrons-down-up').onClick(() => toggleFold(idea.id)))
			}
			if (!isRoot) {
				menu.addItem((i) => i.setTitle(titleWithShortcut('Add an idea after it', ['Enter'])).setIcon('lucide-list-plus').onClick(() => addIdeaTo(parent!, { after: idea.id })))
				menu.addItem((i) => i.setTitle(titleWithShortcut('Add an idea before it', ['Shift', 'Enter'])).setIcon('lucide-list-start').onClick(() => addIdeaTo(parent!, { before: idea.id })))
				const raised = outdent(elements, idea.id, measureIdea)
				if (raised !== elements) menu.addItem((i) => i.setTitle(titleWithShortcut('Move up a level', ['Shift', 'Tab'])).setIcon('lucide-indent-decrease').onClick(() => commit(raised)))
				menu.addItem((i) => i.setTitle('Take out of the map').setIcon('lucide-unlink').onClick(() => commit(detach(elements, idea.id, measureIdea))))
				if (hasIdeas) menu.addItem((i) => i.setTitle('Delete, keep its ideas').setIcon('lucide-list-x').onClick(() => commit(reroute(removeKeepingIdeas(elements, idea.id, measureIdea)))))
			}
		} else if (single && canBeIdea(single) && !mindOf(single)) {
			const shapeId = single.id
			menu.addSeparator()
			menu.addItem((i) =>
				i.setTitle('Start a mind map from it').setIcon('lucide-network').onClick(() => {
					const started = startMap(elements, shapeId, measureIdea, session.options.mapDefaults)
					if (started) commit(started)
				})
			)
		}
		if (single) {
			menu.addSeparator()
			shapeItems(menu, single)
		}
		if (has) {
			menu.addSeparator()
			menu.addItem((i) => i.setTitle(titleWithShortcut('Bring to front', ['Mod', 'Shift', ']'])).setIcon('lucide-bring-to-front').onClick(() => commit(bringToFront(elements, selected))))
			menu.addItem((i) => i.setTitle(titleWithShortcut('Send to back', ['Mod', 'Shift', '['])).setIcon('lucide-send-to-back').onClick(() => commit(sendToBack(elements, selected))))
			arrangeItems(menu)
			menu.addItem((i) => i.setTitle('Group').setIcon('lucide-group').setDisabled(selected.size < 2).onClick(() => commit(group(elements, selected))))
			menu.addItem((i) => i.setTitle('Ungroup').setIcon('lucide-ungroup').onClick(() => commit(ungroup(elements, selected))))
			menu.addItem((i) => i.setTitle(titleWithShortcut('Lock', ['Mod', 'Shift', 'L'])).setIcon('lucide-lock').onClick(lockSelected))
		}
		if (lockedHit) {
			const ids = selectionFor(elements, lockedHit)
			menu.addSeparator()
			menu.addItem((i) => i.setTitle('Unlock').setIcon('lucide-lock-open').onClick(() => unlock(ids)))
		}
		if (elements.some((el) => el.locked)) {
			if (!lockedHit) menu.addSeparator()
			menu.addItem((i) => i.setTitle('Unlock all').setIcon('lucide-lock-open').onClick(() => unlock(new Set(elements.filter((el) => el.locked).map((el) => el.id)))))
		}
		menu.addSeparator()
		const selectable = selectableIds(elements, hostHides)
		menu.addItem((i) => i.setTitle('Select all').setIcon('lucide-box-select').setDisabled(!selectable.size).onClick(() => (selected = selectable)))
		if (fromKeyboard) menu.showAtPosition({ x: r.left + size.w / 2, y: r.top + size.h / 2 }, root!.ownerDocument)
		else menu.showAtMouseEvent(e)
	}

	// ── Arranging (`arrange.ts`): align, distribute, flip; flowchart steps (`flowchart.ts`) ─────────────

	/** Applies an arrangement to the selection (locked ones never moved), lines attached following, as one undo step. */
	function arrange(change: (els: DrawingElement[], ids: ReadonlySet<string>) => DrawingElement[]) {
		const next = change(elements, selectableIds(elements, hostHides, [...selected]))
		if (next !== elements) commit(reroute(next))
	}

	/** Shapes a flowchart step starts from: rectangles, ellipses and diamonds (not ideas, which have their own keys). */
	const isFlowShape = (el: DrawingElement) => (el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond') && !mindOf(el)

	const arrowDirection = (key: string): FlowDirection => (key === 'ArrowLeft' ? 'left' : key === 'ArrowRight' ? 'right' : key === 'ArrowUp' ? 'up' : 'down')

	/** A new shape like `id`'s that way, joined to it by an arrow in the last arrow's look, selected (one undo step). */
	function flowStep(id: string, direction: FlowDirection) {
		const look = lineLooks().arrow ?? defaultLineLook('arrow')
		const step = nextShapeFrom(shown, id, direction, { shape: newId(), arrow: newId() }, look as Partial<PathElement>)
		if (!step) return
		commit(reroute([...elements, hostCreated(step.shape), hostCreated(step.arrow)]))
		selected = new Set([step.shape.id])
	}

	/** A submenu (Obsidian's, not in its typings), or a menu of its own opened by the item where there's none. */
	function addSubmenu(menu: Menu, title: string, icon: string, fill: (sub: Menu) => void) {
		menu.addItem((item) => {
			item.setTitle(title).setIcon(icon)
			const sub = (item as unknown as { setSubmenu?: () => Menu }).setSubmenu?.()
			if (sub) fill(sub)
			else
				item.onClick((event) => {
					const own = new Menu()
					fill(own)
					own.showAtMouseEvent(event as MouseEvent)
				})
		})
	}

	/** The right-click menu's arranging items for the selection: order, align and distribute, flip. */
	function arrangeItems(menu: Menu) {
		menu.addItem((i) => i.setTitle(titleWithShortcut('Bring forward', ['Mod', ']'])).setIcon('lucide-arrow-up').onClick(() => commit(bringForward(elements, selected))))
		menu.addItem((i) => i.setTitle(titleWithShortcut('Send backward', ['Mod', '['])).setIcon('lucide-arrow-down').onClick(() => commit(sendBackward(elements, selected))))
		const units = new Set([...selected].map((id) => elements.find((el) => el.id === id)?.groups?.at(-1) ?? id)).size
		if (units >= 2)
			addSubmenu(menu, 'Align', 'lucide-align-start-vertical', (sub) => {
				const edges: [AlignEdge, string, string][] = [
					['left', 'Left', 'lucide-align-start-vertical'],
					['center', 'Centre', 'lucide-align-center-vertical'],
					['right', 'Right', 'lucide-align-end-vertical'],
					['top', 'Top', 'lucide-align-start-horizontal'],
					['middle', 'Middle', 'lucide-align-center-horizontal'],
					['bottom', 'Bottom', 'lucide-align-end-horizontal']
				]
				for (const [edge, title, icon] of edges) sub.addItem((i) => i.setTitle(title).setIcon(icon).onClick(() => arrange((els, ids) => alignElements(els, ids, edge))))
				if (units >= 3) {
					sub.addSeparator()
					const axes: [Axis, string, string][] = [
						['horizontal', 'Space out across', 'lucide-align-horizontal-space-around'],
						['vertical', 'Space out down', 'lucide-align-vertical-space-around']
					]
					for (const [axis, title, icon] of axes) sub.addItem((i) => i.setTitle(title).setIcon(icon).onClick(() => arrange((els, ids) => distributeElements(els, ids, axis))))
				}
			})
		menu.addItem((i) => i.setTitle(titleWithShortcut('Flip across', ['Shift', 'H'])).setIcon('lucide-flip-horizontal-2').onClick(() => arrange((els, ids) => flipElements(els, ids, 'horizontal'))))
		menu.addItem((i) => i.setTitle(titleWithShortcut('Flip up and down', ['Shift', 'V'])).setIcon('lucide-flip-vertical-2').onClick(() => arrange((els, ids) => flipElements(els, ids, 'vertical'))))
	}

	/** The right-click menu's items for what the one selected element can become (another shape, a slice, a polygon, wrapped text), and its link. */
	function shapeItems(menu: Menu, el: DrawingElement) {
		if (!isComment(el)) {
			menu.addItem((i) => i.setTitle(el.linkTo ? 'Change the link…' : 'Link to another element…').setIcon('lucide-link').onClick(() => (palette = { kind: 'link', from: el.id })))
			if (el.linkTo) menu.addItem((i) => i.setTitle('Remove the link').setIcon('lucide-unlink').onClick(() => setLinkTo(el.id, null)))
		}
		const shapes = selectedElements.filter((x) => x.type === 'rectangle' || x.type === 'ellipse' || x.type === 'diamond')
		if (shapes.length && shapes.length === selectedElements.length) {
			const ids = new Set(shapes.map((x) => x.id))
			addSubmenu(menu, 'Change to', 'lucide-shapes', (sub) => {
				const types: [ShapeType, string, string][] = [
					['rectangle', 'Rectangle', 'lucide-square'],
					['ellipse', 'Ellipse', 'lucide-circle'],
					['diamond', 'Diamond', 'lucide-diamond']
				]
				for (const [type, title, icon] of types) sub.addItem((i) => i.setTitle(title).setIcon(icon).setChecked(shapes.every((x) => x.type === type)).onClick(() => commit(reroute(switchShapeType(elements, ids, type)))))
			})
		}
		if (el.type === 'ellipse') {
			const box = el as BoxElement
			const change = (fields: Partial<BoxElement>, drop: string[] = []) =>
				commit(
					update(elements, new Set([el.id]), (x) => {
						const next: Record<string, unknown> = { ...x, ...fields }
						for (const key of drop) delete next[key]
						return next as DrawingElement
					})
				)
			if (!isArc(el)) menu.addItem((i) => i.setTitle('Cut into a slice').setIcon('lucide-pie-chart').onClick(() => change({ arcFrom: 270, arcSweep: 270 })))
			else {
				menu.addItem((i) => i.setTitle(box.arcOpen ? 'Make it a slice' : 'Make it an arc').setIcon(box.arcOpen ? 'lucide-pie-chart' : 'lucide-circle-dashed').onClick(() => (box.arcOpen ? change({}, ['arcOpen']) : change({ arcOpen: true }))))
				menu.addItem((i) => i.setTitle('Make it whole').setIcon('lucide-circle').onClick(() => change({}, ['arcFrom', 'arcSweep', 'arcOpen'])))
			}
		}
		if (isPath(el)) {
			const line = el
			if (!line.closed && absolutePoints(line).length >= 3) menu.addItem((i) => i.setTitle('Close into a shape').setIcon('lucide-pentagon').onClick(() => commit(update(elements, new Set([line.id]), (x) => closePath(x as PathElement)))))
			if (line.closed) menu.addItem((i) => i.setTitle('Open the shape').setIcon('lucide-spline').onClick(() => commit(update(elements, new Set([line.id]), (x) => openPath(x as PathElement)))))
		}
		if (el.type === 'text' && hasWords(el.text)) {
			addSubmenu(menu, 'Put in a shape', 'lucide-square-dashed', (sub) => {
				const types: [ShapeType, string, string][] = [
					['rectangle', 'Rectangle', 'lucide-square'],
					['ellipse', 'Ellipse', 'lucide-circle'],
					['diamond', 'Diamond', 'lucide-diamond']
				]
				for (const [type, title, icon] of types) sub.addItem((i) => i.setTitle(title).setIcon(icon).onClick(() => commit(reroute(wrapInShape(elements, el.id, type, attachTargets())))))
			})
		} else if ((el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond') && hasWords(el.text) && !mindOf(el)) {
			menu.addItem((i) =>
				i.setTitle('Take the text out').setIcon('lucide-square-dashed').onClick(() => {
					const id = newId()
					commit(unwrapLabel(elements, el.id, id))
					selected = new Set([id])
				})
			)
		}
	}

	// ── Panels: the minimap and the position fields, remembered on this device ─────────────────────────

	const panelsKey = 'oxidian-drawing-panels'
	/** Which of the optional panels are shown (the same in every drawing on this device). */
	let panels = $state(readPanels())

	/** The panels as last left; none shown when nothing (or something unreadable) was kept. */
	function readPanels(): { minimap: boolean; fields: boolean } {
		try {
			const kept = JSON.parse(globalThis.localStorage?.getItem(panelsKey) ?? '{}') as Record<string, unknown>
			return { minimap: kept.minimap === true, fields: kept.fields === true }
		} catch (error) {
			// (A value another version wrote, or a hand edit: the default, and the next change writes it again.)
			console.warn('[Oxidian] Drawing: the panels setting could not be read; using the default.', error)
			return { minimap: false, fields: false }
		}
	}

	function setPanel(which: 'minimap' | 'fields', shown: boolean) {
		panels = { ...panels, [which]: shown }
		globalThis.localStorage?.setItem(panelsKey, JSON.stringify(panels))
	}

	/** The position fields' values: the one element's, or the selection's box (no angle unless all share one). */
	const fieldValues: FieldValues | null = $derived.by(() => {
		if (!selectedElements.length) return null
		if (selectedElements.length === 1) {
			const el = shownById.get(selectedElements[0].id) ?? selectedElements[0]
			return { x: el.x, y: el.y, w: el.w, h: el.h, angle: isPath(el) ? null : (el.angle ?? 0) }
		}
		const box = unionOf(selectedElements.map((el) => boundsOf(shownById.get(el.id) ?? el)))
		if (!box) return null
		const angles = new Set(selectedElements.map((el) => el.angle ?? 0))
		return { x: box.x, y: box.y, w: box.w, h: box.h, angle: angles.size === 1 && !selectedElements.some(isPath) ? [...angles][0] : null }
	})

	/** A field typed into: the element (or, for X and Y, the whole selection) moved, sized or turned. */
	function setField(key: FieldKey, value: number) {
		const now = fieldValues
		if (!now || readOnly) return
		const ids = movingIds(elements, selectableIds(elements, hostHides, [...selected]))
		if (key === 'x' || key === 'y') {
			const delta = value - (now[key] ?? value)
			commit(reroute(moveBy(elements, ids, key === 'x' ? delta : 0, key === 'y' ? delta : 0)))
			return
		}
		if (key === 'angle') {
			// (Only what's selected turns: not what's in a selected frame, nor a selected idea's branches.)
			const turning = selectableIds(elements, hostHides, [...selected])
			commit(reroute(update(elements, turning, (el) => (isPath(el) ? el : turned(el, center(el), value - (el.angle ?? 0))))))
			return
		}
		// (Width and height: one element only, from its top left; a size of at least 1.)
		const one = single
		if (!one) return
		const size = Math.max(1, value)
		commit(reroute(update(elements, new Set([one.id]), (el) => fitTo(el, { x: el.x, y: el.y, w: key === 'w' ? size : el.w, h: key === 'h' ? size : el.h }))))
	}

	// ── Find in the drawing (Ctrl/Cmd+F) ──────────────────────────────────────────────────────────

	let findOpen = $state(false)
	/** Counts Ctrl/Cmd+F presses, so one while the bar is open puts the cursor back in it. */
	let findAsked = $state(0)
	let findQuery = $state('')
	let findIndex = $state(-1)
	const findMatches = $derived(findOpen ? searchMatches(shown, findQuery) : [])

	/** Shows the match `index` steps on (back with a negative step), as a link does: centred, and selected. */
	function stepFind(step: 1 | -1) {
		const count = findMatches.length
		if (!count) return
		findIndex = findIndex < 0 ? (step > 0 ? 0 : count - 1) : (findIndex + step + count) % count
		goToLinked(findMatches[findIndex])
	}

	function closeFind() {
		findOpen = false
		findIndex = -1
		root?.focus({ preventScroll: true })
	}

	// ── The command palette (Ctrl/Cmd+/ or Ctrl/Cmd+Shift+P) ─────────────────────────────────────────

	/** What the palette lists: the drawing's commands, or (linking) what the selected element can link to. */
	let palette = $state<{ kind: 'commands' } | { kind: 'link'; from: string } | null>(null)
	const recentKey = 'oxidian-drawing-recent-commands'
	let recentCommands = $state<string[]>(readRecent())

	function readRecent(): string[] {
		try {
			const kept = JSON.parse(globalThis.localStorage?.getItem(recentKey) ?? '[]') as unknown
			return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string').slice(0, 20) : []
		} catch (error) {
			console.warn('[Oxidian] Drawing: the recent commands could not be read; starting afresh.', error)
			return []
		}
	}

	function openCommands() {
		if (mode !== 'edit') return
		if (editing) finishEditing()
		palette = { kind: 'commands' }
	}

	function closePalette() {
		palette = null
		root?.focus({ preventScroll: true })
	}

	/** A command: what the palette shows, and what it does. */
	interface CanvasCommand extends DrawingCommand {
		does: () => void
	}

	/** Every command the palette offers now, those for the selection marked relevant. */
	function canvasCommands(): CanvasCommand[] {
		const has = selected.size > 0
		const several = selected.size > 1
		const out: CanvasCommand[] = []
		const add = (id: string, title: string, icon: string, does: () => void, options: { shortcut?: string; relevant?: boolean; disabled?: boolean } = {}) => out.push({ id, title, icon, does, ...options })
		const mod = Platform.isMacOS ? '⌘' : 'Ctrl+'
		for (const t of tools) {
			if (hiddenTools.includes(t.id) || (readOnly && !looksOnly(t.id))) continue
			add(`tool:${t.id}`, `Tool: ${t.label}`, t.icon, () => pickTool(t.id), { shortcut: t.key?.toUpperCase() })
		}
		if (!readOnly) {
			add('undo', 'Undo', 'lucide-undo-2', undo, { shortcut: `${mod}Z` })
			add('redo', 'Redo', 'lucide-redo-2', redo, { shortcut: `${mod}Shift+Z` })
			add('duplicate', 'Duplicate', 'lucide-copy-plus', duplicateSelected, { shortcut: `${mod}D`, relevant: has, disabled: !has })
			add('delete', 'Delete', 'lucide-trash-2', deleteSelectedAndMarks, { shortcut: 'Delete', relevant: has, disabled: !has })
			add('group', 'Group', 'lucide-group', () => commit(group(elements, selected)), { shortcut: `${mod}G`, relevant: several, disabled: !several })
			add('ungroup', 'Ungroup', 'lucide-ungroup', () => commit(ungroup(elements, selected)), { shortcut: `${mod}Shift+G`, relevant: has, disabled: !has })
			add('lock', 'Lock', 'lucide-lock', lockSelected, { shortcut: `${mod}Shift+L`, relevant: has, disabled: !has })
			add('unlock-all', 'Unlock all', 'lucide-lock-open', () => unlock(new Set(elements.filter((el) => el.locked).map((el) => el.id))), { disabled: !elements.some((el) => el.locked) })
			add('forward', 'Bring forward', 'lucide-arrow-up', () => commit(bringForward(elements, selected)), { shortcut: `${mod}]`, relevant: has, disabled: !has })
			add('backward', 'Send backward', 'lucide-arrow-down', () => commit(sendBackward(elements, selected)), { shortcut: `${mod}[`, relevant: has, disabled: !has })
			add('front', 'Bring to front', 'lucide-bring-to-front', () => commit(bringToFront(elements, selected)), { shortcut: `${mod}Shift+]`, relevant: has, disabled: !has })
			add('back', 'Send to back', 'lucide-send-to-back', () => commit(sendToBack(elements, selected)), { shortcut: `${mod}Shift+[`, relevant: has, disabled: !has })
			const edges: [AlignEdge, string][] = [['left', 'Align left'], ['center', 'Align centres'], ['right', 'Align right'], ['top', 'Align top'], ['middle', 'Align middles'], ['bottom', 'Align bottom']]
			for (const [edge, title] of edges) add(`align:${edge}`, title, 'lucide-align-center-vertical', () => arrange((els, ids) => alignElements(els, ids, edge)), { relevant: several, disabled: !several })
			add('distribute:horizontal', 'Space out across', 'lucide-align-horizontal-space-around', () => arrange((els, ids) => distributeElements(els, ids, 'horizontal')), { relevant: selected.size > 2, disabled: selected.size < 3 })
			add('distribute:vertical', 'Space out down', 'lucide-align-vertical-space-around', () => arrange((els, ids) => distributeElements(els, ids, 'vertical')), { relevant: selected.size > 2, disabled: selected.size < 3 })
			add('flip:horizontal', 'Flip across', 'lucide-flip-horizontal-2', () => arrange((els, ids) => flipElements(els, ids, 'horizontal')), { shortcut: 'Shift+H', relevant: has, disabled: !has })
			add('flip:vertical', 'Flip up and down', 'lucide-flip-vertical-2', () => arrange((els, ids) => flipElements(els, ids, 'vertical')), { shortcut: 'Shift+V', relevant: has, disabled: !has })
			const linkable = !!single && !isComment(single)
			add('link', single?.linkTo ? 'Change the link…' : 'Link to another element…', 'lucide-link', () => single && (palette = { kind: 'link', from: single.id }), { relevant: linkable, disabled: !linkable })
			if (single?.linkTo) add('unlink', 'Remove the link', 'lucide-unlink', () => setLinkTo(single.id, null), { relevant: true })
			if (offers('grid') && (session.host.saveSettings || session.options.grid)) add('grid', session.options.grid ? 'Hide the grid' : 'Show the grid', 'lucide-grid-3x3', toggleGrid, { shortcut: `${mod}'` })
		}
		if (offers('zen')) add('zen', zen ? 'Leave zen mode' : 'Zen mode: hide the tools', 'lucide-maximize', () => (zen = !zen), { shortcut: 'Alt+Z' })
		if (offers('minimap')) add('minimap', panels.minimap ? 'Hide the map' : 'Show the map of the drawing', 'lucide-map', () => setPanel('minimap', !panels.minimap), { shortcut: 'Alt+M' })
		if (offers('fields')) add('fields', panels.fields ? 'Hide position and size' : 'Show position and size', 'lucide-ruler', () => setPanel('fields', !panels.fields), { shortcut: 'Alt+/', relevant: has && !panels.fields })
		if (offers('find')) add('find', 'Find in the drawing', 'lucide-search', () => (findOpen = true), { shortcut: `${mod}F` })
		add('fit', 'Fit content', 'lucide-scan', fitView)
		if (has) add('fit-selection', 'Fit selection', 'lucide-scan-search', () => fitBox(boundsOfAll(selectedElements)), { relevant: true })
		add('zoom-100', 'Zoom to 100%', 'lucide-zoom-in', () => zoomTo(1))
		add('select-all', 'Select all', 'lucide-box-select', () => (selected = selectableIds(elements, hostHides)), { shortcut: `${mod}A` })
		return out
	}

	/** What an element can link to: every other shape, text and frame, as the palette lists them. */
	function linkCommands(from: string): CanvasCommand[] {
		return shown
			.filter((el) => el.id !== from && !isComment(el) && (isBox(el) || isPath(el)) && (el.type === 'frame' || hasWords(el.text) || isBox(el)))
			.map((el) => ({ id: el.id, title: linkTitle(el).replace(/^the /, ''), icon: el.type === 'frame' ? 'lucide-frame' : el.type === 'text' ? 'lucide-type' : 'lucide-square', does: () => setLinkTo(from, el.id) }))
	}

	const paletteCommands: CanvasCommand[] = $derived(palette ? (palette.kind === 'link' ? linkCommands(palette.from) : canvasCommands()) : [])

	function runCommand(id: string) {
		const command = paletteCommands.find((c) => c.id === id)
		const wasCommands = palette?.kind === 'commands'
		closePalette()
		if (!command || command.disabled) return
		if (wasCommands) {
			recentCommands = [id, ...recentCommands.filter((r) => r !== id)].slice(0, 20)
			globalThis.localStorage?.setItem(recentKey, JSON.stringify(recentCommands))
		}
		command.does()
	}

	// ── Links between elements (`linkTo`): a mark at the top right that shows what it links to ──────────

	/** The link marks to draw: each element linking to one that's still there, with where the mark goes (editor pixels). */
	const linkMarks = $derived.by(() => {
		if (mode !== 'edit') return []
		const marks: { id: string; target: string; title: string; x: number; y: number }[] = []
		for (const el of shown) {
			// (Not while it's selected: the mark would sit on its top right resize and rotate corner.)
			if (typeof el.linkTo !== 'string' || el.linkTo === el.id || selected.has(el.id)) continue
			const target = shownById.get(el.linkTo)
			if (!target) continue
			const b = boundsOf(el)
			marks.push({ id: el.id, target: target.id, title: linkTitle(target), x: (b.x + b.w) * camera.zoom + camera.x, y: b.y * camera.zoom + camera.y })
		}
		return marks
	})

	/** What a link names its target as: a frame's name, the start of a label or text, or its kind. */
	function linkTitle(el: DrawingElement): string {
		if (el.type === 'frame') return `the frame ${el.name ?? 'Frame'}`
		const words = plainText(el.text ?? '').trim().split('\n')[0]
		if (words) return `“${words.length > 40 ? `${words.slice(0, 39)}…` : words}”`
		return `the ${el.type}`
	}

	/** Shows a linked element: centred at this zoom, or fitted when it doesn't fit; and selected. */
	function goToLinked(id: string) {
		const target = shownById.get(id)
		if (!target) return
		const b = boundsOf(target)
		if (b.w * camera.zoom > size.w - 80 || b.h * camera.zoom > size.h - 140) fitBox(b, 20)
		else camera = { ...camera, x: size.w / 2 - (b.x + b.w / 2) * camera.zoom, y: size.h / 2 - (b.y + b.h / 2) * camera.zoom }
		if (!target.locked) selected = selectionFor(elements, target)
	}

	/** Sets (or, with null, removes) the selected element's link. */
	function setLinkTo(id: string, target: string | null) {
		commit(
			update(elements, new Set([id]), (el) => {
				const next: Record<string, unknown> = { ...el, linkTo: target ?? undefined }
				if (!target) delete next.linkTo
				return next as DrawingElement
			})
		)
	}

	// ── Locking ─────────────────────────────────────────────────────────────────

	/**
	 * Locks the selection (whole groups, as selected): it can't be selected, moved, resized or erased until
	 * unlocked from the right-click menu. It leaves the selection, which it can no longer be in.
	 */
	function lockSelected() {
		if (!selected.size || readOnly) return
		// (A frame takes what's in it along, as moving it would; pins are never locked: `setLocked`.)
		commit(setLocked(elements, movingIds(elements, selected), true))
		selected = new Set()
	}

	/** Unlocks these elements and (a frame) what's in it, as locking took them, and selects them (to move straight away). */
	function unlock(ids: ReadonlySet<string>) {
		const all = movingIds(elements, ids)
		commit(setLocked(elements, all, false))
		selected = new Set(ids)
	}

	/** A field over the canvas (properties, values, a host's form field or comment card) has the keys and clipboard to itself. */
	const inField = (target: EventTarget | null) => inFieldOf(target, root)

	/** How copies write links, for pasting into notes (`clipboard.ts`). */
	const markdownLinks: MarkdownLinks = {
		embed: (path) => session.host.embedLink?.(path) ?? `![[${path}]]`,
		get frame() {
			const host = session.host
			// (A name a link can't carry gives no embed: the frame's contents are copied instead.)
			return host.frameEmbedLink ? (name: string) => (unsafeFrameName.test(name) ? '' : host.frameEmbedLink!(name)) : undefined
		}
	}

	/** Set by `onCopy`, to tell whether a copy asked of the browser came through it. */
	let copiedByEvent = false

	/**
	 * The menu's Copy (and Cut): as Ctrl+C copies, through the copy event, so the elements go beside their
	 * Markdown under their own type; written as text only where the browser won't copy that way.
	 */
	function copySelection() {
		copiedByEvent = false
		root?.focus()
		try {
			root?.ownerDocument.execCommand('copy')
		} finally {
			if (!copiedByEvent) {
				const copied = copiedSelection()
				void navigator.clipboard.writeText(copyText(copied, markdownLinks, commentsOf(copied, cutting), cutting))
			}
		}
	}

	/** Text selected in the host's background (a PDF's pages): a copy or cut is the text's, never the shapes'. */
	const copiesBackgroundText = () => textSelectedIn(backgroundEl, root?.ownerDocument.getSelection() ?? null)

	/** Set while the menu's Cut copies, so the copy records the cut. */
	let cutting = false

	/**
	 * The comments a copy of `copied` carries (Docs/Comments (design).md → Cut and copy): the pins on them and
	 * their threads' lines, and for a cut, which cut it is and where from. Undefined without comments here.
	 */
	function commentsOf(copied: readonly DrawingElement[], cut: boolean): ClipboardComments | undefined {
		const comments = host.comments
		if (!comments) return undefined
		const pins = pinsOn(elements, new Set(copied.map((el) => el.id)))
		if (!pins.length) return undefined
		const lines = comments.linesOf([...new Set(pins.map((pin) => pin.thread))])
		return cut ? { pins, lines, cut: { token: newId() + newId(), from: comments.path } } : { pins, lines }
	}

	/** Whether a clipboard event is about text selected in an embed's content (the browser's to handle, not the drawing's). */
	function inEmbedContent(target: EventTarget | null): boolean {
		return selectionInEmbed() || !!(target as Element | null)?.closest?.('.oxidian-drawing-embed-body')
	}

	function onCopy(e: ClipboardEvent, cut = false) {
		if (mode !== 'edit' || editing || !selected.size || inField(e.target) || inEmbedContent(e.target) || copiesBackgroundText()) return
		e.preventDefault()
		const copied = copiedSelection()
		const comments = commentsOf(copied, cut || cutting)
		e.clipboardData?.setData('text/plain', copyText(copied, markdownLinks, comments, cut || cutting))
		e.clipboardData?.setData(drawingClipboardType, toClipboard(copied, comments))
		copiedByEvent = true
	}

	function onCut(e: ClipboardEvent) {
		if (mode !== 'edit' || readOnly || editing || !selected.size || inField(e.target) || inEmbedContent(e.target) || copiesBackgroundText()) return
		onCopy(e, true)
		deleteSelected()
	}

	function onPaste(e: ClipboardEvent) {
		if (mode !== 'edit' || readOnly || editing || inField(e.target) || inEmbedContent(e.target)) return
		e.preventDefault()
		const text = e.clipboardData?.getData('text/plain') ?? ''
		const own = e.clipboardData?.getData(drawingClipboardType) ?? ''
		// Office apps put a picture of what was copied beside its text (and rich text, RTF): the text is what
		// was meant there. A browser's copied image may carry its address as text too, so RTF decides it.
		const office = !!text.trim() && !!e.clipboardData?.types.includes('text/rtf')
		const pictures = office ? [] : [...(e.clipboardData?.files ?? [])].filter(isShownImage)
		if (pictures.length) void addImageFiles(pictures, undefined, true)
		else pasteText(text, undefined, own)
	}

	// ── Images ─────────────────────────────────────────────────────────────────
	//
	// Images are elements of their own (`type: 'image'`, `src` a vault path): pasted or dropped pictures
	// are saved as attachments of the note first, as a note's own pastes are.

	/** A new table: a text box holding a Markdown table, edited (cells and all) in Obsidian's editor. */
	const tableTemplate = '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |'

	/** The middle of the view, in the drawing. */
	function viewCentre(): Point {
		const r = svg!.getBoundingClientRect()
		return toWorld(r.left + size.w / 2, r.top + size.h / 2)
	}

	/** Its own size, measured by loading it (an unknown one if it won't load). */
	function imageSizeOf(url: string): Promise<{ w: number; h: number }> {
		return new Promise((resolve) => {
			const img = new Image()
			img.onload = () => resolve(initialImageSize(img.naturalWidth, img.naturalHeight))
			// (Recovered: it's still added, as a square, and shows as missing if it really can't be read.)
			img.onerror = () => resolve(initialImageSize(0, 0))
			img.src = url
		})
	}

	/** Adds images (vault paths) centred on `at` (the view's middle by default), side by side, and selects them. */
	async function addImages(paths: string[], at: Point = viewCentre()) {
		const gap = 20
		const sizes = await Promise.all(paths.map((src) => session.host.imageUrl?.(src)).map((url) => (url ? imageSizeOf(url) : initialImageSize(0, 0))))
		// Side by side, the row centred on `at`.
		let x = at.x - (sizes.reduce((sum, s) => sum + s.w, 0) + gap * Math.max(0, sizes.length - 1)) / 2
		const made: BoxElement[] = paths.map((src, i) => {
			const el: BoxElement = hostCreated({ id: newId(), type: 'image', x, y: at.y - sizes[i].h / 2, w: sizes[i].w, h: sizes[i].h, src })
			x += sizes[i].w + gap
			return el
		})
		if (!made.length) return
		commit([...elements, ...made])
		selected = new Set(made.map((el) => el.id))
		tool = 'select'
	}

	/**
	 * Saves pictures (pasted or dropped from outside Obsidian) as attachments, then adds them. Pasted ones
	 * are named as Obsidian names pastes (the browser calls every pasted picture `image.png`).
	 */
	const addImageFiles = (files: File[], at?: Point, pasted = false) => whileWorking('pictures being put in a drawing', () => saveImageFiles(files, at, pasted))

	/** (`addImageFiles`) */
	async function saveImageFiles(files: File[], at: Point | undefined, pasted: boolean) {
		if (!session.host.saveImage) return
		const paths: string[] = []
		for (const file of files) {
			try {
				const name = !pasted && isImagePath(file.name) ? file.name : pastedImageName(file.type)
				paths.push(await session.host.saveImage(await file.arrayBuffer(), name))
			} catch (error) {
				// (Reported here, where it can still be said which picture failed; the others are added.)
				console.error(`[Oxidian] Drawings: could not save the image "${file.name || 'pasted image'}".`, error)
				new Notice(`Couldn't save the image "${file.name || 'pasted image'}" to the vault.`)
			}
		}
		await addImages(paths, at)
	}

	/** The Image tool: an image picked from the vault, in the middle of the view. */
	async function addPickedImage() {
		const path = await session.host.pickImage?.()
		if (path) await addImages([path])
	}

	/** The size a new icon takes, in drawing units. */
	const iconSide = 64

	/*
		The Icon tool: an icon or emoji is picked first (`icon-picker.ts`), then placed: a faint copy follows
		the pointer, a click puts it there at `iconSide`, a drag draws its size. Shift keeps the tool to place
		another; right-click, the tool's button or its key pick another icon.
	*/
	/** Where the eraser's circle is drawn (CSS pixels in the canvas): the pointer, while it hovers or erases. */
	let eraserAt = $state<Point | null>(null)
	// The circle follows only the pointer's moves, so a tool picked by key would leave it (and the hidden
	// cursor, `is-erasing`) where it was until the mouse moved.
	$effect(() => {
		if (tool !== 'eraser') eraserAt = null
	})

	/** Keeps the eraser's circle under the pointer, while the Eraser is the tool or a pen's eraser end is down. */
	function trackEraser(e: PointerEvent) {
		const erasing = tool === 'eraser' || gesture?.kind === 'erase' || (e.pointerType === 'pen' && (e.buttons & 32) !== 0)
		// Two fingers move the view: no circle under them.
		if (!erasing || !svg || pinch) {
			eraserAt = null
			return
		}
		const r = svg.getBoundingClientRect()
		eraserAt = { x: e.clientX - r.left, y: e.clientY - r.top }
	}

	/** The icon the Icon tool places; null until one is picked. */
	let placingIcon = $state<string | null>(null)
	/** Where the pointer is over the canvas while placing (snapped as the click would be); null when it isn't. */
	let iconHover = $state<Point | null>(null)
	/** The square being dragged out for the icon. */
	let iconDraft = $state<Rect | null>(null)
	/** The picker is open (a second request, from a key held down, isn't another picker). */
	let choosingIcon = false
	$effect.pre(() => {
		if (tool !== 'icon') {
			placingIcon = null
			iconHover = null
		}
	})

	/** Asks for the icon to place; dismissed before any was picked, the tool is put down. */
	async function chooseIcon() {
		if (choosingIcon) return
		choosingIcon = true
		const icon = await session.host.pickIcon?.()
		choosingIcon = false
		root?.focus({ preventScroll: true })
		if (tool !== 'icon') return
		if (icon) placingIcon = icon
		else if (!placingIcon) tool = 'select'
	}

	/** Places the picked icon over `box`; with Shift held, the tool stays for another. */
	function placeIcon(box: Rect, icon: string, again: boolean) {
		const el: BoxElement = hostCreated({ id: newId(), type: 'icon', ...box, icon, ...iconStyle(icon, { stroke: style.stroke, strokeWidth: style.strokeWidth }) })
		commit([...elements, el])
		if (again) return
		selected = new Set([el.id])
		tool = 'select'
	}

	// ── Embeds: notes, blocks, sheets and websites (`embed.ts`, `DrawingEmbed.svelte`) ──────────────
	//
	// With the select tool an embed's content is live (`DrawingEmbed.svelte`): the wheel scrolls it, presses
	// play and tick in it and select it. Enter, a double-click on its title bar or the menu points it elsewhere.

	/** Puts an embed of `src` (a vault link or a web address) centred on `at`, selected, with its caption if any. */
	function addEmbed(src: string, at: Point = viewCentre(), caption?: string) {
		const el = newEmbed(src, at, embedSizeFor(src), undefined, caption)
		commit([...elements, el])
		selected = new Set([el.id])
		tool = 'select'
	}

	/** Notes dragged in from Obsidian's file list: shown side by side, centred on where they were dropped, selected. */
	function addEmbeds(links: string[], at: Point) {
		const gap = 24
		let x = at.x - (links.length * defaultEmbedSize.w + (links.length - 1) * gap) / 2 + defaultEmbedSize.w / 2
		const made = links.map((link) => {
			const el = newEmbed(link, { x, y: at.y })
			x += defaultEmbedSize.w + gap
			return el
		})
		commit([...elements, ...made])
		selected = new Set(made.map((el) => el.id))
		tool = 'select'
	}

	/** The "Note, block or spreadsheet" tool: asks which note and which part of it, then shows it in the view's middle. */
	async function addPickedEmbed() {
		const link = await session.host.pickEmbed?.()
		root?.focus({ preventScroll: true })
		if (link) addEmbed(link)
	}

	/** The "Website or video" tool: asks for its address, then shows it in the view's middle. */
	async function addAskedWebsite() {
		const url = await session.host.askWebAddress?.()
		root?.focus({ preventScroll: true })
		if (url) addEmbed(url)
	}

	/** The size a new embed of `src` first gets: a site's own shape (a video's 16:9), or a note's. */
	function embedSizeFor(src: string): { w: number; h: number } {
		const site = isWebSrc(src) ? webEmbed(src) : null
		return site?.size ?? defaultEmbedSize
	}

	/**
	 * A text that holds only an embed as typed (`![[Note]]`, `![caption](https://…)`) becomes that embed,
	 * so typing it shows the same as inserting it. The text's id is kept (one element, one undo step), its
	 * top left too; null for any other text.
	 */
	function embedFromText(el: DrawingElement, text: string): EmbedElement | null {
		if (el.type !== 'text' || mindOf(el)) return null
		const written: WrittenEmbed | null = writtenEmbed(text)
		if (!written || (!isWebSrc(written.src) && !session.host.renderEmbed)) return null
		const size = embedSizeFor(written.src)
		const embed = newEmbed(written.src, { x: el.x + size.w / 2, y: el.y + size.h / 2 }, size, undefined, written.caption)
		// (What the text was besides its words stays: its groups, turn, opacity, values, and fields from newer versions.)
		const { text: _text, textColor: _color, fontSize: _size, align: _align, valign: _valign, stroke: _stroke, fill: _fill, ...kept } = el
		return { ...kept, ...embed, id: el.id } as EmbedElement
	}

	/** A press in an embed's content (`DrawingEmbed.svelte`): selects it, as a press on it would, without moving it. */
	function selectEmbed(id: string, additive: boolean) {
		if (mode !== 'edit') return
		if (editing) finishEditing()
		enteredChart = null
		const el = elements.find((x) => x.id === id)
		if (!el) return
		if (!additive) {
			if (!selected.has(id) || selected.size > 1) selected = selectionFor(elements, el)
		} else {
			const next = new Set(selected)
			if (next.has(id)) next.delete(id)
			else next.add(id)
			selected = next
		}
	}

	/** Escape in an embed's content: the keyboard goes back to the drawing (the embed stays selected). */
	function releaseEmbed() {
		root?.focus({ preventScroll: true })
	}

	/**
	 * Points an embed at something else: another note or part of one (picked as when inserting), or
	 * another web address (asked for, the current one filled in). Its box, caption and look stay.
	 */
	async function changeEmbedTarget(id: string) {
		const el = elements.find((x) => x.id === id)
		if (!el || !isEmbed(el)) return
		const web = isWebSrc(el.src)
		const src = web ? await session.host.askWebAddress?.(el.src) : await session.host.pickEmbed?.()
		root?.focus({ preventScroll: true })
		if (!src || src === el.src) return
		commit(update(elements, new Set([id]), (x) => (isEmbed(x) ? { ...x, src } : x)))
	}

	/** Asks for the selected embeds' caption (the first one's filled in); a blank one removes it. One undo step. */
	async function askEmbedCaption() {
		const embeds = selectedElements.filter(isEmbed)
		if (!embeds.length || !session.host.askName) return
		const now = embeds[0].caption ?? ''
		const caption = await session.host.askName(now ? 'Change the caption' : 'Add a caption', now, { label: 'Caption', allowEmpty: true })
		root?.focus({ preventScroll: true })
		if (caption === null || caption.trim() === now) return
		setEmbedLook({ caption: caption.trim() || undefined })
	}

	/**
	 * Sets the selected embeds' caption, border or title bar, one undo step; `undefined` (or the default,
	 * shown) removes the field, so a plain embed stays plain in the file.
	 */
	function setEmbedLook(look: { caption?: string; border?: boolean; header?: boolean }) {
		commit(update(elements, selected, (el) => {
			if (!isEmbed(el)) return el
			const next: EmbedElement = { ...el, ...look }
			if (!next.caption) delete next.caption
			if (next.border !== false) delete next.border
			if (next.header !== false) delete next.header
			return next
		}))
	}

	/** Opens what an embed shows: its note (at its heading or block), or the site in the browser. */
	function openEmbedSource(src: string, newTab: PaneType | boolean) {
		session.host.openLink(src, newTab)
	}

	/** Changes the content size of the selected embeds (`embedZooms`): one undo step. */
	function setEmbedZoom(zoom: number) {
		commit(update(elements, selected, (el) => {
			if (!isEmbed(el)) return el
			const next: DrawingElement = { ...el, zoom }
			if (zoom === 1) delete next.zoom
			return next
		}))
	}

	// ── Mermaid: code made into shapes and arrows (`mermaid.ts`) ─────────────────────────────────────

	/**
	 * Mermaid code in pasted text: a ```mermaid block, or text starting with a diagram's header
	 * (`flowchart LR`, `sequenceDiagram`, `ishikawa`… — `isMermaidCode`). The code, or null when it isn't.
	 */
	function mermaidCode(text: string): { code: string; fenced: boolean } | null {
		const fenced = /^\s*(```+|~~~+)\s*mermaid[^\n]*\n([\s\S]*?)\n\s*\1\s*$/.exec(text)
		if (fenced) return { code: fenced[2], fenced: true }
		return isMermaidCode(text) ? { code: text, fenced: false } : null
	}

	/** A label's size for Mermaid's shapes: its widest line and its lines' height, as ideas are measured. */
	const measureMermaidLabel = (text: string, fontSize: number) => {
		const lines = text.split('\n')
		return { w: Math.max(0, ...lines.map((line) => measureIdea(line, fontSize))), h: lines.length * fontSize * 1.4 }
	}

	/**
	 * Mermaid code made into shapes and arrows, centred on `at`, selected. Whether it was: code that can't
	 * be read is said in a notice, unless `quiet` (pasted text that only looked like code).
	 */
	function addMermaid(code: string, at: Point = viewCentre(), quiet = false): boolean {
		let made: DrawingElement[]
		let warnings: string[] = []
		try {
			const result = mermaidToElements(code, { x: 0, y: 0 }, measureMermaidLabel)
			made = result.elements
			warnings = result.warnings
		} catch (error) {
			// Only a fault in the person's code is theirs to fix; anything else is a bug, and goes on.
			if (!(error instanceof MermaidError)) throw error
			if (!quiet) new Notice(`Couldn't make that Mermaid diagram: ${error.message}`)
			return false
		}
		const box = boundsOfAll(made)
		if (!box) return false
		const placed = copies(made, at.x - box.w / 2 - box.x, at.y - box.h / 2 - box.y)
		commit(reroute([...elements, ...placed]))
		selected = new Set(placed.map((el) => el.id))
		tool = 'select'
		if (warnings.length) new Notice(`Mermaid diagram added. ${warnings.join(' ')}`)
		return true
	}

	/** The "Mermaid diagram" tool: asks for the code, then adds its shapes in the view's middle. */
	async function addAskedMermaid() {
		const code = await session.host.askMermaid?.()
		root?.focus({ preventScroll: true })
		if (code) addMermaid(code)
	}

	// ── Cropping images (`crop.ts`) ──────────────────────────────────────────────────────────────
	//
	// Double-click, Enter or "Crop" on an image: its whole picture shows faintly around the part kept, with
	// handles on that part; dragging them (or the part itself) crops. A press elsewhere, Enter or Escape ends it.

	/** The image being cropped, by id; null when none is. */
	let cropping: { id: string } | null = $state(null)

	/** Starts cropping an image, it alone selected. */
	function startCrop(id: string) {
		if (editing) finishEditing()
		enteredChart = null
		selected = new Set([id])
		cropping = { id }
	}

	/** Ends cropping (the crop is already saved: each drag is its own undo step). */
	function endCrop() {
		cropping = null
	}

	/** Shows an image's whole picture again (its crop removed). */
	function resetCrop(id: string) {
		commit(update(elements, new Set([id]), (el) => {
			if (!isImage(el) || !isCropped(el)) return el
			return croppedTo(el, wholePictureRect(el))
		}))
	}

	// Cropping ends when the image goes, isn't selected any more, or another tool is picked.
	$effect(() => {
		const id = cropping?.id
		if (id && (mode !== 'edit' || tool !== 'select' || !selected.has(id) || !elements.some((el) => el.id === id && isImage(el)))) cropping = null
	})

	/** The crop box's handles: its corners and sides. */
	const cropHandles: CropHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

	// ── Charts ─────────────────────────────────────────────────────────────────
	//
	// A chart element answers hover (tooltips) all the time, but its presses select and drag it until it's
	// ENTERED (double-click): then legend and zoom answer too, and it keeps its presses from the canvas
	// (`DrawingChart.svelte`). A press outside it, Escape, another selection or another tool leaves it. Its
	// definition is edited in the shared chart editor, in a panel over the canvas: opened by the double-click,
	// the style bar, the right-click menu or Enter.

	/** The chart entered (interactive), by id; null when none is. */
	let enteredChart: string | null = $state(null)
	/** The chart whose editor panel is open, by id. */
	let chartEditing: string | null = $state(null)
	/** The panel's changes are already one undo step (the first change records it; later ones join it). */
	let chartEditRemembered = false

	/** Whether an event's target is inside the entered chart, or a live embed's content (its presses are its own). */
	function inEnteredChart(target: EventTarget | null): boolean {
		const el = target as Element | null
		return (!!enteredChart && !!el?.closest?.('[data-chart-entered]')) || !!el?.closest?.('.oxidian-drawing-embed-card.is-live .oxidian-drawing-embed-body')
	}

	/** Makes a chart (or a function plot) interactive, selecting it, and puts the keyboard on its plot for arrow-key reading. */
	function enterChart(el: ChartElement | PlotElement) {
		if (!selected.has(el.id)) selected = selectionFor(elements, el)
		enteredChart = el.id
		void tick().then(() => svg?.querySelector<SVGElement>('[data-chart-entered] .oxidian-chart-surface')?.focus({ preventScroll: true }))
	}

	/** Leaves the entered chart: a picture again, still selected; the keyboard goes back to the drawing. */
	function leaveChart() {
		enteredChart = null
		root?.focus({ preventScroll: true })
	}

	// The entered chart stops being entered once it isn't selected, is gone, or another tool is picked.
	$effect(() => {
		const id = enteredChart
		if (id && (mode !== 'edit' || tool !== 'select' || !selected.has(id) || !elements.some((el) => el.id === id))) enteredChart = null
	})

	/** The chart in the editor panel, as saved; undefined when the panel is closed (or its chart is gone). */
	const chartTarget = $derived.by(() => {
		const el = chartEditing ? savedById.get(chartEditing) : undefined
		return el && isChart(el) && isChartDefinition(el.chart) ? el : undefined
	})
	/** What the editor's pickers offer: the chart's columns, and the note's tables. */
	const chartChoices = $derived.by(() => {
		void session.valuesVersion
		if (!chartTarget) return null
		const context = session.chartContext
		return chartEditorChoices(chartTarget.chart, chartData(chartTarget.chart, context), context?.noteText)
	})

	// The panel closes when its chart goes (deleted, undone, or changed elsewhere).
	$effect(() => {
		if (chartEditing && !chartTarget) chartEditing = null
	})

	/** Opens the chart editor for a chart, over the canvas. A chart this version can't read can't be edited. */
	function openChartEditor(id: string) {
		const el = elements.find((x) => x.id === id)
		if (!el || !isChart(el)) return
		if (!isChartDefinition(el.chart)) {
			new Notice('Oxidian: this chart can’t be edited here; it may come from a newer version of Oxidian.')
			return
		}
		if (editing) finishEditing()
		plotEditing = null
		chartEditing = id
		chartEditRemembered = false
		// (One panel at a time at the top right.)
		propertiesOpen = false
	}

	function closeChartEditor() {
		chartEditing = null
		root?.focus({ preventScroll: true })
	}

	/** The editor changed the chart: shown and saved at once, one undo step for the whole panel session. */
	function changeChart(next: ChartDefinition) {
		const id = chartEditing
		if (!id) return
		if (!chartEditRemembered) {
			remember()
			chartEditRemembered = true
		}
		elements = update(elements, new Set([id]), (el) => ({ ...el, chart: next }))
		save()
	}

	/** Keys in the panel are its fields' (Backspace mustn't delete the chart); Escape closes it. */
	function onChartPanelKey(e: KeyboardEvent) {
		e.stopPropagation()
		if (e.key === 'Escape' && !e.defaultPrevented) {
			e.preventDefault()
			closeChartEditor()
		}
	}

	// ── Function plots ─────────────────────────────────────────────────────────
	//
	// A plot element (`plot-element.ts`) is entered as a chart is (`enteredChart` holds either), and its
	// `oxidian-plot` text and sliders are edited in a panel over the canvas, in the chart editor's place.
	// The sliders' values are the open drawing's, never saved.

	/** A chart or a plot: drawn by its own component, with no line, fill or text of its own to style. */
	function isGraph(el: DrawingElement): el is ChartElement | PlotElement {
		return isChart(el) || isPlot(el)
	}

	/** The plot whose panel is open, by id. */
	let plotEditing: string | null = $state(null)
	/** The panel's text changes are already one undo step. */
	let plotEditRemembered = false
	/** Moved sliders, by plot id, then by variable name. */
	let plotOverrides: Record<string, Record<string, number>> = $state({})

	/** The plot in the panel, as saved; undefined when the panel is closed (or its plot is gone). */
	const plotTarget = $derived.by(() => {
		const el = plotEditing ? savedById.get(plotEditing) : undefined
		return el && isPlot(el) && typeof el.plot === 'string' ? el : undefined
	})
	/** The panel's plot, worked out: its sliders and the lines that failed. */
	const plotParts = $derived.by(() => {
		void session.valuesVersion
		return plotTarget ? drawingPlot(plotTarget.plot, session.chartContext, plotOverrides[plotTarget.id]) : null
	})

	// The panel closes when its plot goes (deleted, undone, or changed elsewhere).
	$effect(() => {
		if (plotEditing && !plotTarget) plotEditing = null
	})

	/** Opens the plot panel for a plot, over the canvas (one panel at a time at the top right). */
	function openPlotEditor(id: string) {
		const el = elements.find((x) => x.id === id)
		if (!el || !isPlot(el)) return
		if (editing) finishEditing()
		chartEditing = null
		propertiesOpen = false
		plotEditing = id
		plotEditRemembered = false
	}

	function closePlotEditor() {
		plotEditing = null
		root?.focus({ preventScroll: true })
	}

	/** The panel's text changed: drawn and saved at once, one undo step for the whole panel session. */
	function changePlot(text: string) {
		const id = plotEditing
		if (!id) return
		if (!plotEditRemembered) {
			remember()
			plotEditRemembered = true
		}
		elements = update(elements, new Set([id]), (el) => ({ ...el, plot: text }))
		save()
	}

	/** A slider of the panel's plot moved (or, with `null`, went back to the note's value). */
	function slidePlot(name: string, value: number | null) {
		const id = plotEditing
		if (!id) return
		const { [name]: _, ...rest } = plotOverrides[id] ?? {}
		plotOverrides = { ...plotOverrides, [id]: value === null ? rest : { ...rest, [name]: value } }
	}

	/** Keys in the panel are its fields'; Escape closes it. */
	function onPlotPanelKey(e: KeyboardEvent) {
		e.stopPropagation()
		if (e.key === 'Escape' && !e.defaultPrevented) {
			e.preventDefault()
			closePlotEditor()
		}
	}

	/** A drop into the text being edited is the editor's (an image link in the text), not a new image. */
	function droppedOnText(e: DragEvent): boolean {
		return !!editing || e.defaultPrevented || !!(e.target as Element | null)?.closest?.('.oxidian-drawing-textbox')
	}

	/** Dragging over the drawing: pictures from outside, or images and notes from Obsidian's file list, can be dropped. */
	function onDragOver(e: DragEvent) {
		if (mode !== 'edit' || readOnly || droppedOnText(e)) return
		// (Only a file's type can be read while it's dragged, and it may be blank: those are let through, and the drop decides by name.)
		const files = [...(e.dataTransfer?.items ?? [])].some((i) => i.kind === 'file' && (!i.type || isShownImage({ name: '', type: i.type })))
		if (!files && !session.host.draggedImages?.().length && !session.host.draggedNotes?.().length) return
		e.preventDefault()
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
	}

	/** Dropped pictures, vault images or notes go where they're dropped (notes as embeds). */
	function onDrop(e: DragEvent) {
		if (mode !== 'edit' || readOnly || droppedOnText(e)) return
		const at = toWorld(e.clientX, e.clientY)
		const vault = session.host.draggedImages?.() ?? []
		const notes = session.host.draggedNotes?.() ?? []
		const files = [...(e.dataTransfer?.files ?? [])].filter(isShownImage)
		if (!vault.length && !notes.length && !files.length) return
		e.preventDefault()
		e.stopPropagation()
		if (vault.length) void addImages(vault, at)
		else if (notes.length) addEmbeds(notes, at)
		else void addImageFiles(files, at)
	}

	/** Shapes copied from a drawing, a spreadsheet's chart, or plain text as a text box; `point` (world) is where they go. */
	function pasteText(text: string, point?: Point, own?: string) {
		const pasted = pastedPieces(pastedFrom(text, own), host.pieces)
		// With one idea selected, pasted ideas branch from it (as in other mind map apps).
		const into = singleIdea?.id ?? null
		if (pasted) {
			const box = boundsOfAll(pasted)
			const [dx, dy] = point && box ? [point.x - box.x, point.y - box.y] : [20, 20]
			const comments = host.comments?.writable() ? host.comments : null
			const carried = comments ? pastedComments(text, own) : null
			let copied: ReturnType<typeof copiesWithPins> | null = null
			if (comments && carried?.pins.length) {
				// A cut's first paste keeps its pins' threads, unless the thread is already anchored here; any
				// other paste copies them under new ids (`keptByPaste`).
				copied = copiesWithPins([...pasted, ...carried.pins], dx, dy, { keep: keptByPaste(carried, comments.anchored()) })
			}
			const { elements: made, pins } = pinsHandedOver((copied?.elements ?? copies(pasted, dx, dy)).map(hostCreated), comments?.ownPins)
			const madeIds = new Set(made.filter((el) => !isComment(el)).map((el) => el.id))
			const tops = made.filter((el) => mindOf(el) && !madeIds.has(mindOf(el)!.parent ?? '')).map((el) => el.id)
			const next = [...elements, ...made]
			commit(into && tops.length ? attach(next, tops, into, measureIdea) : next)
			selected = into && tops.length ? new Set(tops) : madeIds
			// (Lines of a thread moved within this file are already here; the host adds only what's missing.)
			if (comments && copied && (copied.threads.size || copied.kept.size)) comments.copied({ threads: copied.threads, kept: copied.kept, lines: carried!.lines, ...(pins.length ? { pins } : {}) })
			return
		}
		// A PDF region or page embed, or a quote callout with its source: a `pdf` or `quote` element.
		const part = pdfPartFromPaste(text)
		if (part) {
			pastePdfPart(part, point)
			return
		}
		if (into && text.trim() && !parseChartEmbed(text)) {
			pasteAsIdeas(into, text)
			return
		}
		const embed = parseChartEmbed(text)
		if (embed && session.host.sheetChart) void pasteSheetChart(embed, text, point)
		else pasteLinkOrText(text, point)
	}

	/**
	 * Pasted text that is an embed alone (`![[Note#^block]]`, `![caption](https://…)`), a well-known site's
	 * address (a YouTube video, a Pinterest pin…) or Mermaid code becomes an embed or a diagram; anything
	 * else a text box. (Any other bare web address stays a link in a text: an unknown site may refuse to be
	 * framed; written as `![…](…)` it's asked for.)
	 */
	function pasteLinkOrText(text: string, point?: Point) {
		const written = writtenEmbed(text)
		if (written && (isWebSrc(written.src) || session.host.renderEmbed)) {
			addEmbed(written.src, point, written.caption)
			return
		}
		const url = text.trim().replace(/^<|>$/g, '')
		const site = isWebAddress(url) ? webEmbed(url) : null
		if (site?.known) {
			addEmbed(url, point)
			return
		}
		// (Text that only starts like a flowchart, "graph paper" say, and isn't one is pasted as the text it is.)
		const code = mermaidCode(text)
		if (code && addMermaid(code.code, point, !code.fenced)) return
		// A table copied from a spreadsheet (tabs, or commas with numbers): a chart of it (`paste-data.ts`).
		const rows = parseDelimited(text)
		if (rows) {
			const chart = hostCreated(chartElementFromRows(newId(), rows, point ?? viewCentre()))
			commit([...elements, chart])
			selected = new Set([chart.id])
			return
		}
		// Several lines: one text, or one text per line, as the person chooses.
		const lines = splitLines(text)
		if (lines.length > 1) {
			const menu = new Menu()
			menu.addItem((i) => i.setTitle('Paste as one text').setIcon('lucide-text').onClick(() => pastePlainText(text, point)))
			menu.addItem((i) => i.setTitle(`Paste as ${lines.length} texts, one per line`).setIcon('lucide-list').onClick(() => pasteLines(lines, point)))
			const r = svg?.getBoundingClientRect()
			const at = point ?? viewCentre()
			if (r) menu.showAtPosition({ x: r.left + at.x * camera.zoom + camera.x, y: r.top + at.y * camera.zoom + camera.y }, root!.ownerDocument)
			return
		}
		pastePlainText(text, point)
	}

	/** Each line its own text box, stacked down from where asked (`point`, world) or the middle of the view; all selected. */
	function pasteLines(lines: string[], point?: Point) {
		const at = point ?? viewCentre()
		const gap = style.fontSize * 2
		const made = perLineLayout(lines, { x: at.x - 120, y: at.y }, gap).map((place, i) =>
			hostCreated<BoxElement>({ id: newId(), type: 'text', x: place.x, y: place.y, w: 240, h: style.fontSize * 1.5, text: lines[i], fontSize: style.fontSize, stroke: style.textColor })
		)
		commit([...elements, ...made])
		selected = new Set(made.map((el) => el.id))
	}

	/** Plain text pasted on a selected idea: each line a new idea branching from it (list marks dropped). */
	function pasteAsIdeas(parentId: string, text: string) {
		const lines = text
			.split(/\r?\n/)
			.map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim())
			.filter(Boolean)
		let next = elements
		const made: string[] = []
		for (const line of lines) {
			const id = newId()
			const added = addIdea(next, parentId, id, measureIdea)
			if (!added) return
			next = added.map((el) => (el.id === id ? hostCreated({ ...el, text: line }) : el))
			made.push(id)
		}
		commit(next)
		selected = new Set(made)
	}

	/** Plain text becomes a text box where asked (`point`, world), or in the middle of the view. */
	function pastePlainText(text: string, point?: Point) {
		if (!text.trim() || !svg) return
		const at = point ?? viewCentre()
		const size = pastedTextSize(text.trim(), style.fontSize, measureIdea)
		const el: BoxElement = hostCreated({ id: newId(), type: 'text', x: at.x - size.w / 2, y: at.y, h: 30, text: text.trim(), fontSize: style.fontSize, stroke: style.textColor, ...size })
		commit([...elements, el])
		selected = new Set([el.id])
	}

	/** A pasted PDF part, centred where asked (`point`, world) or in the middle of the view, and picked. */
	function pastePdfPart(part: PastedPdfPart, point?: Point) {
		if (!svg) return
		const at = point ?? viewCentre()
		const box = { id: newId(), x: at.x - part.w / 2, y: at.y - part.h / 2, w: part.w, h: part.h }
		const el: DrawingElement = hostCreated(part.type === 'pdf' ? { ...box, type: 'pdf', link: part.link } : { ...box, type: 'quote', text: part.text, link: part.link, fontSize: 16 })
		commit([...elements, el])
		selected = new Set([el.id])
		tool = 'select'
	}

	/**
	 * `![[Budget#Spending]]` pasted while Budget is a spreadsheet with that chart: the chart, at its size on
	 * the sheet, reading the sheet's range (`chart-element.ts`). Anything else it might be is pasted as text.
	 */
	async function pasteSheetChart(embed: ChartEmbed, text: string, point?: Point) {
		let placed: PlacedSheetChart | null = null
		try {
			placed = (await session.host.sheetChart?.(embed.note, embed.name)) ?? null
		} catch (error) {
			// (Recovered: the link is still pasted, as text.)
			console.error(`[Oxidian] Drawings: could not read "${embed.note}" for its chart "${embed.name}".`, error)
		}
		if (!placed) {
			pasteLinkOrText(text, point)
			return
		}
		if (!svg) return
		const at = point ?? viewCentre()
		const el = hostCreated(newChartElement({ x: at.x - placed.w / 2, y: at.y - placed.h / 2, w: placed.w, h: placed.h }, placed.definition))
		commit([...elements, el])
		selected = new Set([el.id])
		tool = 'select'
	}

	// ── Drawing ────────────────────────────────────────────────────────────────

	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	function dash(el: DrawingElement): string | undefined {
		return dashArray(el.strokeStyle, el.strokeWidth ?? 2, el.strokeEdges)?.join(' ')
	}

	/** Dashes moving along the line (`flow`): CSS for the line, or undefined. */
	const flow = (el: DrawingElement) => flowCss(el.strokeStyle, el.strokeWidth ?? 2, el.flow)

	function transformOf(el: DrawingElement): string | undefined {
		return el.angle ? `rotate(${el.angle} ${el.x + el.w / 2} ${el.y + el.h / 2})` : undefined
	}

	/** The element's turn undone: a clip given in world units, for something drawn inside its turned group. */
	function untransformOf(el: DrawingElement): string | undefined {
		return el.angle ? `rotate(${-el.angle} ${el.x + el.w / 2} ${el.y + el.h / 2})` : undefined
	}

	/**
	 * How an element is drawn over the host's paper (`paper-split.ts`): null to draw it once, else once per
	 * paper it lies on. Reads the host's `paperAreas`, so it's asked again when the pages' paper changes.
	 */
	const paperSplit = (el: DrawingElement): PaperPart[] | null => (session.host.paperAreas ? splitOf(el, session.host.paperAreas()) : null)

	/** The id of a split element's part's clip (and the suffix of its other ids, which must not repeat). */
	const partId = (id: string, part: PaperPart | null) => (part ? `${id}-${part.paper ?? 'beside'}` : id)

	function pathPoints(el: PathElement): string {
		return absolutePoints(el)
			.map((p) => `${p.x},${p.y}`)
			.join(' ')
	}

	/** A line's end, drawn at its tip and pointing the way the line arrives there (as drawn: curves too). */
	function lineEnd(el: PathElement, line: Point[], atEnd: boolean): { transform: string; parts: ReturnType<typeof headParts> } | null {
		const type = atEnd ? el.endHead : el.startHead
		if (!type || type === 'none' || line.length < 2) return null
		const tip = atEnd ? line[line.length - 1] : line[0]
		// The direction from a little way back along the line (a curve's last sample can be very close).
		const size = type === 'arrow' ? 8 + (el.strokeWidth ?? 2) * 2 : headSize(el.strokeWidth ?? 2)
		const order = atEnd ? [...line].reverse() : line
		const from = order.find((q) => Math.hypot(q.x - tip.x, q.y - tip.y) >= size * 0.6) ?? order[1]
		const angle = (Math.atan2(tip.y - from.y, tip.x - from.x) * 180) / Math.PI
		return { transform: `translate(${tip.x} ${tip.y}) rotate(${angle})`, parts: headParts(type, size) }
	}

	/** A stroke's points as shown: values may resize a stroke, so its points scale to the shown box. */
	function shownStrokePoints(el: StrokeElement, original: DrawingElement | undefined): InkPoint[] {
		const sx = original && original.w ? el.w / original.w : 1
		const sy = original && original.h ? el.h / original.h : 1
		return el.points.map((p) => inkPoint(el.x + p[0] * sx, el.y + p[1] * sy, p[2], p[3]))
	}

	/** A stroke's middle line, open (for dashes) and closed (for a fill). */
	function strokeCentre(el: StrokeElement, original: DrawingElement | undefined): { open: string; closed: string } {
		if (el.highlighter || (fillCss(el.fill) === 'none' && !strokeDashes(el.strokeStyle, el.size))) return { open: '', closed: '' }
		const points = shownStrokePoints(el, original)
		return { open: centerPath(points, el.size), closed: centerPath(points, el.size, true) }
	}

	/** The layers of a stroke drawn in some (`stroke-ink.ts`), in its own frame, as shown: values may resize it. */
	function shownLayers(el: StrokeElement, original: DrawingElement | undefined): InkLayer[] {
		const sx = original && original.w ? el.w / original.w : 1
		const sy = original && original.h ? el.h / original.h : 1
		return savedLayers(sx === 1 && sy === 1 ? el : { ...el, points: el.points.map((p) => inkPoint(p[0] * sx, p[1] * sy, p[2], p[3])) })
	}

	function strokeD(el: StrokeElement, original: DrawingElement | undefined): string {
		return strokePath({ ...el, points: shownStrokePoints(el, original) })
	}

	const savedById = $derived(new Map(elements.map((el) => [el.id, el])))

	const routes = $derived.by(() => {
		const map = new Map<string, RoutedLine>()
		const targets = attachTargets()
		const byId = (id: string) => shownById.get(id) ?? targets?.(id)
		const seen = new Set<string>()
		for (const el of shown) {
			if (!isPath(el) || !isRouted(el)) continue
			const key = routeKey(el, shown, byId)
			const cached = routeCache.get(el.id)
			const r = cached?.key === key ? cached.line : routeLine(el, shown, byId)
			routeCache.set(el.id, { key, line: r })
			seen.add(el.id)
			map.set(el.id, r)
			routedLines.set(el, r.points)
		}
		for (const id of routeCache.keys()) if (!seen.has(id)) routeCache.delete(id)
		return map
	})
	/** Paths of lines that hop over the lines they cross, by line (only lines with hops). */
	const jumps = $derived(jumpsOf(shown, routes))
	/** @description The hop paths of the lines in `list` that hop, routed as `routed` has them. */
	function jumpsOf(list: readonly DrawingElement[], routed: ReadonlyMap<string, RoutedLine>): Map<string, string> {
		if (!list.some((el) => isPath(el) && el.jump)) return new Map<string, string>()
		const lines = list.filter(isPath).map((el) => ({ id: el.id, points: routed.get(el.id)?.points ?? absolutePoints(scaledPath(el)), jump: !!el.jump, width: el.strokeWidth ?? 2 }))
		return jumpPaths(lines)
	}
	/**
	 * Routes as drawn: `routes`, with the lines others' previews move routed again (never into `routeCache`, which
	 * is the note's own lines').
	 */
	const drawnRoutes: ReadonlyMap<string, RoutedLine> = $derived.by(() => {
		if (!previewed) return routes
		const map = new Map(routes)
		const targets = attachTargets()
		const byId = (id: string) => drawnById.get(id) ?? targets?.(id)
		for (const el of drawn) {
			if (!isPath(el) || !isRouted(el) || shownById.get(el.id) === el) continue
			const key = routeKey(el, drawn, byId)
			const cached = routeCache.get(el.id)
			map.set(el.id, cached?.key === key ? cached.line : routeLine(el, drawn, byId))
		}
		return map
	})
	const drawnJumps = $derived(previewed ? jumpsOf(drawn, drawnRoutes) : jumps)
	/** Routes worked out before, by line, with what they depended on: only lines whose inputs changed are routed again. */
	const routeCache = new Map<string, { key: string; line: RoutedLine }>()
	/**
	 * The topmost element at a point, lines as drawn (their routes worked out first); with nothing there,
	 * the unfilled shape the point is inside.
	 */
	function pickAt(world: Point, tolerance: number): DrawingElement | null {
		void routes
		// (Never a locked element: it can't be selected until unlocked, from the right-click menu.)
		const hit = elementAt(pickable, world, tolerance)
		const label = lineLabelAt(world)
		// A label is part of its line, on top of whatever the line is on top of.
		if (label && (!hit || shown.indexOf(label) >= shown.indexOf(hit))) return label
		return hit ?? outlinedShapeAround(pickable, world)
	}

	// ── Labels on lines ────────────────────────────────────────────────────────

	/** Sizes of lines' labels as rendered, by line; a guess stands in until a label has been measured. */
	let labelSizes = $state.raw(new Map<string, { w: number; h: number }>())

	/** A line's points as drawn (its route, or its points as they are while being resized). */
	function lineOf(el: PathElement): Point[] {
		return routes.get(el.id)?.points ?? absolutePoints(scaledPath(el))
	}

	/** Where a line's label is and how big, from the text being typed while it's edited. Null without one. */
	function labelLayout(el: PathElement, line: Point[]): { center: Point; size: { w: number; h: number }; box: Rect } | null {
		const text = el.id === editing ? editText : el.text
		if (!hasWords(text)) return null
		const fontSize = el.fontSize ?? defaultLabelSize
		const size = el.id === editing ? estimateLabelSize(text, fontSize) : (labelSizes.get(el.id) ?? estimateLabelSize(text, fontSize))
		const center = pointAlong(line, labelAtOf(el))
		return { center, size, box: labelRect(center, size, labelPadding) }
	}

	/** The topmost line whose label is at a point. */
	function lineLabelAt(world: Point): PathElement | null {
		for (let i = shown.length - 1; i >= 0; i--) {
			const el = shown[i]
			if (!isPath(el) || !el.text || el.id === editing || el.locked) continue
			const label = labelLayout(el, lineOf(el))
			if (label && world.x >= label.box.x && world.x <= label.box.x + label.box.w && world.y >= label.box.y && world.y <= label.box.y + label.box.h) return el
		}
		return null
	}

	/** Keeps `labelSizes` up to date with a label's rendered size. */
	function measureLabel(node: HTMLElement, id: string) {
		let current = id
		let frame = 0
		// Measured after the observer returns, as `measure` does.
		const observer = new ResizeObserver(() => {
			cancelAnimationFrame(frame)
			frame = requestAnimationFrame(update)
		})
		const update = () => {
			if (!node.isConnected || node.offsetHeight === 0) return
			const size = { w: node.offsetWidth, h: node.offsetHeight }
			const known = labelSizes.get(current)
			if (known && Math.abs(known.w - size.w) < 0.5 && Math.abs(known.h - size.h) < 0.5) return
			labelSizes = new Map(labelSizes).set(current, size)
		}
		observer.observe(node)
		return {
			update(next: string) {
				current = next
			},
			destroy() {
				cancelAnimationFrame(frame)
				observer.disconnect()
			}
		}
	}

	function scaledPath(el: PathElement): PathElement {
		const original = savedById.get(el.id)
		if (!original || (original.w === el.w && original.h === el.h)) return el
		return fitTo({ ...original, x: el.x, y: el.y } as PathElement, { x: el.x, y: el.y, w: el.w, h: el.h })
	}

	/** The look of the stroke being drawn, for its ink (`stroke-ink.ts`). */
	const liveInk = (): InkOf => ({
		id: liveId,
		points: inkedLive(),
		size: livePenSize(),
		pressure: livePressure,
		highlighter: tool === 'highlighter',
		widthBy: liveShape ? shapeWidthBy() : style.widthBy,
		brush: liveBrush(),
		fadeBy: liveFadeBy()
	})
	/** The ink of the stroke being drawn, as layers (`strokeLayers`); none while nothing is. */
	const liveLayers = $derived(liveStroke.length ? strokeLayers(liveInk(), !!liveShape) : [])

	const pencilId = (scale: number) => `${uid}-pencil-${grainKey(scale)}`
	/** The grains the drawing's pencil strokes need (others' being drawn, too), and the pen in hand's: now, and as its stroke began. */
	const pencilGrains = $derived([
		...new Set([
			...drawn.flatMap((el) => (isStroke(el) && isPencil(el) ? [grainScale(el)] : [])),
			...(style.brush === 'pencil' && mode !== 'picture' ? [1 / camera.zoom, livePixel].map((grain) => grainScale({ grain, size: 1 })) : [])
		])
	])

	// Selection outline and handles, in screen units so they stay the same size when zoomed.
	const selectionBox = $derived.by(() => {
		if (mode !== 'edit' || !selected.size || editing || cropping) return null
		const els = shown.filter((el) => selected.has(el.id))
		if (!els.length) return null
		if (els.length === 1 && isPath(els[0])) return { path: els[0] as PathElement }
		if (els.length === 1) {
			const el = els[0]
			return { box: { x: el.x, y: el.y, w: el.w, h: el.h }, angle: el.angle ?? 0 }
		}
		if (turning) return { box: turning.box, angle: turning.angle }
		return { box: unionOf(els.map(boundsOf))!, angle: 0 }
	})

	const compass: Handle[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']
	const corners: Handle[] = ['nw', 'ne', 'se', 'sw']
	/** The resize cursor for a side or corner, turned with the selection. */
	function resizeCursor(h: Handle, angle: number): string {
		const turn = (((compass.indexOf(h) * 45 + angle) % 180) + 180) % 180
		return ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'][Math.round(turn / 45) % 4]
	}
	/** A curved two-headed arrow, pointing round the corner it's at. */
	function rotateCursor(h: Handle, angle: number): string {
		const turn = compass.indexOf(h) * 45 - 315 + angle
		const arrow = 'M6 16 A10 10 0 0 1 16 6 M3 12.5 L6 16.5 L9.5 13 M12.5 3 L16.5 6 L13 9.5'
		const svgText = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g transform="rotate(${turn.toFixed(1)} 12 12) translate(1.5 1.5)" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${arrow}" stroke="white" stroke-width="4"/><path d="${arrow}" stroke="black" stroke-width="1.6"/></g></svg>`
		return `url("data:image/svg+xml,${encodeURIComponent(svgText)}") 12 12, grab`
	}
	/**
	 * Where on the selection a drag resizes or rotates, in screen units around the outline: each side a band
	 * reaching `grab` out and up to `grab` in (less on small shapes, so they can still be moved), each corner a
	 * square resizing both ways, and an area just outside each corner that rotates.
	 */
	const grabSize = () => (coarse ? 14 : 8)
	function selectionZones(x: number, y: number, w: number, h: number) {
		// Out to the drawn outline (4 px) and `grab` beyond it; in up to `grab`.
		const inner = grabSize()
		const grab = inner + 4
		const reach = coarse ? 30 : 22
		const ix = Math.min(inner, w / 4)
		const iy = Math.min(inner, h / 4)
		const sideBand = (hd: Handle) =>
			hd === 'n' ? { x: x + ix, y: y - grab, w: w - 2 * ix, h: grab + iy }
			: hd === 's' ? { x: x + ix, y: y + h - iy, w: w - 2 * ix, h: grab + iy }
			: hd === 'w' ? { x: x - grab, y: y + iy, w: grab + ix, h: h - 2 * iy }
			: { x: x + w - ix, y: y + iy, w: grab + ix, h: h - 2 * iy }
		const cornerAt = (hd: Handle) => ({ x: hd.includes('w') ? x : x + w, y: hd.includes('n') ? y : y + h, sx: hd.includes('w') ? -1 : 1, sy: hd.includes('n') ? -1 : 1 })
		const square = (cx: number, cy: number, sx: number, sy: number, out: number, inX: number, inY: number) => {
			const x1 = cx - sx * inX
			const x2 = cx + sx * out
			const y1 = cy - sy * inY
			const y2 = cy + sy * out
			return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
		}
		return {
			rotate: corners.map((hd) => {
				const c = cornerAt(hd)
				return { handle: hd, ...square(c.x, c.y, c.sx, c.sy, grab + reach, ix, iy) }
			}),
			sides: (['n', 'e', 's', 'w'] as Handle[]).map((hd) => ({ handle: hd, ...sideBand(hd) })),
			corners: corners.map((hd) => {
				const c = cornerAt(hd)
				return { handle: hd, ...square(c.x, c.y, c.sx, c.sy, grab, ix, iy) }
			})
		}
	}


	const screen = (p: Point) => ({ x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y })

	/**
	 * The selected idea's "+" buttons (on screen): where its next idea would go. Both sides of the root in
	 * the `map` layout; below in the tree; outwards around the middle; else the side its branch grows. Also
	 * while its text is edited (a click edits it): pressing one ends the edit first.
	 */
	const mindAddButtons = $derived.by(() => {
		const el = singleIdea && shownById.get(singleIdea.id)
		if (!el || tool !== 'select' || readOnly) return []
		// Where its own ideas grow (beyond its fold button, when it has one).
		const beyond = foldInfo.has(el.id) ? foldGap + 22 : 0
		const buttons: { key: string; title: string; x: number; y: number }[] = outwardPoints(shown, el.id, beyond + 18 / camera.zoom).map((p) => ({
			key: `child:${p.side}`,
			title: 'Add an idea (Tab)',
			...screen(p)
		}))
		// Before and after it among its siblings: above and below, or (in the tree) left and right.
		const tree = treeOf(mindTrees(shown), el.id)
		if (tree && tree.root.id !== el.id) {
			const mid = center(el)
			const gap = 14 / camera.zoom
			let [before, after] = tree.look.layout === 'down' ? [{ x: el.x - gap, y: mid.y }, { x: el.x + el.w + gap, y: mid.y }] : [{ x: mid.x, y: el.y - gap }, { x: mid.x, y: el.y + el.h + gap }]
			// (Around the middle they run clockwise: upwards on the left.)
			if (tree.look.layout === 'radial' && mid.x < center(tree.root).x) [before, after] = [after, before]
			buttons.push({ key: 'before', title: 'Add an idea before it', ...screen(before) }, { key: 'after', title: 'Add an idea after it (Enter)', ...screen(after) })
		}
		return buttons
	})

	/** How far out from an idea its fold button sits (on its branches' start), in drawing units. */
	const foldGap = 12
	/** Every idea with ideas of its own: collapsed or not, and how many ideas are under it. */
	const foldInfo = $derived(folds(elements))
	/**
	 * The fold buttons drawn: on every collapsed idea (a count of what it hides, to open it), and on the
	 * selected idea, also while its text is edited (a "−", to collapse it).
	 */
	const foldButtons = $derived.by(() => {
		const out: { id: string; collapsed: boolean; under: number; x: number; y: number; color: string | undefined }[] = []
		for (const [id, fold] of foldInfo) {
			const offered = mode === 'edit' && tool === 'select' && singleIdea?.id === id
			if ((!fold.collapsed && !offered) || !shownById.has(id)) continue
			const [at] = outwardPoints(shown, id, foldGap)
			if (at) out.push({ id, ...fold, x: at.x, y: at.y, color: shownById.get(id)!.stroke })
		}
		return out
	})

	/** Collapses an idea's ideas, or opens them; it stays selected. */
	function toggleFold(id: string) {
		const collapsed = !foldInfo.get(id)?.collapsed
		commit(setCollapsed(elements, new Set([id]), collapsed, measureIdea))
		selected = new Set([id])
	}

	// ── The style bar (bottom right; works like the formatting bar in notes) ────────────

	const colorTitle = (c: string) => c[0].toUpperCase() + c.slice(1)
	/** What a pen stroke's width can follow; each switches on and off, and with none it's even. */
	const penWidthSources: { value: WidthSource; label: string; hint: string }[] = [
		{ value: 'pressure', label: 'Pressure', hint: 'Pressure: wider where the pen presses harder (pens only)' },
		{ value: 'speed', label: 'Speed', hint: 'Speed: thinner where you draw fast' },
		{ value: 'varied', label: 'Brush pen', hint: 'Brush pen: the width swells and thins by itself' },
		{ value: 'nib', label: 'Calligraphy', hint: 'Calligraphy: broad or thin by the way the stroke goes, as a slanted nib' }
	]
	const brushChoices: { value: Brush; label: string }[] = [
		{ value: 'clean', label: 'Clean' },
		{ value: 'pencil', label: 'Pencil' },
		{ value: 'rough', label: 'Hand-drawn' }
	]
	const lineStyles = [
		{ value: 'solid', label: 'Solid' },
		{ value: 'dashed', label: 'Dashed' },
		{ value: 'dotted', label: 'Dotted' }
	] as const
	const alignColumns = [
		{ value: 'left', label: 'left' },
		{ value: 'center', label: 'centre' },
		{ value: 'right', label: 'right' }
	] as const
	const alignRows = [
		{ value: 'top', label: 'Top' },
		{ value: 'middle', label: 'Middle' },
		{ value: 'bottom', label: 'Bottom' }
	] as const

	/** Three lines of "text", placed as the alignment places it, in a faint frame. */
	function alignGlyph(h: TextAlign, v: VerticalAlign | null): SVGSVGElement {
		const ns = 'http://www.w3.org/2000/svg'
		const svgEl = document.createElementNS(ns, 'svg')
		svgEl.setAttribute('viewBox', '0 0 24 24')
		svgEl.setAttribute('aria-hidden', 'true')
		const frameEl = document.createElementNS(ns, 'rect')
		for (const [k, val] of Object.entries({ x: 2.5, y: 2.5, width: 19, height: 19, rx: 3, class: 'oxidian-align-frame' })) frameEl.setAttribute(k, String(val))
		svgEl.append(frameEl)
		const widths = [12, 7, 10]
		const top = v === 'top' ? 6 : v === 'bottom' ? 11 : 8.5
		widths.forEach((w, i) => {
			const x = h === 'left' ? 6 : h === 'right' ? 18 - w : 12 - w / 2
			const line = document.createElementNS(ns, 'line')
			for (const [k, val] of Object.entries({ x1: x, x2: x + w, y1: top + i * 3.5, y2: top + i * 3.5 })) line.setAttribute(k, String(val))
			svgEl.append(line)
		})
		return svgEl
	}


	// ── The pickers: pictures of the choices (`visual-picker.ts`), the chosen part in the accent colour; they
	//    stay open after a pick, and are drawn again from the current values.

	/** Fills a picker glyph's shape with the line colour, or the menu's own (open shapes). */
	const glyphFill = (fill: 'none' | 'ink' | 'paper') => (fill === 'ink' ? 'fill: currentColor' : fill === 'paper' ? 'fill: var(--background-secondary)' : 'fill: none')

	function alignMenu(): Menu {
		return pickerMenu('Align text', () => {
			const rows = verticalAlign ? alignRows : [null]
			return [
				section({
					columns: 3,
					cell: { w: 38, h: verticalAlign ? 30 : 32 },
					options: rows.flatMap((row) =>
						alignColumns.map((col) => ({
							value: { align: col.value, valign: row?.value },
							label: row ? `${row.label} ${col.label}` : col.label[0].toUpperCase() + col.label.slice(1),
							draw: (g: SVGGElement, w: number, h: number) => textLines(g, w, h, col.value, row?.value ?? null, row ? 7 : 9)
						}))
					),
					isOn: (v) => alignValue === v.align && (!v.valign || valignValue === v.valign),
					pick: (v) => setStyle(v.valign ? { align: v.align, valign: v.valign } : { align: v.align })
				})
			]
		})
	}

	/** The text sizes, and a field for any other (`size-menus.ts`). */
	const fontMenu = () => textSizesMenu(() => ({ value: fontValue, pick: (v, again) => asOneStep(!!again, () => setStyle({ fontSize: v })) }))

	/** The size an element's text starts at: a new text box's, or a label's. */
	const startingTextSize = (el: DrawingElement) => (el.type === 'text' ? newTextSize : defaultTextSize(el))
	/** Each selected text back to the size its kind starts at, and the next text box with them. */
	const clearTextSize = () => setStyle({ fontSize: newTextSize }, (el) => ({ fontSize: startingTextSize(el) }))

	/** The content sizes an embed offers (`embedZooms`), the selected one's ticked. */
	function embedZoomMenu(): Menu {
		const menu = new Menu()
		const now = embedShown ? zoomOf(embedShown) : 1
		for (const zoom of embedZooms) menu.addItem((i) => i.setTitle(`${Math.round(zoom * 100)}%`).setChecked(zoom === now).onClick(() => setEmbedZoom(zoom)))
		return menu
	}

	/** The line widths, or the pen's sizes, and a field for any other. */
	const widthMenu = () => lineSizeMenu(sizesPen ? 'pen' : 'line', () => ({ value: widthValue, pick: (v, again) => asOneStep(!!again, () => setWidth(v)) }))

	/** Sets the width shown: the pen's, the selected pen strokes', or the selected shapes' and lines'. */
	function setWidth(value: number) {
		if (!sizesPen) {
			setStyle({ strokeWidth: value })
			return
		}
		style.penSize = value
		if (!penMode) commit(update(elements, selected, (el) => (isStroke(el) ? withPenSize(el, value, camera.zoom) : el)))
	}

	/**
	 * A pen stroke's width and look. The width's sources are switches (none on: an even width), each
	 * shown by a sample stroke and its name: pressure swells where pressed, speed thins where fast.
	 */
	function penStyleMenu(): Menu {
		const sample = (x: number, w: number, h: number, width: (t: number) => number) =>
			Array.from({ length: 13 }, (_, i) => {
				const t = i / 12
				return [x + t * w, h / 2 + Math.sin(t * Math.PI * 2) * (h / 2 - 7), width(t)]
			})
		const samples: Record<WidthSource, (t: number) => number> = {
			pressure: (t) => 0.15 + 0.8 * Math.sin(t * Math.PI),
			speed: (t) => 0.9 - 0.7 * Math.sin(t * Math.PI),
			varied: () => 0.5,
			nib: () => 0.5
		}
		/** A sample drawn as the pen would draw it: its look, its grain, and its opacity where that follows pressure. */
		const ink = (g: SVGGElement, points: number[][], look: Pick<InkOf, 'size' | 'widthBy' | 'brush' | 'fadeBy'>, stroke?: string) => {
			const painted = paintInk(g, { id: 'menu', points: points as InkPoint[], pressure: true, grain: 1, stroke, ...look })
			// (Without a colour of its own it takes the menu's.)
			if (!stroke) painted.setAttribute('style', `${glyphFill('ink')}; stroke: none`)
		}
		const pressed = samples.pressure
		const name = (g: SVGGElement, x: number, y: number, text: string, anchor = 'start') => {
			const label = svgEl('text', { x, y, class: 'oxidian-picker-label', 'text-anchor': anchor }, g)
			label.textContent = text
		}
		return pickerMenu('Pen style', () => [
			section({
				title: 'Width follows',
				columns: 1,
				toggle: true,
				cell: { w: 150, h: 26 },
				options: penWidthSources.map((c) => ({
					value: c.value,
					label: c.hint,
					draw: (g: SVGGElement, w: number, h: number) => {
						ink(g, sample(8, 46, h, samples[c.value]), { size: 5, widthBy: [c.value] })
						name(g, 66, h / 2 + 4, c.label)
					}
				})),
				isOn: (v) => widthByValue.includes(v),
				// (A point has one recorded value, the speed's or the pressure's that the opacity follows: each takes the other's place.)
				pick: (v) => setStyle({ widthBy: widthByValue.includes(v) ? widthByValue.filter((x) => x !== v) : [...widthByValue, v], ...(v === 'speed' && fadeValue ? { fadeBy: undefined } : {}) })
			}),
			section({
				title: 'Opacity follows',
				columns: 1,
				toggle: true,
				cell: { w: 150, h: 26 },
				options: [
					{
						value: 'pressure' as const,
						label: 'Pressure: fainter where the pen presses lightly (pens only)',
						draw: (g: SVGGElement, w: number, h: number) => {
							ink(g, sample(8, 46, h, (t) => 0.02 + 0.6 * t), { size: 5, widthBy: [], fadeBy: 'pressure' })
							name(g, 66, h / 2 + 4, 'Pressure')
						}
					}
				],
				isOn: (v) => fadeValue === v,
				pick: (v) => setStyle(fadeValue === v ? { fadeBy: undefined } : { fadeBy: v, widthBy: widthByValue.filter((x) => x !== 'speed') })
			}),
			section({
				title: 'Look',
				columns: 3,
				cell: { w: 48, h: 40 },
				options: brushChoices.map((c) => ({
					value: c.value,
					label: c.label,
					draw: (g: SVGGElement, w: number, h: number) => {
						// (Its width and opacity as the pen's now, so the look shows as it will be drawn.)
						ink(g, sample(8, w - 16, h - 12, pressed), { size: 4, widthBy: widthByValue, brush: c.value, fadeBy: fadeValue })
						name(g, w / 2, h - 3, c.label === 'Hand-drawn' ? 'Rough' : c.label, 'middle')
					}
				})),
				isOn: (v) => brushValue === v,
				pick: (v) => setStyle({ brush: v })
			}),
			section({
				title: 'My brushes',
				columns: 1,
				cell: { w: 150, h: 26 },
				options: [
					...session.options.brushes.map((b) => ({
						value: b.id,
						label: b.name,
						draw: (g: SVGGElement, w: number, h: number) => {
							ink(g, sample(8, 46, h, pressed), { size: Math.min(7, Math.max(2, b.size)), widthBy: b.widthBy, brush: b.brush, fadeBy: b.fadeBy }, b.stroke)
							name(g, 66, h / 2 + 4, b.name)
						}
					})),
					{
						value: '',
						label: 'Save this pen as a brush',
						draw: (g: SVGGElement, w: number, h: number) => {
							svgEl('path', { d: `M${20} ${h / 2 - 6} V${h / 2 + 6} M${14} ${h / 2} H${26}`, style: 'fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round' }, g)
							name(g, 66, h / 2 + 4, 'Save this pen…')
						}
					}
				],
				isOn: (v) => !!v && penIsBrush(v),
				pick: (v) => (v ? useBrush(v) : void saveBrush())
			})
		])
	}

	/** The pen (or the selected strokes) as a saved brush would set it up. */
	function penSetup(): PenSetup {
		// (As the menu's other parts: the pen while it's the tool, else the first selected stroke, its size as seen now.)
		const stroke = tool === 'pen' || !strokesSelected.length ? null : strokesSelected[0]
		return { brush: brushValue, widthBy: [...widthByValue], fadeBy: fadeValue, size: stroke ? Math.min(100, penPixels(stroke.size, camera.zoom)) : style.penSize, stroke: stroke ? (stroke.stroke ?? 'default') : style.stroke }
	}

	/** Whether the pen is set up exactly as the saved brush with this id. */
	function penIsBrush(id: string): boolean {
		const brush = session.options.brushes.find((b) => b.id === id)
		return !!brush && isPenOf(brush, penSetup())
	}

	/** Picks up a saved brush: the pen draws with it (and the selected strokes take it on). */
	function useBrush(id: string) {
		const brush = session.options.brushes.find((b) => b.id === id)
		if (!brush) return
		style.penSize = brush.size
		setStyle({ brush: brush.brush, widthBy: [...brush.widthBy], fadeBy: brush.fadeBy, stroke: brush.stroke })
		// (Strokes keep their size in `size`, which `setStyle` doesn't take from the pen. Saved without
		// remembering again: `setStyle` already recorded the state before, so one undo takes back both.)
		if (strokesSelected.length) {
			elements = update(elements, selected, (el) => (isStroke(el) ? { ...el, size: penUnits(brush.size, camera.zoom) } : el))
			save()
		}
	}

	/** Saves the pen as a new brush, named by the person (a free `Brush N` offered). */
	async function saveBrush() {
		const saved = session.options.brushes
		const name = await session.host.askName?.('Save this pen as a brush', newBrushName(saved))
		root?.focus({ preventScroll: true })
		if (!name) return
		const next = withBrush(saved, penSetup(), name)
		if (!next) {
			new Notice(`There are already ${maxBrushes} brushes; delete one in the settings first.`)
			return
		}
		session.host.saveBrushes?.(next)
	}

	/** The line patterns; for dashed ones, how fast the dashes move and which way. */
	function lineStyleMenu(): Menu {
		return pickerMenu('Line style', () => {
			// Motion, Direction and the edges go on top: the menu grows upwards from its button, so the patterns stay put.
			const parts = [
				section({
					columns: 2,
					cell: { w: 76, h: 24 },
					options: strokeStyles.map((c) => ({
						value: c.value,
						label: c.label,
						draw: (g: SVGGElement, w: number, h: number) => {
							const dashes = dashArray(c.value, 2, edgesValue)
							svgEl('line', { x1: 10, x2: w - 10, y1: h / 2, y2: h / 2, 'stroke-width': 2.5, style: `stroke-linecap: ${edgeLook({ strokeEdges: edgesValue }).cap}`, ...(dashes ? { 'stroke-dasharray': dashes.join(' ') } : {}) }, g)
						}
					})),
					isOn: (v) => lineStyle === v,
					pick: (v) => setStyle({ strokeStyle: v })
				})
			]
			// (Dashes don't move along pen strokes.)
			if (lineStyle !== 'solid' && !(strokesSelected.length && strokesSelected.length === selectedElements.length)) {
				const speed = Math.abs(flowValue)
				const backwards = flowValue < 0
				parts.unshift(
					section({
						title: 'Motion',
						columns: flowSpeeds.length,
						cell: { w: 38, h: 26 },
						options: flowSpeeds.map((s) => ({
							value: s.value,
							label: s.label,
							draw: (g: SVGGElement, w: number, h: number) => {
								if (!s.value) {
									// Still: a pause sign.
									svgEl('line', { x1: w / 2 - 3, x2: w / 2 - 3, y1: h / 2 - 5, y2: h / 2 + 5 }, g)
									svgEl('line', { x1: w / 2 + 3, x2: w / 2 + 3, y1: h / 2 - 5, y2: h / 2 + 5 }, g)
									return
								}
								// One chevron per step of speed.
								const span = s.value * 6
								for (let k = 0; k < s.value; k++) {
									const x = w / 2 - span / 2 + k * 6 + 1
									svgEl('polyline', { points: `${x},${h / 2 - 5} ${x + 4},${h / 2} ${x},${h / 2 + 5}` }, g)
								}
							}
						})),
						isOn: (v) => speed === v,
						pick: (v) => setStyle({ flow: backwards ? -v : v })
					}),
					section({
						title: 'Direction',
						columns: 2,
						cell: { w: 76, h: 26 },
						options: [
							{ value: 1, label: 'Along the line' },
							{ value: -1, label: 'Against the line' }
						].map((d) => ({
							value: d.value,
							label: d.label,
							draw: (g: SVGGElement, w: number, h: number) => {
								const tip = d.value > 0 ? w - 16 : 16
								const back = d.value > 0 ? -6 : 6
								svgEl('line', { x1: 16, x2: w - 16, y1: h / 2, y2: h / 2, 'stroke-dasharray': '5 4' }, g)
								svgEl('polyline', { points: `${tip + back},${h / 2 - 5} ${tip},${h / 2} ${tip + back},${h / 2 + 5}` }, g)
							}
						})),
						isOn: (v) => (v < 0) === backwards,
						// (Picking a direction while still sets them moving.)
						pick: (v) => setStyle({ flow: v * (speed || 2) })
					})
				)
			}
			if (showEdges) parts.unshift(edgesSection(() => edgesValue, (v) => setStyle({ strokeEdges: v })))
			return parts
		})
	}

	/** A line's end: the line coming in from the left, its end at the right (or the other way round, for the start). */
	function drawHead(g: SVGGElement, w: number, h: number, type: HeadType, atStart: boolean, size = 10, inset = 10) {
		const tipX = atStart ? inset : w - inset
		svgEl('line', { x1: inset, x2: w - inset, y1: h / 2, y2: h / 2 }, g)
		const end = svgEl('g', { transform: `translate(${tipX} ${h / 2}) rotate(${atStart ? 180 : 0})` }, g)
		for (const part of headParts(type, size)) svgEl('path', { d: part.d, style: glyphFill(part.fill) }, end)
	}

	/** The Values button (a shape's settings from variables) is hidden for now. */
	const showValuesButton = false

	const headGroups: readonly { title: string; values: readonly HeadType[] }[] = [
		{ title: 'Arrows', values: ['none', 'arrow', 'triangle', 'triangle-open'] },
		{ title: 'Shapes', values: ['circle', 'circle-open', 'diamond', 'diamond-open'] },
		{ title: 'Relationships', values: ['bar', 'one', 'many', 'one-many', 'zero-one', 'zero-many'] }
	]

	/** The end each line had before its button took it off (by line and end), for turning it back on. */
	const headMemory = new Map<string, HeadType>()
	const headKey = (id: string, atStart: boolean) => `${id}:${atStart ? 'start' : 'end'}`

	function setHead(atStart: boolean, type: HeadType) {
		setStyle((atStart ? { startHead: type } : { endHead: type }) as Partial<DrawingElement>)
	}

	/** The end button's click: the end off, or back on as the type it was (an arrow if it never had one). */
	function toggleHead(atStart: boolean) {
		const now = atStart ? startHeadValue : endHeadValue
		const lines = elements.filter((el) => selected.has(el.id) && isPath(el))
		if (now !== 'none') {
			for (const el of lines) {
				const had = (atStart ? (el as PathElement).startHead : (el as PathElement).endHead) ?? 'none'
				if (had !== 'none') headMemory.set(headKey(el.id, atStart), had)
			}
			setHead(atStart, 'none')
			return
		}
		// Each line gets its own end back.
		const key = atStart ? 'startHead' : 'endHead'
		commit(update(elements, new Set(lines.map((el) => el.id)), (el) => ({ ...el, [key]: headMemory.get(headKey(el.id, atStart)) ?? 'arrow' })))
	}

	/** Which end of a line, as drawn, a world point is within `reach` of; null when neither (the nearer when both). */
	function lineEndNear(line: PathElement, at: Point, reach: number): 'start' | 'end' | null {
		const points = lineOf(line)
		if (points.length < 2) return null
		const toStart = Math.hypot(at.x - points[0].x, at.y - points[0].y)
		const last = points[points.length - 1]
		const toEnd = Math.hypot(at.x - last.x, at.y - last.y)
		if (Math.min(toStart, toEnd) > reach) return null
		return toStart <= toEnd ? 'start' : 'end'
	}

	/** One line's end off, or back on as the type it had (an arrow if it never had one): a double-click on that end. */
	function toggleHeadOf(line: PathElement, atStart: boolean) {
		const key = atStart ? 'startHead' : 'endHead'
		const had = line[key] ?? 'none'
		if (had !== 'none') headMemory.set(headKey(line.id, atStart), had)
		const next = had !== 'none' ? 'none' : (headMemory.get(headKey(line.id, atStart)) ?? 'arrow')
		commit(
			update(elements, new Set([line.id]), (el) => {
				const changed: Record<string, unknown> = { ...el, [key]: next }
				// (No end is saved as no field, as the style bar saves it.)
				if (next === 'none') delete changed[key]
				return changed as DrawingElement
			})
		)
	}

	function headMenu(atStart: boolean): Menu {
		const label = (v: HeadType) => headTypes.find((c) => c.value === v)?.label ?? v
		return pickerMenu(atStart ? 'Line start' : 'Line end', () =>
			headGroups.map((group) =>
				section({
					title: group.title,
					columns: 2,
					cell: { w: 70, h: 26 },
					options: group.values.map((v) => ({ value: v, label: label(v), draw: (g: SVGGElement, w: number, h: number) => drawHead(g, w, h, v, atStart) })),
					isOn: (v) => (atStart ? startHeadValue : endHeadValue) === v,
					pick: (v) => setHead(atStart, v)
				})
			)
		)
	}

	/** How a line goes: a little picture of each, from bottom left to top right. */
	/** A small zig-zag from a to b for the pictures: out to the right, back left, and on up. */
	function zigzagGlyph(a: Point, b: Point) {
		const w = b.x - a.x
		const h = a.y - b.y
		return `M${a.x},${a.y} L${a.x + w * 0.85},${a.y - h * 0.3} L${a.x + w * 0.25},${a.y - h * 0.62} L${b.x},${b.y}`
	}

	function drawRoute(g: SVGGElement, w: number, h: number, route: Route, inset = { x: 10, y: 8 }) {
		const a = { x: inset.x, y: h - inset.y }
		const b = { x: w - inset.x, y: inset.y }
		const mx = (a.x + b.x) / 2
		const d =
			route === 'straight' ? `M${a.x},${a.y} L${b.x},${b.y}`
			: route === 'elbow' ? `M${a.x},${a.y} L${mx},${a.y} L${mx},${b.y} L${b.x},${b.y}`
			: route === 'curved' ? `M${a.x},${a.y} Q${a.x},${b.y} ${b.x},${b.y}`
			: route === 'zigzag' ? zigzagGlyph(a, b)
			: `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`
		svgEl('path', { d }, g)
		// (The shapes it joins, as small marks at the ends.)
		svgEl('circle', { cx: a.x, cy: a.y, r: 1.6, style: 'fill: currentColor; stroke: none' }, g)
		svgEl('circle', { cx: b.x, cy: b.y, r: 1.6, style: 'fill: currentColor; stroke: none' }, g)
	}
	const routes_: readonly { value: Route; label: string }[] = [
		{ value: 'straight', label: 'Straight' },
		{ value: 'elbow', label: 'Elbow' },
		{ value: 'zigzag', label: 'Zig-zag' },
		{ value: 'smooth', label: 'Smooth' }
	]

	const labelStyles: readonly { value: LabelStyle; label: string }[] = [
		{ value: 'cutout', label: 'Gap in the line' },
		{ value: 'solid', label: 'Solid background' },
		{ value: 'plain', label: 'On the line' }
	]

	/** A line with a label on it, as each background looks. */
	function drawLabelStyle(g: SVGGElement, w: number, h: number, value: LabelStyle) {
		const y = h / 2
		const box = { x: w / 2 - 12, y: y - 7, w: 24, h: 14 }
		const d = value === 'cutout' ? `M6,${y} L${box.x - 2},${y} M${box.x + box.w + 2},${y} L${w - 6},${y}` : `M6,${y} L${w - 6},${y}`
		svgEl('path', { d }, g)
		if (value === 'solid') svgEl('rect', { x: box.x, y: box.y, width: box.w, height: box.h, rx: 3, style: 'fill: currentColor; stroke: none' }, g)
		const text = svgEl('text', { x: w / 2, y: y + 4, 'text-anchor': 'middle', class: 'oxidian-picker-label' }, g)
		if (value === 'solid') text.setAttribute('style', 'fill: var(--background-primary)')
		text.textContent = 'Aa'
	}

	function routeMenu(): Menu {
		return pickerMenu('Connection', () => [
			section({
				columns: routes_.length,
				cell: { w: 40, h: 34 },
				options: routes_.map((r) => ({ value: r.value, label: r.label, draw: (g: SVGGElement, w: number, h: number) => drawRoute(g, w, h, r.value) })),
				isOn: (v) => routeValue === v,
				pick: (v) => setStyle({ route: v } as Partial<DrawingElement>)
			}),
			section({
				toggle: true,
				columns: 1,
				cell: { w: 160, h: 30 },
				options: [
					{
						value: true,
						label: 'Avoid going through other shapes',
						draw: (g: SVGGElement, w: number, h: number) => {
							// A box, and a line going round it.
							svgEl('rect', { x: 22, y: h / 2 - 5, width: 12, height: 10, rx: 2, class: 'oxidian-picker-faint' }, g)
							svgEl('path', { d: `M10,${h / 2} L16,${h / 2} L16,${h / 2 - 10} L40,${h / 2 - 10} L40,${h / 2} L46,${h / 2}` }, g)
							const text = svgEl('text', { x: 56, y: h / 2 + 4, class: 'oxidian-picker-label' }, g)
							text.textContent = 'Avoid shapes'
						}
					}
				],
				isOn: () => avoidValue,
				pick: () => setStyle({ avoid: !avoidValue } as Partial<DrawingElement>)
			}),
			section({
				toggle: true,
				columns: 1,
				cell: { w: 160, h: 30 },
				options: [
					{
						value: true,
						label: 'Hop over the lines it crosses',
						draw: (g: SVGGElement, w: number, h: number) => {
							// An upright line, and a line hopping over it.
							svgEl('path', { d: `M28,${h / 2 - 10} L28,${h / 2 + 10}`, class: 'oxidian-picker-faint' }, g)
							svgEl('path', { d: `M10,${h / 2 + 2} L22,${h / 2 + 2} A6,6 0 0 1 34,${h / 2 + 2} L46,${h / 2 + 2}` }, g)
							const text = svgEl('text', { x: 56, y: h / 2 + 4, class: 'oxidian-picker-label' }, g)
							text.textContent = 'Jump lines'
						}
					}
				],
				isOn: () => jumpValue,
				pick: () => setStyle({ jump: !jumpValue } as Partial<DrawingElement>)
			})
		])
	}

	// ── The mind map picker: layout, branches, ideas, centre, spacing and colours, as small maps ──────────────────────

	// (The choices and their names: `mind-choices.ts`, shared with the settings.)

	/** A root and three ideas, as far apart as the spacing puts them. */
	function drawSpacing(g: SVGGElement, w: number, h: number, spacing: MindSpacing) {
		const cy = h / 2
		const along = spacing === 'compact' ? 9 : spacing === 'normal' ? 14 : 19
		const across = spacing === 'compact' ? 5 : spacing === 'normal' ? 8 : 11
		const x = 5
		svgEl('rect', { x, y: cy - 3, width: 8, height: 6, rx: 3, style: 'fill: currentColor; stroke: none' }, g)
		for (const dy of [-across, 0, across]) {
			const x2 = x + 8 + along
			svgEl('path', { d: `M${x + 8},${cy} C${x + 8 + along / 2},${cy} ${x + 8 + along / 2},${cy + dy} ${x2},${cy + dy}` }, g)
			svgEl('rect', { x: x2, y: cy + dy - 1.5, width: 6, height: 3, rx: 1, style: 'fill: currentColor; stroke: none' }, g)
		}
	}

	/** A one-colour map's lines in another colour: the whole map's (`colourMap`). */
	function setMapColour(colour: string) {
		if (!mindSelected) return
		commit(colourMap(elements, mindSelected.id, colour, measureIdea))
	}

	/** A one-colour map's colour: its centre's. */
	const mapColour = $derived.by(() => {
		const root = mindSelected ? elements.find((el) => el.id === mindSelected.rootId) : undefined
		return (root?.stroke as string | undefined) ?? 'default'
	})

	/** A small root, and short branches as the layout spreads them. */
	function drawLayout(g: SVGGElement, w: number, h: number, layout: MindLayout) {
		const cx = w / 2
		const cy = h / 2
		const twig = (x1: number, y1: number, x2: number, y2: number) => svgEl('path', { d: `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}` }, g)
		const leaf = (x: number, y: number) => svgEl('rect', { x: x - 3, y: y - 2, width: 6, height: 4, rx: 1, style: 'fill: currentColor; stroke: none' }, g)
		const rootBox = (x: number, y: number) => svgEl('rect', { x: x - 6, y: y - 4, width: 12, height: 8, rx: 2, style: 'fill: currentColor; stroke: none' }, g)
		if (layout === 'map' || layout === 'right' || layout === 'left') {
			const rx = layout === 'right' ? cx - 12 : layout === 'left' ? cx + 12 : cx
			rootBox(rx, cy)
			for (const side of layout === 'map' ? [1, -1] : [layout === 'right' ? 1 : -1]) {
				for (const dy of layout === 'map' ? [-8, 8] : [-10, 0, 10]) {
					const x2 = rx + side * (layout === 'map' ? 15 : 22)
					twig(rx + side * 6, cy, x2, cy + dy)
					leaf(x2 + side * 3, cy + dy)
				}
			}
		} else if (layout === 'down') {
			rootBox(cx, cy - 9)
			for (const dx of [-14, 0, 14]) {
				svgEl('path', { d: `M${cx},${cy - 5} L${cx},${cy} L${cx + dx},${cy} L${cx + dx},${cy + 6}` }, g)
				leaf(cx + dx, cy + 9)
			}
		} else if (layout === 'radial') {
			svgEl('circle', { cx, cy, r: 4, style: 'fill: currentColor; stroke: none' }, g)
			for (let i = 0; i < 6; i++) {
				const a = (i / 6) * Math.PI * 2 - Math.PI / 2
				svgEl('line', { x1: cx + Math.cos(a) * 5, y1: cy + Math.sin(a) * 5, x2: cx + Math.cos(a) * 11, y2: cy + Math.sin(a) * 11 }, g)
				svgEl('circle', { cx: cx + Math.cos(a) * 13.5, cy: cy + Math.sin(a) * 13.5, r: 2.5, style: 'fill: currentColor; stroke: none' }, g)
			}
		} else {
			rootBox(cx - 6, cy + 2)
			for (const [x2, y2] of [
				[cx + 14, cy - 9],
				[cx + 10, cy + 11],
				[cx - 18, cy - 10]
			]) {
				twig(cx - 6, cy + 2, x2, y2)
				leaf(x2, y2)
			}
		}
	}

	/** Two ideas joined as the branch style joins them. */
	function drawBranch(g: SVGGElement, w: number, h: number, style: BranchStyle) {
		const a = { x: 9, y: h - 9 }
		const b = { x: w - 9, y: 9 }
		svgEl('rect', { x: a.x - 6, y: a.y - 3, width: 6, height: 6, rx: 1.5, style: 'fill: currentColor; stroke: none' }, g)
		svgEl('rect', { x: b.x, y: b.y - 3, width: 6, height: 6, rx: 1.5, style: 'fill: currentColor; stroke: none' }, g)
		if (style === 'tapered') {
			const mx = (a.x + b.x) / 2
			svgEl('path', { d: `M${a.x},${a.y - 2.5} C${mx},${a.y - 2.5} ${mx},${b.y - 0.6} ${b.x},${b.y - 0.6} L${b.x},${b.y + 0.6} C${mx},${b.y + 0.6} ${mx},${a.y + 2.5} ${a.x},${a.y + 2.5} Z`, style: 'fill: currentColor; stroke: none' }, g)
			return
		}
		const mx = (a.x + b.x) / 2
		const r = 5
		const d =
			style === 'straight' ? `M${a.x},${a.y} L${b.x},${b.y}`
			: style === 'elbow' ? `M${a.x},${a.y} L${mx},${a.y} L${mx},${b.y} L${b.x},${b.y}`
			: style === 'rounded' ? `M${a.x},${a.y} L${mx - r},${a.y} Q${mx},${a.y} ${mx},${a.y - r} L${mx},${b.y + r} Q${mx},${b.y} ${mx + r},${b.y} L${b.x},${b.y}`
			: `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`
		svgEl('path', { d }, g)
	}

	/** One idea, as the look draws it. */
	function drawIdea(g: SVGGElement, w: number, h: number, look: NodeStyle | 'capsule') {
		const cx = w / 2
		const cy = h / 2
		// (The roomy pill: taller, with a finer outline.)
		if (look === 'capsule') {
			svgEl('rect', { x: 5, y: cy - 12, width: w - 10, height: 24, rx: 12, style: 'stroke-width: 1' }, g)
			const label = svgEl('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', class: 'oxidian-picker-label' }, g)
			label.textContent = 'Idea'
			return
		}
		if (look === 'circle') svgEl('circle', { cx, cy, r: 11 }, g)
		else if (look === 'line') svgEl('path', { d: `M4,${cy} L10,${cy + 6} L${w - 8},${cy + 6}` }, g)
		// (Just text: a branch in at one side, one out at the other.)
		else if (look === 'text') svgEl('path', { d: `M2,${cy + 6} C6,${cy + 6} 6,${cy} 10,${cy} M${w - 10},${cy} C${w - 6},${cy} ${w - 6},${cy - 6} ${w - 2},${cy - 6}` }, g)
		else svgEl('rect', { x: 8, y: cy - 8, width: w - 16, height: 16, rx: look === 'pill' ? 8 : 3 }, g)
		if (look === 'text') {
			const plain = svgEl('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', class: 'oxidian-picker-label' }, g)
			plain.textContent = 'Idea'
			return
		}
		const text = svgEl('text', { x: look === 'line' ? w / 2 + 2 : cx, y: look === 'line' ? cy + 3 : cy + 4, 'text-anchor': 'middle', class: 'oxidian-picker-label' }, g)
		text.textContent = 'Idea'
	}

	/** Three branches, each in its own colour or all in one. */
	function drawColours(g: SVGGElement, w: number, h: number, mode: 'rainbow' | 'single') {
		// (One colour shows the map's own, once it has one; the colour it would take otherwise.)
		const oneColour = mindSelected?.look.colors === 'single' ? mapColour : session.options.mapDefaults.colour
		const colours = mode === 'rainbow' ? ['blue', 'red', 'green'] : Array(3).fill(oneColour)
		const cy = h / 2
		svgEl('rect', { x: 8, y: cy - 4, width: 10, height: 8, rx: 2, style: 'fill: currentColor; stroke: none' }, g)
		;[-9, 0, 9].forEach((dy, i) => {
			const style = `stroke: ${strokeCss(colours[i])}`
			svgEl('path', { d: `M18,${cy} C26,${cy} 26,${cy + dy} 34,${cy + dy} L${w - 8},${cy + dy}`, style }, g)
		})
	}

	function mindMenu(): Menu {
		return pickerMenu('Mind map', () => {
			const look = mindSelected?.look ?? session.options.mapDefaults.look
			return [
				section({
					title: 'Layout',
					columns: 3,
					cell: { w: 52, h: 38 },
					options: layoutChoices.map((c) => ({ value: c.value, label: c.label, draw: (g: SVGGElement, w: number, h: number) => drawLayout(g, w, h, c.value) })),
					isOn: (v) => look.layout === v,
					pick: (v) => changeLook({ layout: v })
				}),
				section({
					title: 'Branches',
					columns: branchChoices.length,
					cell: { w: 40, h: 34 },
					options: branchChoices.map((c) => ({ value: c.value, label: c.label, draw: (g: SVGGElement, w: number, h: number) => drawBranch(g, w, h, c.value) })),
					isOn: (v) => look.branch === v,
					pick: (v) => changeLook({ branch: v })
				}),
				section({
					title: 'Ideas',
					columns: nodeChoices.length,
					cell: { w: 50, h: 34 },
					options: nodeChoices.map((c) => ({ value: c.value, label: c.label, draw: (g: SVGGElement, w: number, h: number) => drawIdea(g, w, h, c.value) })),
					isOn: (v) => look.nodes === v,
					pick: (v) => changeLook({ nodes: v })
				}),
				section({
					title: 'Centre',
					columns: centerChoices.length,
					cell: { w: 50, h: 34 },
					options: centerChoices.map((c) => ({ value: c.value, label: c.label, draw: (g: SVGGElement, w: number, h: number) => drawIdea(g, w, h, c.value) })),
					isOn: (v) => look.center === v,
					pick: (v) => changeLook({ center: v })
				}),
				section({
					title: 'Spacing',
					columns: spacingChoices.length,
					cell: { w: 52, h: 34 },
					options: spacingChoices.map((c) => ({ value: c.value, label: c.label, draw: (g: SVGGElement, w: number, h: number) => drawSpacing(g, w, h, c.value) })),
					isOn: (v) => look.spacing === v,
					pick: (v) => changeLook({ spacing: v })
				}),
				section({
					title: 'Colours',
					columns: 2,
					cell: { w: 78, h: 34 },
					options: colourChoices.map((c) => ({ value: c.value, label: c.label, draw: (g: SVGGElement, w: number, h: number) => drawColours(g, w, h, c.value) })),
					isOn: (v) => look.colors === v,
					pick: (v) => changeLook({ colors: v })
				}),
				// One colour: which, and how opaque (a faint white, say).
				...(look.colors === 'single'
					? drawingColorSections({ host: session.host.colors, unset: defaultSwatch, css: strokeCss, now: mapColour, pick: setMapColour, title: 'Line colour' })
					: [])
			]
		})
	}

	const current: Partial<DrawingElement> = $derived(
		single ?? (selected.size ? sharedLook(selectedElements) : { stroke: style.stroke, fill: style.fill, strokeWidth: style.strokeWidth, strokeStyle: style.strokeStyle, strokeEdges: style.strokeEdges, flow: style.flow })
	)
	const currentStroke = $derived((current.stroke as string | undefined) ?? 'default')
	const currentFill = $derived((current.fill as string | undefined) ?? 'none')

	/** Only images (or emojis, or moved parts of a page) selected: nothing to style (they have no line, fill or text of their own). */
	const imagesOnly = $derived(selected.size > 0 && selectedElements.every((el) => isImage(el) || isPiece(el) || (isIcon(el) && isEmoji(el.icon ?? ''))))
	/** Only embeds selected: the style bar holds their own look (title bar, border, caption, content size). */
	const embedsOnly = $derived(selected.size > 0 && selectedElements.every(isEmbed))
	/** The first selected embed, whose look the embed buttons show. */
	const embedShown = $derived(embedsOnly ? selectedElements.find(isEmbed) : undefined)
	/** Only icons selected: a line colour and width (their strokes'), but no fill or line style. */
	const iconsOnly = $derived(selected.size > 0 && selectedElements.every(isIcon))
	/** Only charts and plots selected: the style bar holds "Edit chart…" / "Edit plot…" alone (one), or isn't there (several). */
	const chartsOnly = $derived(selected.size > 0 && selectedElements.every(isGraph))
	const styleContext = $derived(!readOnly && ((selected.size > 0 && !imagesOnly && !(chartsOnly && !single)) || ['rectangle', 'ellipse', 'diamond', 'sticky', 'bucket', 'line', 'arrow', 'text', 'table', 'pen', 'highlighter'].includes(tool)))
	const penMode = $derived(tool === 'pen' || tool === 'highlighter')
	// (Pen strokes can be filled once drawn; new ones aren't, so the pen tool has no fill.)
	// (A closed line is a polygon, filled as a shape is.)
	const showFill = $derived(styleContext && !selectedElements.some((el) => (isStroke(el) && el.highlighter) || (isPath(el) && !el.closed) || el.type === 'text' || isImage(el) || isIcon(el) || isPiece(el)) && !['pen', 'highlighter', 'line', 'arrow', 'text', 'table'].includes(tool))
	const showText = $derived(styleContext && (tool === 'text' || tool === 'table' || selectedElements.some((el) => el.text !== undefined || holdsText(el))))
	/** Only text boxes (or the text tool): no line width, line style or line colour, but a text colour. */
	const textOnly = $derived(selected.size ? selectedElements.every((el) => el.type === 'text' || isImage(el)) : tool === 'text' || tool === 'table')
	/** The text size: the selected texts' when they agree on one (else undefined), or the next text's. */
	const fontValue = $derived(selected.size ? agreedTextSize(selectedElements) : style.fontSize)
	const alignDefault = $derived(single?.type === 'text' ? 'left' : 'center')
	const alignValue = $derived(current.align ?? alignDefault)
	/** Shapes' labels can sit anywhere in them; text boxes only left, centre or right. */
	const verticalAlign = $derived(selectedElements.some((el) => isBox(el) && el.type !== 'text' && el.type !== 'frame'))
	const valignDefault = 'middle'
	const valignValue = $derived(((current.valign as VerticalAlign | undefined) ?? valignDefault) as VerticalAlign)
	/** A borderless mind map idea's line width as drawn (its branch's unless set); null for anything else. */
	const ideaLineWidth = $derived(single && borderless.has(single.id) ? drawnLineWidth(elements, single.id) : null)
	/** The pen strokes selected: they have width sources and a look. */
	const strokesSelected = $derived(selectedElements.filter(isStroke))
	/** The width menu is the pen's sizes: a pen in hand, or only its strokes selected. */
	const sizesPen = $derived(penMode || (strokesSelected.length > 0 && strokesSelected.length === selectedElements.length))
	/** The width shown; undefined while the things selected have different ones. */
	const widthValue = $derived(
		penMode ? style.penSize : sizesPen ? agreed(strokesSelected, (el) => penSizeOf(el, camera.zoom)) : (ideaLineWidth ?? (selected.size > 1 ? agreedLineWidth(selectedElements) : (current.strokeWidth ?? 2)))
	)
	const showPenStyle = $derived(tool === 'pen' || (!penMode && strokesSelected.length > 0))
	const widthByValue = $derived<WidthSource[]>(tool === 'pen' || !strokesSelected.length ? style.widthBy : widthSourcesOf(strokesSelected[0]))
	const brushValue = $derived<Brush>(tool === 'pen' || !strokesSelected.length ? style.brush : (strokesSelected[0].brush ?? 'clean'))
	const fadeValue = $derived(tool === 'pen' || !strokesSelected.length ? style.fadeBy : strokesSelected[0].fadeBy)
	const lineStyle = $derived(current.strokeStyle ?? 'solid')
	const flowValue = $derived((current.flow as number | undefined) ?? 0)
	const edgesValue = $derived<StrokeEdges>(current.strokeEdges ?? 'round')
	/** Whether the line's ends and corners show: what's selected has some, or the tool in hand makes them. */
	const showEdges = $derived(selected.size ? selectedElements.some(hasEdges) : ['line', 'arrow', 'diamond'].includes(tool) || lineStyle !== 'solid')
	const pathSelected = $derived(single && isPath(single) ? single : null)
	const startHeadValue = $derived<HeadType>(pathSelected?.startHead ?? 'none')
	const endHeadValue = $derived<HeadType>(pathSelected?.endHead ?? 'none')
	const routeValue = $derived<Route>(pathSelected?.route ?? 'straight')
	const avoidValue = $derived(!!pathSelected?.avoid)
	const jumpValue = $derived(!!pathSelected?.jump)
	const labelStyleValue = $derived<LabelStyle>(pathSelected?.labelStyle ?? defaultLabelStyle)
	/** The text boxes (tables too) selected: they can have a background. */
	const textBoxes = $derived(selectedElements.filter((el) => el.type === 'text'))
	const textFillValue = $derived((textBoxes[0]?.fill as string | undefined) ?? 'none')
	/** The text boxes selected that can be sized to their text or given a fixed width (not mind map ideas). */
	const sizableTexts = $derived(textBoxes.filter((el) => !mindOf(el)))
	/** Whether the first of them is sized to its text (the default for new ones). */
	const autoSizeValue = $derived(!!sizableTexts[0] && isAutoSized(sizableTexts[0]))

	/** What's not the default: highlighted, and shown beside the closed button. */
	const changed = $derived({
		stroke: styleContext && !textOnly && currentStroke !== 'default',
		fill: showFill && currentFill !== 'none',
		width: styleContext && !textOnly && (sizesPen ? widthValue !== 4 : ideaLineWidth !== null ? !!single?.strokeWidth : widthValue !== 2),
		lineStyle: styleContext && !textOnly && !penMode && (lineStyle !== 'solid' || !!flowValue || (showEdges && edgesValue !== 'round')),
		penStyle: showPenStyle && (widthByValue.join() !== 'pressure' || brushValue !== 'clean' || !!fadeValue),
		textColor: showText && !!textColorValue,
		textFill: textBoxes.length > 0 && textFillValue !== 'none',
		textSize: sizableTexts.length > 0 && !autoSizeValue,
		font: showText && (selected.size ? selectedElements.some((el) => holdsText(el) && (el.fontSize ?? defaultTextSize(el)) !== startingTextSize(el)) : fontValue !== newTextSize),
		align: showText && selected.size > 0 && (alignValue !== alignDefault || (verticalAlign && valignValue !== valignDefault)),
		label: !!labelTarget?.text && (labelStyleValue !== defaultLabelStyle || !!labelTarget.labelFill),
		startHead: startHeadValue !== 'none',
		endHead: endHeadValue !== (pathSelected?.type === 'arrow' ? 'arrow' : 'none'),
		route: routeValue !== 'straight' || avoidValue || jumpValue,
		mind: !!mindSelected && (Object.keys(mindSelected.look) as (keyof MindLook)[]).some((key) => mindSelected.look[key] !== session.options.mapDefaults.look[key]),
		values: !!single && (showValues || !!single.bind)
	})
	const anyChanged = $derived(Object.values(changed).some(Boolean))

	/** The text bar is there while editing text, or with one element's text to format. */
	const textContext = $derived(!!editing || !!formatTarget)
	/** The formats the text has: highlighted, and shown beside the closed text button. */
	const anyTextChanged = $derived(!!formatting && noteFormats.some((item) => item.active(formatting)))

	let styleBarEl: HTMLElement | undefined = $state()
	let styleItemsEl: HTMLElement | undefined = $state()
	let toolbarEl: HTMLElement | undefined = $state()
	/** The style options don't fit between the tools and the style button, so they open above it. */
	let styleAbove = $state(false)
	function placeStyleItems() {
		if (!styleBarEl || !styleItemsEl || !toolbarEl || !root) return
		const toggle = styleBarEl.querySelector('.oxidian-format-toggle')?.getBoundingClientRect()
		if (!toggle) return
		// The open row's width, measured on a hidden copy (the real one is collapsed while closed, and
		// grows while opening), so the side is decided before it shows.
		const probe = root.createDiv({ cls: 'oxidian-format-bar is-open oxidian-drawing-style-probe' })
		probe.appendChild(styleItemsEl.cloneNode(true))
		const needed = (probe.firstElementChild as HTMLElement).scrollWidth + 8
		probe.remove()
		const tools = toolbarEl.getBoundingClientRect()
		const left = root.getBoundingClientRect().left
		// Beside the tools (wide editors), or above them (narrow ones, where the button sits above the tools).
		const besideTools = toggle.top < tools.bottom && toggle.bottom > tools.top
		const room = toggle.left - (besideTools ? tools.right : left) - 8
		styleAbove = needed > room
	}
	$effect.pre(() => {
		// Decided again when the options change, the bar opens, or the editor is resized.
		void [styleOpen, anyChanged, size.w, size.h, selected, tool, styleItemsEl, showFill, toolsCollapsed]
		tick().then(placeStyleItems)
	})

	/** A solid line label's background. */
	const labelFillCss = (el: PathElement) => strokeCss((el.labelFill as string | undefined) ?? el.stroke)

	/** Sets the text colour of the selected elements with text; undefined goes back to the line's colour. */
	function setTextColor(color: string | undefined) {
		restyleText((el) => withTextColor(el, color), color ?? 'default')
	}

	/** Sets the opacity of the selected texts, each in its own colour (or the next text box's). */
	function fadeText(alpha: number) {
		restyleText((el) => withTextAlpha(el, alpha), withAlpha(style.textColor, alpha))
	}

	/**
	 * Restyles the selected elements' text. The next text box takes a selected one's colour, as the next shape takes a
	 * shape's; with none selected (a text tool in hand) it takes `next`. A label's colour stays its shape's.
	 */
	function restyleText(change: (el: DrawingElement) => DrawingElement, next: string) {
		if (!selected.size) {
			if (textTool) style.textColor = next
			return
		}
		commit(update(elements, selected, change))
		const box = selectedElements.find((el) => el.type === 'text')
		if (box) style.textColor = box.stroke ?? 'default'
	}

	/** The opacity row for the text shown, where its colours have none of their own (`text-color.ts`). */
	function textOpacity(words: boolean) {
		const target = textColorSource
		const now = textColorValue || (target && target.type !== 'text' ? parseColor(target.stroke || 'default').base : 'default')
		return textOpacitySection({ now, words, fade: target && !fadesText(target) ? undefined : fadeText })
	}

	/**
	 * Text colour: with text selected in the editor, the selection's colour (as in notes); otherwise the
	 * whole text's.
	 */
	function textColorMenu(): Menu {
		const view = textEditor?.view
		if (view && !view.state.selection.main.empty && session.options.textStyles) {
			return pickerMenu('Colour of the selected text', () => {
				const now = formatState(view.state).color ?? 'default'
				return [
					swatchSection(
						[defaultSwatch, ...themeColors.map((c) => ({ value: c, label: colorTitle(c), css: strokeCss(c) }))],
						() => now,
						(v) => {
							applyColor(view, v === 'default' ? null : v)
							editorVersion++
						}
					),
					// (A word's colour is a mark in the Markdown, a theme colour's name: only the text has an opacity.)
					textOpacity(true)
				]
			})
		}
		return pickerMenu('Text colour', () => {
			const target = textColorSource
			// (A text box, or the text tool's next one: their text colour is their line colour.)
			const ownColor = !target || target.type === 'text'
			// (A text box's colour is a line colour: unset is 'default'.)
			const colors = drawingColorSections({
				host: session.host.colors,
				unset: target && !ownColor ? sameAsLineSwatch(target.stroke && parseColor(target.stroke).base) : defaultSwatch,
				css: strokeCss,
				now: textColorValue || (ownColor ? 'default' : ''),
				pick: (v) => setTextColor(v || undefined),
				fade: fadeText
			})
			// (Following its line, a text has no colour in the menu, but its opacity can be set all the same.)
			return textColorValue || ownColor ? colors : [...colors, textOpacity(false)]
		})
	}

	/** Sets the background of the selected text boxes (and tables); 'none' takes it away. Shapes keep their fill. */
	function setTextFill(fill: string) {
		commit(
			update(elements, selected, (el) => {
				if (el.type !== 'text') return el
				const next: Record<string, unknown> = { ...el, fill }
				if (fill === 'none') delete next.fill
				return next as DrawingElement
			})
		)
	}

	/**
	 * Sizes the selected text boxes to their text (`auto`; measured and saved once shown, `measure`) or fixes
	 * the width they have, their text wrapping in it (`text-size.ts`).
	 */
	function setTextSizing(auto: boolean) {
		commit(update(elements, selected, (el) => withSizing(el, auto)))
	}

	/** A text box's width: sized to its text, or fixed (the text wraps in it; a side handle's drag sets it too). */
	function textSizeMenu(): Menu {
		const menu = new Menu()
		menu.addItem((i) => i.setTitle('Auto size').setChecked(autoSizeValue).onClick(() => setTextSizing(true)))
		menu.addItem((i) => i.setTitle('Fixed width').setChecked(!autoSizeValue).onClick(() => setTextSizing(false)))
		return menu
	}

	/** A text box's background colour. */
	function textFillMenu(): Menu {
		return pickerMenu('Background', () =>
			drawingColorSections({ host: session.host.colors, unset: { value: 'none', label: 'No background', css: '' }, css: fillCss, now: textFillValue, pick: setTextFill })
		)
	}

	/** A line label's background: a gap in the line, a solid box (in a colour), or nothing. */
	function labelMenu(): Menu {
		return pickerMenu('Label background', () => {
			const target = formatTarget && isPath(formatTarget) ? formatTarget : null
			const fill = (target?.labelFill as string | undefined) ?? ''
			return [
				section({
					columns: labelStyles.length,
					cell: { w: 54, h: 30 },
					options: labelStyles.map((l) => ({ value: l.value, label: l.label, draw: (g: SVGGElement, w: number, h: number) => drawLabelStyle(g, w, h, l.value) })),
					isOn: (v) => labelStyleValue === v,
					pick: (v) => setStyle({ labelStyle: v } as Partial<DrawingElement>)
				}),
				...(labelStyleValue === 'solid'
					? drawingColorSections({
							host: session.host.colors,
							unset: sameAsLineSwatch(target?.stroke),
							css: strokeCss,
							now: fill,
							pick: (v) => setStyle({ labelFill: v || undefined } as Partial<DrawingElement>),
							title: 'Background'
						})
					: [])
			]
		})
	}

	/** A line's colour, or a shape's fill: the colour tabs and the opacity (`color-menus.ts`). */
	function colorMenu(kind: 'stroke' | 'fill'): Menu {
		const pick = (v: string) => setStyle({ [kind]: v })
		const none = kind === 'stroke' ? 'default' : 'none'
		// (Several selected keep their own colours.)
		const fade = (alpha: number) => setStyle({ [kind]: withAlpha((current[kind] as string | undefined) ?? none, alpha) }, (el) => ({ [kind]: withAlpha((el[kind] as string | undefined) ?? none, alpha) }))
		if (kind === 'stroke') {
			return pickerMenu('Line colour', () => drawingColorSections({ host: session.host.colors, unset: defaultSwatch, css: strokeCss, now: currentStroke, pick, fade }))
		}
		return pickerMenu('Fill', () =>
			drawingColorSections({
				host: session.host.colors,
				unset: { value: 'none', label: 'No fill', css: '' },
				// (A swatch shows the colour itself; the fill drawn, and its opacity tiles, a theme colour's tint.)
				css: (v) => (v === 'default' ? fillCss(v) : strokeCss(v)),
				opacityCss: fillCss,
				now: currentFill,
				pick,
				fade
			})
		)
	}

	// (A borderless idea's line goes back to its branch's width.)
	const clearWidth = () => (sizesPen ? setWidth(4) : ideaLineWidth !== null ? clearIdeaWidth() : setStyle({ strokeWidth: 2 }))

	/** The selected idea's own line width removed (not through `setStyle`, which would also clear new shapes' width). */
	function clearIdeaWidth() {
		commit(
			update(elements, selected, (el) => {
				const next: Record<string, unknown> = { ...el }
				delete next.strokeWidth
				return next as DrawingElement
			})
		)
	}

	/** A style button showing a picture of its current value, drawn again when that changes. */
	const glyphButton = (paint: (g: SVGGElement) => void) => (button: HTMLElement) => {
		const svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'oxidian-glyph' })
		paint(svgEl('g', { class: 'oxidian-picker-glyph' }, svg))
		button.replaceChildren(svg)
	}

	/** Wires a style bar button (menu, hover, right-click to reset). */
	const styleButton = (spec: Parameters<StyleMenus['attach']>[1]) => (el: HTMLElement) => menus.attach(el, spec)

	const bindLabels: Record<BindableKey, string> = { x: 'Left', y: 'Top', w: 'Width', h: 'Height', angle: 'Rotation', stroke: 'Line colour', fill: 'Fill' }

	function zoomTo(zoom: number) {
		zoomAt({ x: size.w / 2, y: size.h / 2 }, zoom / camera.zoom)
	}

	function zoomMenu(e: MouseEvent) {
		e.preventDefault()
		e.stopPropagation()
		const menu = new Menu()
		menu.addItem((i) => i.setTitle('Zoom in').setIcon('lucide-zoom-in').onClick(() => zoomBy(1 + buttonZoomStep)))
		menu.addItem((i) => i.setTitle('Zoom out').setIcon('lucide-zoom-out').onClick(() => zoomBy(1 / (1 + buttonZoomStep))))
		menu.addSeparator()
		for (const z of [0.5, 1, 2]) menu.addItem((i) => i.setTitle(`Zoom to ${z * 100}%`).setChecked(Math.abs(camera.zoom - z) < 0.005).onClick(() => zoomTo(z)))
		menu.addSeparator()
		menu.addItem((i) => i.setTitle('Fit content').setIcon('lucide-scan').onClick(fitView))
		if (selected.size) menu.addItem((i) => i.setTitle('Fit selection').setIcon('lucide-scan-search').onClick(() => fitBox(boundsOfAll(selectedElements))))
		menu.addSeparator()
		if (offers('minimap')) menu.addItem((i) => i.setTitle(titleWithShortcut('Map of the drawing', ['Alt', 'M'])).setIcon('lucide-map').setChecked(panels.minimap).onClick(() => setPanel('minimap', !panels.minimap)))
		if (offers('fields')) menu.addItem((i) => i.setTitle(titleWithShortcut('Position and size', ['Alt', '/'])).setIcon('lucide-ruler').setChecked(panels.fields).onClick(() => setPanel('fields', !panels.fields)))
		menu.addItem((i) => i.setTitle(titleWithShortcut('All commands', ['Mod', '/'])).setIcon('lucide-command').onClick(openCommands))
		// From the keyboard (Shift+F10, the Menu key) there's no pointer: under the label.
		const label = (e.target as HTMLElement | null)?.closest<HTMLElement>('.oxidian-drawing-zoom-level')
		if (!e.clientX && !e.clientY && label) {
			const r = label.getBoundingClientRect()
			menu.showAtPosition({ x: r.left, y: r.bottom + 4 }, label.ownerDocument)
		} else menu.showAtMouseEvent(e)
	}

	function zoomBy(factor: number) {
		zoomAt({ x: size.w / 2, y: size.h / 2 }, factor)
	}

	onDestroy(() => {
		closeFormatter()
		if (editing) finishEditing()
		menus.close()
	})
</script>

{#snippet labelBox(el: DrawingElement)}
	{#if el.text && el.id !== editing}
		{@const look = textLook(el)}
		<foreignObject x={el.x} y={el.y} width={Math.max(1, el.w)} height={Math.max(1, el.h)} transform={transformOf(el)}>
			<div
				class={['oxidian-drawing-label', `is-${el.align ?? 'center'}`, `is-v-${el.valign ?? 'middle'}`]}
				style:font-size={`${el.fontSize ?? 16}px`}
				style:color={look.css}
				style:opacity={look.opacity}
			>
				<div class="oxidian-drawing-md" use:markdown={{ text: el.text, id: el.id, version: session.valuesVersion }}></div>
			</div>
		</foreignObject>
	{/if}
{/snippet}

<!-- An element; `part`, one part of one split at a page's edge (`paper-split.ts`): in that part's paper, clipped to it. -->
{#snippet element(el: DrawingElement, part: PaperPart | null = null)}
	{@const errors = bindErrors.get(el.id)}
	{@const paper = part ? themeOf(part.paper) : paperOf(el, session.host)}
	<!-- (A highlighter's paint follows the paper under it: over paper its opacity is its fill's, `paper.ts`.) -->
	{@const highlighter = isStroke(el) && el.highlighter ? highlighterPaint(el, part ? part.paper : highlightPaperOf(el, session.host)) : null}
	<!-- (A part drawn whole, under the others, has no clip: `PaperPart.whole`.) -->
	{@const clip = part && !part.whole ? `url(#${uid}-paper-${partId(el.id, part)})` : undefined}
	<!-- (Over a host's paper, a PDF's page, the paper's theme class: its colours and the highlighter's blend.)
	     (A part's clip is on the group, but a highlighter's is on its own path: a clipped group would keep its
	     blend from reaching the page. So would an opacity: a moved part of a page has its own, `DrawingPiece`.) -->
	<g class={['oxidian-drawing-el', paperClass(paper), { 'has-error': errors && Object.keys(errors).length }]} data-id={el.id} opacity={highlighter?.opacity ?? (isPiece(el) ? 1 : (el.opacity ?? 1))} clip-path={highlighter ? undefined : clip}>
		{#if clip && part}
			<clipPath id={`${uid}-paper-${partId(el.id, part)}`} clipPathUnits="userSpaceOnUse">
				<path d={part.clip} clip-rule="evenodd" transform={highlighter ? untransformOf(el) : undefined} />
			</clipPath>
		{/if}
		{#if el.type === 'rectangle'}
			<!-- → GOTCHA: SVG caps `rx` and `ry` each to its own half side, so a big radius alone (a pill's 999) draws an
			     ellipse. Both are given, capped to the shorter half, which rounds the ends and keeps the sides straight. -->
			{@const corner = Math.min(Number(el.radius ?? 0), Math.max(0, el.w) / 2, Math.max(0, el.h) / 2)}
			<rect x={el.x} y={el.y} width={Math.max(0, el.w)} height={Math.max(0, el.h)} rx={corner} ry={corner} fill={fillCss(el.fill)} stroke={strokeCss(el.stroke)} stroke-width={drawnBorderless.has(el.id) ? 0 : (el.strokeWidth ?? 2)} stroke-dasharray={dash(el)} class={{ 'oxidian-flow': !!flow(el) }} style={flow(el)} stroke-linecap={edgeLook(el).cap} transform={transformOf(el)} />
			{@render labelBox(el)}
		{:else if el.type === 'ellipse' && isArc(el)}
			<!-- A slice of the ellipse: a wedge through its centre, or (open) only its curve (`ellipse-arc.ts`). -->
			<g transform={transformOf(el)}>
				<path d={arcPathD(el.w, el.h, el.arcFrom ?? 0, el.arcSweep!, !!el.arcOpen)} transform={`translate(${el.x} ${el.y})`} fill={el.arcOpen ? 'none' : fillCss(el.fill)} stroke={strokeCss(el.stroke)} stroke-width={el.strokeWidth ?? 2} stroke-dasharray={dash(el)} class={{ 'oxidian-flow': !!flow(el) }} style={flow(el)} stroke-linecap={edgeLook(el).cap} stroke-linejoin={edgeLook(el).join} />
			</g>
			{@render labelBox(el)}
		{:else if el.type === 'ellipse'}
			<ellipse cx={el.x + el.w / 2} cy={el.y + el.h / 2} rx={Math.max(0, el.w / 2)} ry={Math.max(0, el.h / 2)} fill={fillCss(el.fill)} stroke={strokeCss(el.stroke)} stroke-width={el.strokeWidth ?? 2} stroke-dasharray={dash(el)} class={{ 'oxidian-flow': !!flow(el) }} style={flow(el)} stroke-linecap={edgeLook(el).cap} transform={transformOf(el)} />
			{@render labelBox(el)}
		{:else if el.type === 'diamond'}
			<polygon points={`${el.x + el.w / 2},${el.y} ${el.x + el.w},${el.y + el.h / 2} ${el.x + el.w / 2},${el.y + el.h} ${el.x},${el.y + el.h / 2}`} fill={fillCss(el.fill)} stroke={strokeCss(el.stroke)} stroke-width={el.strokeWidth ?? 2} stroke-dasharray={dash(el)} class={{ 'oxidian-flow': !!flow(el) }} style={flow(el)} stroke-linecap={edgeLook(el).cap} stroke-linejoin={edgeLook(el).join} transform={transformOf(el)} />
			{@render labelBox(el)}
		{:else if el.type === 'frame'}
			{#if !(frame && frameElement?.id === el.id)}
				<g transform={transformOf(el)}>
					<rect class="oxidian-drawing-frame" x={el.x} y={el.y} width={Math.max(0, el.w)} height={Math.max(0, el.h)} rx="4" />
					<text class="oxidian-drawing-frame-name" x={el.x + 2} y={el.y - 8}>{el.name ?? 'Frame'}</text>
				</g>
			{/if}
		{:else if el.type === 'image'}
			{@const src = typeof el.src === 'string' ? el.src : ''}
			{@const url = src ? session.host.imageUrl?.(src) : null}
			{#if url && isCropped(el)}
				<!-- Cropped: the whole picture, placed where it lies, seen through the box (a nested svg clips to itself). -->
				{@const whole = wholePictureRect(el)}
				<g transform={transformOf(el)}>
					<svg x={el.x} y={el.y} width={Math.max(1, el.w)} height={Math.max(1, el.h)} class="oxidian-drawing-cropped">
						<image class={{ 'oxidian-ink-picture': isInkPicture(el) }} href={url} x={whole.x - el.x} y={whole.y - el.y} width={Math.max(1, whole.w)} height={Math.max(1, whole.h)} preserveAspectRatio="none" />
					</svg>
				</g>
			{:else if url}
				<image class={{ 'oxidian-ink-picture': isInkPicture(el) }} href={url} x={el.x} y={el.y} width={Math.max(1, el.w)} height={Math.max(1, el.h)} preserveAspectRatio="none" transform={transformOf(el)} />
			{:else}
				<!-- Its file isn't in the vault (deleted, or not synced yet): where it was, and what it was. -->
				<g transform={transformOf(el)} class="oxidian-drawing-missing-image">
					<rect x={el.x} y={el.y} width={Math.max(1, el.w)} height={Math.max(1, el.h)} rx="4" />
					<text x={el.x + el.w / 2} y={el.y + el.h / 2} text-anchor="middle">Missing image: {src.slice(src.lastIndexOf('/') + 1)}</text>
				</g>
			{/if}
		{:else if el.type === 'icon'}
			<foreignObject x={el.x} y={el.y} width={Math.max(1, el.w)} height={Math.max(1, el.h)} transform={transformOf(el)}>
				<!-- (Drawn again only when the icon changes, not on every frame of a move.) -->
				{#key el.icon}
					<div class="oxidian-drawing-icon" style:color={strokeCss(el.stroke)} style:--icon-stroke={`${el.strokeWidth ?? 2}px`} style:font-size={`${Math.max(0, Math.min(el.w, el.h)) * 0.85}px`} {@attach (div: HTMLElement) => untrack(() => drawIcon(div, el.icon ?? ''))}></div>
				{/key}
			</foreignObject>
		{:else if isChart(el)}
			<DrawingChart element={el} context={session.chartContext} version={session.valuesVersion} interactive={mode === 'edit' && enteredChart === el.id} transform={transformOf(el)} />
		{:else if isPlot(el)}
			<DrawingPlot element={el} context={session.chartContext} version={session.valuesVersion} overrides={plotOverrides[el.id] ?? {}} interactive={mode === 'edit' && enteredChart === el.id} transform={transformOf(el)} />
		{:else if isPdf(el)}
			<!-- A region or page of a PDF, drawn from the PDF at the density it's shown at. -->
			<DrawingPdf element={el} sourcePath={session.path ?? ''} zoom={mode === 'edit' ? camera.zoom : 1} transform={transformOf(el)} />
		{:else if isPiece(el)}
			<!-- A part of the host's page, moved: drawn by the host. -->
			<DrawingPiece element={el} pieces={session.host.pieces} zoom={mode === 'edit' ? camera.zoom : 1} transform={transformOf(el)} />
		{:else if isQuote(el)}
			<!-- A quote: its words as a text box shows them, and its source in a muted line under them. -->
			<foreignObject x={el.x} y={el.y} width={Math.max(1, el.w)} height={Math.max(1, el.h)} transform={transformOf(el)}>
				<div class={['oxidian-drawing-text', 'oxidian-drawing-quote', `is-${el.align ?? 'left'}`]} style:font-size={`${el.fontSize ?? 16}px`} style:color={textCss(el)}>
					<div class="oxidian-drawing-md" use:markdown={{ text: el.text, id: el.id, version: session.valuesVersion }}></div>
					<div class="oxidian-drawing-quote-source">{linkLabel(el.link)}</div>
				</div>
			</foreignObject>
		{:else if isEmbed(el)}
			<DrawingEmbed element={el} live={mode !== 'edit' || (tool === 'select' && !cropping)} transform={transformOf(el)} renderEmbed={session.host.renderEmbed} open={openEmbedSource} select={(additive) => selectEmbed(el.id, additive)} release={releaseEmbed} />
		{:else if el.type === 'text'}
			{@const background = textBackground(withTypedSize(el))}
			{@const look = textLook(el)}
			{#if background}
				<!-- (Drawn while editing too: the text is edited on its background.) -->
				<rect x={background.x} y={background.y} width={background.w} height={background.h} rx="4" fill={background.css} transform={transformOf(el)} />
			{/if}
			{#if el.id !== editing}
				<foreignObject x={el.x} y={el.y} width={Math.max(1, el.w)} height={Math.max(1, el.h)} transform={transformOf(el)}>
					<div class={['oxidian-drawing-text', `is-${el.align ?? 'left'}`, { 'is-auto': isAutoSized(el) }]} style:font-size={`${el.fontSize ?? 20}px`} style:color={look.css} style:opacity={look.opacity} use:measure={el.id}>
						<div class="oxidian-drawing-md" use:markdown={{ text: el.text ?? '', id: el.id, version: session.valuesVersion }}></div>
					</div>
				</foreignObject>
			{/if}
		{:else if isPath(el)}
			{@const p = scaledPath(el)}
			{@const r = drawnRoutes.get(el.id)}
			{@const line = r?.points ?? absolutePoints(p)}
			{@const hopped = drawnJumps.get(el.id)}
			{@const label = labelLayout(el, line)}
			{@const labelStyle = el.labelStyle ?? defaultLabelStyle}
			{@const cut = label && labelStyle === 'cutout' ? `${uid}-cut-${el.id}` : undefined}
			<g stroke={strokeCss(el.stroke)} stroke-width={el.strokeWidth ?? 2} fill="none" stroke-linecap={edgeLook(el).cap} stroke-linejoin={edgeLook(el).join} transform={transformOf(el)}>
				{#if label && cut}
					{@const reach = unionOf([boundsOf(p), label.box])!}
					{@const room = 40 + (el.strokeWidth ?? 2) * 4}
					<!-- The gap round the label: everything the line covers, but the label's box. -->
					<mask id={cut} maskUnits="userSpaceOnUse" x={reach.x - room} y={reach.y - room} width={reach.w + room * 2} height={reach.h + room * 2}>
						<rect x={reach.x - room} y={reach.y - room} width={reach.w + room * 2} height={reach.h + room * 2} fill="white" stroke="none" />
						<rect x={label.box.x} y={label.box.y} width={label.box.w} height={label.box.h} rx="4" fill="black" stroke="none" />
					</mask>
				{/if}
				{#if el.closed}
					<!-- A closed line: a polygon, filled as a shape is (`polygon.ts`); never routed, no ends. -->
					<path d={closedPathD(absolutePoints(p))} fill={fillCss(el.fill)} fill-rule="evenodd" mask={cut && `url(#${cut})`} stroke-dasharray={dash(el)} class={{ 'oxidian-flow': !!flow(el) }} style={flow(el)} />
					<path class="oxidian-drawing-hit" d={closedPathD(absolutePoints(p))} />
				{:else if hopped}
					<path d={hopped} mask={cut && `url(#${cut})`} stroke-dasharray={dash(el)} class={{ 'oxidian-flow': !!flow(el) }} style={flow(el)} />
					<path class="oxidian-drawing-hit" d={hopped} />
				{:else if r}
					<path d={r.d} mask={cut && `url(#${cut})`} stroke-dasharray={dash(el)} class={{ 'oxidian-flow': !!flow(el) }} style={flow(el)} />
					<path class="oxidian-drawing-hit" d={r.d} />
				{:else}
					<polyline points={pathPoints(p)} mask={cut && `url(#${cut})`} stroke-dasharray={dash(el)} class={{ 'oxidian-flow': !!flow(el) }} style={flow(el)} />
					<polyline class="oxidian-drawing-hit" points={pathPoints(p)} />
				{/if}
				{#each el.closed ? [] : [lineEnd(p, line, true), lineEnd(p, line, false)] as end}
					{#if end}
						<!-- (Heads are round whichever the line's ends are: a pointed tip would reach past where the line ends.) -->
						<g transform={end.transform} stroke-linecap="round" stroke-linejoin="round">
							{#each end.parts as part}
								<path d={part.d} fill={part.fill === 'ink' ? strokeCss(el.stroke) : part.fill === 'paper' ? 'var(--background-primary)' : 'none'} />
							{/each}
						</g>
					{/if}
				{/each}
				{#if label && el.id !== editing}
					{@const look = textLook(el)}
					{#if labelStyle === 'solid'}
						<rect x={label.box.x} y={label.box.y} width={label.box.w} height={label.box.h} rx="4" fill={labelFillCss(el)} stroke="none" />
					{/if}
					<!-- Wider and taller than the label, so it can grow before it's measured again; centred in it. -->
					<foreignObject class="oxidian-drawing-line-label-holder" x={label.center.x - labelMaxWidth / 2} y={label.center.y - 300} width={labelMaxWidth} height="600">
						<div class="oxidian-drawing-line-label-place">
							<div
								class={['oxidian-drawing-line-label', `is-${el.align ?? 'center'}`]}
								style:font-size={`${el.fontSize ?? defaultLabelSize}px`}
								style:color={look.css}
								style:opacity={look.opacity}
								use:measureLabel={el.id}
							>
								<div class="oxidian-drawing-md" use:markdown={{ text: el.text ?? '', id: el.id, version: session.valuesVersion }}></div>
							</div>
						</div>
					</foreignObject>
				{/if}
			</g>
		{:else if isStroke(el)}
			{@const centre = strokeCentre(el, savedById.get(el.id))}
			{@const filled = !el.highlighter && fillCss(el.fill) !== 'none'}
			{@const dashes = el.highlighter ? null : strokeDashes(el.strokeStyle, el.size)}
			<g transform={transformOf(el)}>
				{#if filled}
					<!-- Filled as a shape is: the stroke's middle line, closed. -->
					<path d={centre.closed} fill={fillCss(el.fill)} />
				{/if}
				{#if dashes}
					<!-- Dashes cut along the middle line, so the ink keeps its own width in each dash. -->
					<mask id={`${uid}-dash-${partId(el.id, part)}`}>
						<path d={centre.open} fill="none" stroke="white" stroke-width={el.size * 1.3} stroke-dasharray={dashes.join(' ')} stroke-linecap="round" />
					</mask>
				{/if}
				{#if isLayered(el)}
					<g mask={dashes ? `url(#${uid}-dash-${partId(el.id, part)})` : undefined}>
						{@render layeredInk(shownLayers(el, savedById.get(el.id)), el.stroke, isPencil(el) ? grainScale(el) : null, el)}
					</g>
				{:else}
					<path
						d={strokeD(el, savedById.get(el.id))}
						fill={highlighter?.fill ?? strokeCss(el.stroke)}
						fill-opacity={highlighter?.fillOpacity}
						class={{ 'is-highlighter': el.highlighter }}
						mask={dashes ? `url(#${uid}-dash-${partId(el.id, part)})` : undefined}
						clip-path={highlighter ? clip : undefined}
					/>
				{/if}
			</g>
		{/if}
	</g>
{/snippet}

<!-- An element as shown: drawn once, or (crossing a page's edge, over a host's paper) once per paper it lies on. -->
{#snippet shownElement(el: DrawingElement)}
	{@const parts = paperSplit(el)}
	{#if parts}
		{#each parts as part (part.paper)}
			{@render element(el, part)}
		{/each}
	{:else}
		{@render element(el)}
	{/if}
{/snippet}

<!-- A mind map's branches (`mindmap.ts`), under everything else. -->
<!-- Branches by colour (`branchLayers`): each colour's drawn at full strength and faded as one group, so faint
     lines crossing or meeting stay even. -->
{#snippet mindBranchesOf(list: Branch[])}
	{#each branchLayers(list) as layer (`${layer.color}|${layer.opacity}`)}
		<g class="oxidian-mind-branches" opacity={layer.opacity < 1 ? layer.opacity : undefined}>
			{#each layer.branches as branch (branch.id)}
				<g class="oxidian-mind-branch" stroke={strokeCss(layer.color)} stroke-width={branch.width} stroke-linecap="round" stroke-linejoin="round">
					{#if branch.filled}
						<path d={branch.d} fill={strokeCss(layer.color)} stroke="none" />
					{:else}
						<path d={branch.d} fill="none" />
					{/if}
					{#if branch.under}
						<path d={branch.under} fill="none" />
					{/if}
				</g>
			{/each}
		</g>
	{/each}
{/snippet}

<!-- Fold buttons on ideas (`foldButtons`): a collapsed idea's count of what it hides, or "−" to collapse. -->
{#snippet foldButtonsOf(list: typeof foldButtons)}
	{#each list as fold (fold.id)}
		{@const width = 14 + String(fold.under).length * 7}
		<g class={['oxidian-mind-fold', { 'is-collapsed': fold.collapsed }]} data-mind-fold={fold.id} transform={`translate(${fold.x} ${fold.y})`} style:--oxidian-fold-color={strokeCss(fold.color)}>
			<title>{fold.collapsed ? `Show the ${fold.under} hidden idea${fold.under === 1 ? '' : 's'}` : 'Collapse its ideas'}</title>
			{#if fold.collapsed}
				<rect x={-width / 2} y="-9" width={width} height="18" rx="9" />
				<text y="4" text-anchor="middle">{fold.under}</text>
			{:else}
				<circle r="8" />
				<path d="M-4,0 H4" />
			{/if}
		</g>
	{/each}
{/snippet}

<!-- Ink drawn in layers (`stroke-ink.ts`): filled with the colour alone and faded as one, a pencil's (`grain`, its scale)
     through the paper's grain. -->
{#snippet layeredInk(layers: InkLayer[], stroke: string | undefined, grain: number | null, at: Point | null = null)}
	{@const color = layerColor(stroke)}
	<!-- (The grain is the drawing's paper's, not the stroke's own: as the pen lifts, the ink moves into its frame (`at`), and the grain must not.) -->
	<g fill={color.fill} opacity={color.opacity} mask={grain === null ? undefined : `url(#${pencilId(grain)})`}>
		<g transform={at ? `translate(${at.x} ${at.y})` : undefined}>
			{#each layers as layer, i (i)}
				<path d={layer.d} fill-opacity={layer.opacity < 1 ? layer.opacity : undefined} />
			{/each}
		</g>
	</g>
{/snippet}

<!-- The paper's grain, which pencil strokes are seen through: a mask for each scale in use (`grainScale`). -->
{#snippet pencilGrain()}
	<defs>
		{#each pencilGrains as scale (scale)}
			<pattern id={`${pencilId(scale)}-paper`} width={scale} height={scale} patternUnits="userSpaceOnUse" patternTransform={grainTurn}>
				<image href={grainPicture()} width={scale} height={scale} preserveAspectRatio="none" />
			</pattern>
			<mask id={pencilId(scale)}>
				<rect x={-grainReach} y={-grainReach} width={2 * grainReach} height={2 * grainReach} fill={`url(#${pencilId(scale)}-paper)`} />
			</mask>
		{/each}
	</defs>
{/snippet}

{#if mode === 'picture'}
	<!-- Clicks only open links inside the picture, which are reachable as links; hovering one only previews its note. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_mouse_events_have_key_events -->
	<svg
		class="oxidian-drawing-picture"
		viewBox={`${pictureBox.x} ${pictureBox.y} ${pictureBox.w} ${pictureBox.h}`}
		style:aspect-ratio={`${pictureBox.w} / ${pictureBox.h}`}
		style:max-width={`${pictureBox.w}px`}
		role="img"
		onclick={onClick}
		onmouseover={onLinkHover}
	>
		{@render pencilGrain()}
		{@render mindBranchesOf(branches)}
		{#each shown as el (el.id)}
			{@render shownElement(el)}
		{/each}
		{@render foldButtonsOf(foldButtons)}
	</svg>
{:else}
	<!-- (Hovering a link only previews its note, as in notes: nothing a key would do.) -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_mouse_events_have_key_events -->
	<div
		class={['oxidian-drawing-editor', `is-tool-${tool}`, { 'has-background': !!background, 'is-pass-through': !!hostTool?.passThrough, 'is-zen': zen }]}
		style:height={height ? `${height}px` : undefined}
		bind:this={root}
		onfocusin={onFocusIn}
		onfocusout={onFocusOut}
		onclickcapture={onClickCapture}
		tabindex="-1"
		role="application"
		aria-labelledby={labelId}
		onkeydown={onKeyDown}
		oncontextmenu={onContextMenu}
		oncopy={onCopy}
		ondragover={onDragOver}
		ondrop={onDrop}
		oncut={onCut}
		onpaste={onPaste}
		onpointermove={bareMoved}
		onpointerout={bareLeft}
	>
		{#if background}
			<!-- The host's layer (a PDF's pages), under the canvas in its stacking context, so the elements' blends
			     mix with it. Presses reach it only while a host's tool passes them through; the wheel still pans
			     and zooms then. -->
			<div class="oxidian-drawing-background" role="presentation" bind:this={backgroundEl} style:cursor={hostTool?.passThrough ? hostTool.cursor : undefined} onwheel={onWheel} onpointermove={sharePointer} onpointerleave={pointerLeft}></div>
		{/if}
		<svg
			bind:this={svg}
			class="oxidian-drawing-canvas"
			class:is-erasing={!!eraserAt}
			style:cursor={hostTool && !hostTool.passThrough ? hostTool.cursor : undefined}
			role="presentation"
			onpointerdown={pressed}
			onpointermove={pointerMoved}
			onpointerup={released}
			onpointercancel={onPointerCancel}
			onpointerleave={(e) => {
				iconHover = null
				eraserAt = null
				pointerLeft(e)
			}}
			onwheel={onWheel}
			ondblclick={onDoubleClick}
			onclick={onClick}
			onmouseover={onLinkHover}
			{@attach longPressMenu({ onStart: cancelGesture, accepts: longPressAccepts })}
		>
			{@render pencilGrain()}
			{#if session.options.grid}
				<defs>
					<pattern id="oxidian-grid" width={gridSize * camera.zoom} height={gridSize * camera.zoom} x={camera.x} y={camera.y} patternUnits="userSpaceOnUse">
						<circle cx="1" cy="1" r="1" class="oxidian-drawing-grid-dot" />
					</pattern>
				</defs>
				<rect width="100%" height="100%" fill="url(#oxidian-grid)" />
			{/if}
			<g transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
				{@render mindBranchesOf(drawnBranches)}
				{#each drawn as el (el.id)}
					{@render shownElement(el)}
				{/each}
				{@render foldButtonsOf(foldButtons)}
				{#if session.commentTarget && shownById.get(session.commentTarget)}
					{@const target = shownById.get(session.commentTarget)!}
					{@const box = boundsOf(target)}
					<!-- The element a hovered or open comment is on. -->
					<rect class="oxidian-drawing-comment-target" x={box.x - 4} y={box.y - 4} width={box.w + 8} height={box.h + 8} rx="4" />
				{/if}
				{#if mindDrop && shownById.get(mindDrop.id)}
					{@const target = shownById.get(mindDrop.id)!}
					<!-- Where what's dragged would branch from, dropped now: outlined, and (dropped near it) the
					     branch it would get, to the pointer. -->
					<rect class="oxidian-mind-drop" x={target.x - 6} y={target.y - 6} width={target.w + 12} height={target.h + 12} rx="10" />
					{#if mindDrop.from}
						{@const a = mindDrop.from}
						{@const b = mindDrop.to}
						{@const across = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)}
						<path
							class="oxidian-mind-drop-line"
							d={across ? `M${a.x},${a.y} C${(a.x + b.x) / 2},${a.y} ${(a.x + b.x) / 2},${b.y} ${b.x},${b.y}` : `M${a.x},${a.y} C${a.x},${(a.y + b.y) / 2} ${b.x},${(a.y + b.y) / 2} ${b.x},${b.y}`}
						/>
					{/if}
				{/if}
				{#if tool === 'icon' && placingIcon && (iconDraft || iconHover)}
					{@const ghost = iconDraft ?? { x: iconHover!.x - iconSide / 2, y: iconHover!.y - iconSide / 2, w: iconSide, h: iconSide }}
					{@const icon = placingIcon}
					<!-- Where the icon would go. -->
					<foreignObject class="oxidian-drawing-icon-ghost" x={ghost.x} y={ghost.y} width={Math.max(1, ghost.w)} height={Math.max(1, ghost.h)}>
						<div class="oxidian-drawing-icon" style:color={strokeCss(style.stroke)} style:font-size={`${ghost.w * 0.85}px`} {@attach (div: HTMLElement) => drawIcon(div, icon)}></div>
					</foreignObject>
				{/if}
				{#if liveLayers.length}
					{@const highlighting = tool === 'highlighter'}
					<!-- (Over a host's paper, in the colours of the paper under its middle, as it will be once saved; across
					     a page's edge, split as it will be, each part clipped to its paper, `paper-split.ts`.) -->
					{@const parts = paperSplit({ id: 'live', type: 'stroke', ...liveBounds(), points: [], size: livePenSize(), stroke: highlighting ? highlighterInk(style.stroke) : style.stroke, highlighter: highlighting, brush: liveBrush(), fadeBy: liveFadeBy(), pressure: livePressure, widthBy: style.widthBy })}
					{#each parts ?? [null] as part (part ? (part.paper ?? 'beside') : 'whole')}
						{@const paper = part ? themeOf(part.paper) : session.host.paperAt ? paperOf(liveBounds(), session.host) : null}
						{@const highlight = part ? part.paper : session.host.paperAt ? highlightPaperOf(liveBounds(), session.host) : null}
						{@const ink = highlighting ? highlighterPaint({ stroke: highlighterInk(style.stroke) }, highlight).fill : strokeCss(style.stroke)}
						{#if part && !part.whole}
							<clipPath id={`${uid}-live-paper-${part.paper ?? 'beside'}`} clipPathUnits="userSpaceOnUse">
								<path d={part.clip} clip-rule="evenodd" />
							</clipPath>
						{/if}
						{@const clip = part && !part.whole ? `url(#${uid}-live-paper-${part.paper ?? 'beside'})` : undefined}
						{#if isLayered({ highlighter: highlighting, brush: liveBrush(), fadeBy: liveFadeBy(), pressure: livePressure, widthBy: style.widthBy })}
							<g class={paperClass(paper)} clip-path={clip}>
								{@render layeredInk(liveLayers, style.stroke, liveBrush() === 'pencil' ? grainScale({ grain: livePixel, size: livePenSize() }) : null)}
							</g>
						{:else}
							<path d={liveLayers[0].d} fill={ink} class={[paperClass(paper), { 'is-highlighter': highlighting }]} clip-path={clip} />
						{/if}
					{/each}
				{/if}
			</g>

			{#if eraserAt}
				<!-- What the eraser takes: exactly the ink this circle touches. -->
				<circle class="oxidian-drawing-eraser" cx={eraserAt.x} cy={eraserAt.y} r={eraserRadius} />
			{/if}

			{#each guides as guide}
				{#if guide.x !== undefined}<line class="oxidian-drawing-guide" x1={guide.x * camera.zoom + camera.x} x2={guide.x * camera.zoom + camera.x} y1="0" y2="100%" />{/if}
				{#if guide.y !== undefined}<line class="oxidian-drawing-guide" y1={guide.y * camera.zoom + camera.y} y2={guide.y * camera.zoom + camera.y} x1="0" x2="100%" />{/if}
			{/each}

			{#if axis}
				<!-- The line Shift keeps the drag to: dashed, as nothing to take hold of, and not the guides' colour, as both can show. -->
				<line class="oxidian-drawing-axis" {...rayLine(screen(axis.through), axis.ray, size)} />
			{/if}
			{#if attachMark}
				{@const a = screen(attachMark.at)}
				<circle class={['oxidian-drawing-attach-mark', { 'is-middle': attachMark.middle }]} cx={a.x} cy={a.y} r="5" />
			{/if}
			{#if marquee}
				{@const a = screen(marquee)}
				<rect class="oxidian-drawing-marquee" x={a.x} y={a.y} width={marquee.w * camera.zoom} height={marquee.h * camera.zoom} />
			{/if}
			{#if lasso && lasso.length > 1}
				<polygon class="oxidian-drawing-marquee" points={lasso.map((p) => `${p.x * camera.zoom + camera.x},${p.y * camera.zoom + camera.y}`).join(' ')} />
			{/if}

			{#if cropping}
				{@const el = shownById.get(cropping.id)}
				{@const url = el && isImage(el) && typeof el.src === 'string' ? session.host.imageUrl?.(el.src) : null}
				{#if el && url}
					<!-- Cropping: the whole picture faintly, the part kept outlined, and its handles (`crop.ts`). -->
					{@const whole = wholePictureRect(el)}
					{@const c = screen(center(el))}
					{@const w0 = screen({ x: whole.x, y: whole.y })}
					{@const tl = screen({ x: el.x, y: el.y })}
					{@const w = el.w * camera.zoom}
					{@const h = el.h * camera.zoom}
					{@const reach = coarse ? 12 : 7}
					<g class="oxidian-drawing-crop" transform={el.angle ? `rotate(${el.angle} ${c.x} ${c.y})` : undefined}>
						<image class="oxidian-drawing-crop-whole" href={url} x={w0.x} y={w0.y} width={whole.w * camera.zoom} height={whole.h * camera.zoom} preserveAspectRatio="none" />
						<rect class="oxidian-drawing-crop-box" data-crop="move" x={tl.x} y={tl.y} width={w} height={h} />
						{#each cropHandles as handle (handle)}
							{@const hx = handle.includes('w') ? tl.x : handle.includes('e') ? tl.x + w : tl.x + w / 2}
							{@const hy = handle.includes('n') ? tl.y : handle.includes('s') ? tl.y + h : tl.y + h / 2}
							{@const side = handle.length === 1}
							<rect
								class={['oxidian-drawing-crop-handle', { 'is-side': side }]}
								data-crop={handle}
								x={hx - (side && (handle === 'n' || handle === 's') ? reach * 1.5 : reach)}
								y={hy - (side && (handle === 'e' || handle === 'w') ? reach * 1.5 : reach)}
								width={(side && (handle === 'n' || handle === 's') ? reach * 3 : reach * 2)}
								height={(side && (handle === 'e' || handle === 'w') ? reach * 3 : reach * 2)}
								style:cursor={resizeCursor(handle as Handle, el.angle ?? 0)}
							/>
						{/each}
					</g>
				{/if}
			{/if}

			{#if selectionBox && 'path' in selectionBox && selectionBox.path}
				{@const pts = absolutePoints(selectionBox.path)}
				{@const route = selectionBox.path.route ?? 'straight'}
				{@const throughPoints = (route === 'straight' || route === 'smooth') && !selectionBox.path.avoid}
				{@const drawn = routes.get(selectionBox.path.id)?.points}
				{#each pts as p, i}
					{#if !readOnly && (throughPoints || i === 0 || i === pts.length - 1)}
						{@const s = screen(drawn && (i === 0 || i === pts.length - 1) ? (i === 0 ? drawn[0] : drawn[drawn.length - 1]) : p)}
						<circle class="oxidian-drawing-handle is-point" data-handle={`point-${i}`} cx={s.x} cy={s.y} r="6" />
					{/if}
				{/each}
				{#if pts.length === 2 && throughPoints && !readOnly}
					{@const m = screen({ x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 })}
					<circle class="oxidian-drawing-handle is-bend" data-handle="point--1" cx={m.x} cy={m.y} r="5" />
				{/if}
			{:else if ideasOnly}
				<!-- Selected ideas: a soft ring in the accent colour, the shape of each, instead of a box with handles. -->
				{#each selectedElements as chosen (chosen.id)}
					{@const el = shownById.get(chosen.id)}
					{#if el}
						{@const tl = screen({ x: el.x, y: el.y })}
						{@const w = el.w * camera.zoom}
						{@const h = el.h * camera.zoom}
						{#if el.type === 'ellipse'}
							<ellipse class="oxidian-mind-selected" cx={tl.x + w / 2} cy={tl.y + h / 2} rx={w / 2 + 4} ry={h / 2 + 4} />
						{:else}
							<rect class="oxidian-mind-selected" x={tl.x - 4} y={tl.y - 4} width={w + 8} height={h + 8} rx={Math.min(Number(el.radius ?? 0) * camera.zoom + 4, h / 2 + 4, w / 2 + 4) || 6} />
						{/if}
					{/if}
				{/each}
			{:else if selectionBox && 'box' in selectionBox && selectionBox.box}
				{@const b = selectionBox.box}
				{@const c = screen(center(b))}
				{@const tl = screen({ x: b.x, y: b.y })}
				{@const angle = selectionBox.angle}
				<g transform={angle ? `rotate(${angle} ${c.x} ${c.y})` : undefined}>
					<rect class="oxidian-drawing-selection" x={tl.x - 4} y={tl.y - 4} width={b.w * camera.zoom + 8} height={b.h * camera.zoom + 8} />
					<!-- (Ideas are sized and placed by their map: no handles.) -->
					{#if tool === 'select' && !ideasOnly && !readOnly}
						{@const zones = selectionZones(tl.x, tl.y, b.w * camera.zoom, b.h * camera.zoom)}
						{#each zones.rotate as z (z.handle)}
							<rect class="oxidian-drawing-zone" data-handle={`rotate-${z.handle}`} x={z.x} y={z.y} width={z.w} height={z.h} style:cursor={rotateCursor(z.handle, angle)} />
						{/each}
						{#each zones.sides as z (z.handle)}
							<rect class="oxidian-drawing-zone" data-handle={z.handle} x={z.x} y={z.y} width={Math.max(0, z.w)} height={Math.max(0, z.h)} style:cursor={resizeCursor(z.handle, angle)} />
						{/each}
						{#each zones.corners as z (z.handle)}
							<rect class="oxidian-drawing-zone" data-handle={z.handle} x={z.x} y={z.y} width={z.w} height={z.h} style:cursor={resizeCursor(z.handle, angle)} />
						{/each}
					{/if}
				</g>
			{/if}
			{#if single && isArc(single) && !readOnly && tool === 'select'}
				<!-- A slice's two ends: drag either round the ellipse to change how much of it there is. Drawn after
				     the resize zones, which reach over the outline, so a press on a handle is the handle's. -->
				{@const ends = arcHandles(single)}
				{@const a = screen(ends.from)}
				{@const b = screen(ends.to)}
				<circle class="oxidian-drawing-handle is-point" data-handle="arc-from" cx={a.x} cy={a.y} r="6" />
				<circle class="oxidian-drawing-handle is-point" data-handle="arc-to" cx={b.x} cy={b.y} r="6" />
			{/if}
			{#each mindAddButtons as button (button.key)}
				<!-- A new idea from the selected one (where its ideas grow), or beside it. A larger circle,
				     unpainted, takes the press around the small one. -->
				<g class={['oxidian-mind-add', { 'is-beside': !button.key.startsWith('child') }]} data-mind-add={button.key} transform={`translate(${button.x} ${button.y})`}>
					<title>{button.title}</title>
					<circle class="oxidian-mind-add-reach" r="11" />
					<circle r="7" />
					<path d="M-3,0 H3 M0,-3 V3" />
				</g>
			{/each}
		</svg>
		{#if presence}
			<!-- The others in the note: their pointers and what they've selected, through this person's camera. -->
			<DrawingPeers {peers} {camera} elements={drawnById} />
		{/if}
		{#if overlay}
			<!-- The host's layer above the canvas (comment pins and cards), fixed to the editor's box. -->
			<div class="oxidian-drawing-overlay" bind:this={overlayEl}></div>
		{/if}
		{#if mode === 'edit' && panels.minimap && offers('minimap') && !zen}
			<DrawingMinimap elements={shown} {camera} {size} move={(next) => (camera = next)} close={() => setPanel('minimap', false)} onwheel={onWheel} />
		{/if}
		{#if findOpen && offers('find')}
			{#key findAsked}
			<DrawingFind count={findMatches.length} index={findIndex} bind:query={findQuery} onquery={() => (findIndex = -1)} next={() => stepFind(1)} previous={() => stepFind(-1)} close={closeFind} />
			{/key}
		{/if}
		{#if palette}
			<DrawingCommands commands={paletteCommands} recent={palette.kind === 'commands' ? recentCommands : []} run={runCommand} close={closePalette} />
		{/if}
		{#if mode === 'edit' && panels.fields && offers('fields') && fieldValues && !zen}
			<div class="oxidian-drawing-fields-panel" role="group" aria-label="Position and size">
				<DrawingFields values={fieldValues} set={setField} disabled={readOnly ? { x: true, y: true, w: true, h: true, angle: true } : { w: selected.size > 1, h: selected.size > 1, angle: selectedElements.some(isPath) }} />
			</div>
		{/if}
		{#each linkMarks as mark (mark.id)}
			<!-- An element's link to another (`linkTo`): click to go there. -->
			<button type="button" class="oxidian-drawing-link-mark clickable-icon" style:left={`${mark.x}px`} style:top={`${mark.y}px`} aria-label={`Go to ${mark.title}`} title={`Go to ${mark.title}`} onclick={() => goToLinked(mark.target)} {@attach icon('lucide-link')}></button>
		{/each}
		{#if host.scrollBounds}
			<DrawingScrollbars {camera} {size} bounds={host.scrollBounds()} move={(next) => (camera = next)} onwheel={onWheel} />
		{/if}

		{#if editingElement}
			{@const el = editingElement}
			{@const isLabel = el.type !== 'text'}
			{@const onLine = isPath(el)}
			{@const tl = onLine ? screen(pointAlong(lineOf(el), labelAtOf(el))) : screen({ x: el.x, y: el.y })}
			{@const fontSize = el.fontSize ?? (isLabel ? 16 : 20)}
			{@const auto = isAutoSized(el)}
			{@const look = textLook(el)}
			<!-- (Over a host's paper, a PDF's page, in the paper's colours as it's drawn once done (`paperOf`): its
			     text, caret and selection, readable on white paper in a dark theme. A text sized to its text is as
			     wide and tall as what's typed, `.is-auto`, and its box follows: `followTypedSize`.) -->
			<div
				class={['oxidian-drawing-textbox', paperClass(paperOf(el, session.host)), isLabel ? 'is-label' : 'is-text', { 'is-line-label': onLine, 'is-auto': auto }, `is-${el.align ?? (isLabel ? 'center' : 'left')}`, `is-v-${isLabel ? (el.valign ?? 'middle') : 'top'}`]}
				style:left={`${tl.x}px`}
				style:top={`${tl.y}px`}
				style:width={auto ? undefined : `${(onLine ? labelMaxWidth : isLabel || el.angle ? Math.max(1, el.w) : Math.max(80, el.w)) * camera.zoom}px`}
				style:height={isLabel && !onLine ? `${Math.max(1, el.h) * camera.zoom}px` : undefined}
				style:min-height={isLabel && !onLine ? undefined : `${Math.max(onLine || auto ? 0 : el.h, fontSize * 1.4) * camera.zoom}px`}
				{@attach followTypedSize}
				style:--oxidian-zoom={camera.zoom}
				style:transform={onLine ? 'translate(-50%, -50%)' : el.angle ? `rotate(${el.angle}deg)` : undefined}
			>
				{#if plainField || !session.host.createTextEditor}
					<textarea
						class="oxidian-drawing-textarea"
						style:font-size={`${fontSize * camera.zoom}px`}
						style:color={look.css}
						style:opacity={look.opacity}
						placeholder={isLabel ? 'Label' : 'Text, links and **$x = 1**'}
						bind:value={editText}
						onbeforeinput={onFieldBeforeInput}
						onkeydown={onEditorKey}
						onblur={onFieldBlur}
						{@attach fitToText}
						{@attach focusField}
					></textarea>
				{:else}
					<!-- Obsidian's editor; keys stay in it (the drawing's own keys are for shapes). -->
					<div
						class="oxidian-drawing-md-editor"
						role="presentation"
						style:font-size={`${fontSize * camera.zoom}px`}
						style:--font-text-size={`${fontSize * camera.zoom}px`}
						style:color={look.css}
						style:opacity={look.opacity}
						onkeydown={(e) => e.stopPropagation()}
						onkeydowncapture={onIdeaEditorKey}
						{@attach mountTextEditor}
					></div>
				{/if}
			</div>
		{/if}

		{#if renaming}
			{@const el = shownById.get(renaming)}
			{#if el}
				{@const tl = screen({ x: el.x, y: el.y })}
				<input
					class="oxidian-drawing-rename"
					style:left={`${tl.x}px`}
					style:top={`${tl.y - 30}px`}
					bind:value={renameText}
					onkeydown={(e) => {
						e.stopPropagation()
						if (e.key !== 'Enter' && e.key !== 'Escape') return
						finishRename()
						root?.focus({ preventScroll: true })
					}}
					onblur={finishRename}
					{@attach takeFocus}
				/>
			{/if}
		{/if}

		{#if zen}
			<!-- Zen hides the corners, tools and style bar; this one button brings them back. -->
			<button type="button" class="oxidian-drawing-zen-exit" onclick={() => (zen = false)}>Show the tools <kbd>Alt+Z</kbd></button>
		{/if}

		<div class="oxidian-drawing-corner is-top-left">
			<div class="oxidian-drawing-bar" role="toolbar" aria-labelledby={`${uid}-history`}>
				<button type="button" class="clickable-icon" aria-label="Undo" disabled={readOnly || historyVersion >= 0 && session.hostSteps >= 0 && !history.canUndo} onclick={undo} {@attach icon('lucide-undo-2')}></button>
				<button type="button" class="clickable-icon" aria-label="Redo" disabled={readOnly || historyVersion >= 0 && session.hostSteps >= 0 && !history.canRedo} onclick={redo} {@attach icon('lucide-redo-2')}></button>
			</div>
		</div>

		<div class="oxidian-drawing-corner is-top-right">
			{#if session.host.renderProperties || session.host.openProperties || session.host.moveToNote || session.host.openAsMarkdown || session.host.done}
				<div class="oxidian-drawing-bar" role="toolbar" aria-labelledby={`${uid}-note`}>
					{#if session.host.renderProperties}
						<button
							type="button"
							class={['oxidian-drawing-properties-toggle', { 'is-open': propertiesOpen }]}
							aria-expanded={propertiesOpen}
							aria-controls={propertiesId}
							onclick={() => (propertiesOpen = !propertiesOpen)}
						>
							<span>Properties</span>
							<span class="oxidian-drawing-chevron" aria-hidden="true" {@attach icon('lucide-chevron-down')}></span>
						</button>
					{/if}
					{#if session.host.openProperties}
						<button type="button" class="clickable-icon" aria-label="Open properties in the sidebar" onclick={() => session.host.openProperties!()} {@attach icon('lucide-info')}></button>
					{/if}
					{#if session.host.moveToNote}
						<button type="button" class="clickable-icon" aria-label="Move to its own drawing note" onclick={() => session.host.moveToNote!()} {@attach icon('lucide-file-output')}></button>
					{/if}
					{#if session.host.openAsMarkdown}
						<button type="button" class="clickable-icon" aria-label="Open as Markdown" onclick={() => session.host.openAsMarkdown!()} {@attach icon('lucide-file-text')}></button>
					{/if}
					{#if session.host.done}
						<button type="button" class="mod-cta oxidian-drawing-done" onclick={() => session.host.done!()}>Done</button>
					{/if}
				</div>
			{/if}
			{#if propertiesOpen && session.host.renderProperties}
				<!-- Drawn again when the pane shows another note (or the note is renamed). -->
				{#key session.path}
					<div class="oxidian-drawing-properties-panel" id={propertiesId} role="region" aria-labelledby={`${uid}-properties`} {@attach (el) => session.host.renderProperties!(el)}></div>
				{/key}
			{/if}
			{#if chartTarget && chartChoices}
				<!-- The chart editor, live: each change is drawn and saved at once (one undo step per opening). -->
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
				<div class="oxidian-drawing-chart-panel" role="region" aria-labelledby={`${uid}-chart`} onkeydown={onChartPanelKey}>
					<div class="oxidian-drawing-chart-panel-head">
						<span class="oxidian-drawing-chart-panel-title">Chart</span>
						<button type="button" class="mod-cta" onclick={closeChartEditor}>Done</button>
					</div>
					<ChartEditor
						definition={chartTarget.chart}
						onChange={changeChart}
						columns={chartChoices.columns}
						numericColumns={chartChoices.numeric}
						sources={{ range: true, tables: chartChoices.tables, rows: true }}
					/>
				</div>
			{/if}
			{#if plotTarget && plotParts}
				<!-- The plot panel, live: each change to the text is drawn and saved at once (one undo step per opening). -->
				<PlotPanel
					labelId={`${uid}-plot`}
					source={plotTarget.plot}
					parts={plotParts}
					onSource={changePlot}
					onSlider={(name, value) => slidePlot(name, value)}
					onReset={(name) => slidePlot(name, null)}
					onDone={closePlotEditor}
					onKey={onPlotPanelKey}
				/>
			{/if}
		</div>

		<div
			class={['oxidian-drawing-toolbar', { 'is-collapsed': toolsCollapsed, 'has-menu': !!toolMenu }]}
			bind:this={toolbarEl}
			role="toolbar"
			aria-labelledby={`${uid}-tools`}
			{@attach hoverOpensTools}
		>
			{#if toolsCollapsed}
				<!-- Collapsed (`DrawingOptions.collapseTools`): the tool in use, which opens every tool when clicked. -->
				<ToolsToggle open={toolsOpen} tool={collapsedTool} group={collapsedGroup} ontoggle={toggleTools} ongroup={toggleToolMenu} hoverGroup={collapsedGroup && hoverOpensMenu(collapsedGroup.id)} />
			{:else}
				{#each toolbar as slot ('group' in slot ? slot.group : slot.tool)}
					{#if 'group' in slot}
						{@const shownTool = slot.tools.includes(tool) ? tool : slot.tools[0]}
						{@const t = toolById.get(shownTool)!}
						<div class="oxidian-drawing-tool-group" data-tool-group={slot.group} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} {@attach hoverOpensMenu(slot.group)}>
							<button
								type="button"
								class={['clickable-icon', 'oxidian-drawing-tool', { 'is-active': tool === shownTool }]}
								aria-label={toolTitle(t)}
								aria-pressed={tool === shownTool}
								data-tooltip-position="top"
								onclick={() => pickTool(shownTool)}
								{@attach icon(t.icon)}
							></button>
							<button
								type="button"
								class={['clickable-icon', 'oxidian-drawing-tool-caret', { 'is-open': toolMenu?.group === slot.group }]}
								aria-label={`${slot.label}: more tools`}
								aria-haspopup="menu"
								aria-expanded={toolMenu?.group === slot.group}
								data-tooltip-position="top"
								onclick={(e) => toggleToolMenu(slot.group, e.currentTarget, e.detail === 0)}
								{@attach icon('lucide-chevron-up')}
							></button>
						</div>
					{:else}
						{@const t = toolById.get(slot.tool)!}
						<button
							type="button"
							class={['clickable-icon', 'oxidian-drawing-tool', { 'is-active': tool === t.id }]}
							aria-label={toolTitle(t)}
							aria-pressed={tool === t.id}
							data-tooltip-position="top"
							onclick={() => pickTool(t.id)}
							{@attach icon(t.icon)}
						></button>
					{/if}
				{/each}
				{#if commenting && !readOnly}
					<!-- The Comment tool (C) as the shared "Add comment" button: right-click opens the comments panel. -->
					<span class="oxidian-drawing-toolbar-separator" aria-hidden="true"></span>
					<CommentButton
						look="bar"
						does={toolTitle({ ...toolById.get('comment')!, label: 'Add comment' })}
						active={tool === 'comment'}
						onadd={() => pickTool(tool === 'comment' ? 'select' : 'comment')}
						onpanel={() => host.comments?.openPanel()}
					/>
				{/if}
				{#if session.options.collapseTools}
					<!-- Opened: an arrow at the end collapses the tools again. -->
					<ToolsToggle open={toolsOpen} tool={collapsedTool} ontoggle={toggleTools} />
				{/if}
			{/if}
		</div>

		{#if toolMenu}
			{@const slot = toolbar.find((s) => 'group' in s && s.group === toolMenu!.group)}
			{#if toolMenu.kept}
				<!-- A press anywhere else closes the pop-up (as Uidini's backdrop does); the toolbar is above it, so another
				     group's arrow opens that one's at once. -->
				<div class="oxidian-drawing-tool-backdrop" role="presentation" onpointerdown={() => (toolMenu = null)} onwheel={() => (toolMenu = null)}></div>
			{/if}
			{#if slot && 'group' in slot}
				<div
					bind:this={toolMenuEl}
					class="oxidian-drawing-tool-menu"
					role="menu"
					tabindex="-1"
					aria-labelledby={`${uid}-menu-${slot.group}`}
					style:left={`${toolMenu.left}px`}
					style:bottom={`${toolMenu.bottom}px`}
					onkeydown={onToolMenuKey}
					{@attach hoverOpensMenu(null)}
				>
					{#each slot.tools as id (id)}
						{@const t = toolById.get(id)!}
						<button type="button" class={['oxidian-drawing-tool-item', { 'is-on': tool === id }]} role="menuitemradio" aria-checked={tool === id} onclick={() => pickTool(id)}>
							<span class="oxidian-drawing-tool-item-icon" aria-hidden="true" {@attach icon(t.icon)}></span>
							<span class="oxidian-drawing-tool-item-label">{t.label}</span>
							{#if t.key}<kbd class="oxidian-drawing-tool-key">{t.key.toUpperCase()}</kbd>{/if}
						</button>
					{/each}
				</div>
			{/if}
		{/if}

		<span id={labelId} class="oxidian-drawing-sr-only">Drawing</span>
		<span class="oxidian-drawing-sr-only" aria-hidden="true">
			<span id={`${uid}-history`}>History</span>
			<span id={`${uid}-note`}>Note</span>
			<span id={`${uid}-properties`}>Properties</span>
			<span id={`${uid}-chart`}>Chart editor</span>
			<span id={`${uid}-tools`}>Drawing tools</span>
			<span id={`${uid}-zoom`}>Zoom</span>
			<span id={`${uid}-style`}>Style</span>
			<span id={`${uid}-text`}>Text formatting</span>
			<span id={`${uid}-values`}>Values</span>
			{#each toolbar as slot}
				{#if 'group' in slot}<span id={`${uid}-menu-${slot.group}`}>{slot.label}</span>{/if}
			{/each}
		</span>

		<!-- Top centre: zoom, and a notice while sync needs attention, or while the drawing is read-only (`drawingNotice`). -->
		<div class="oxidian-drawing-corner is-top-center">
			<div class="oxidian-drawing-zoom" role="group" aria-labelledby={`${uid}-zoom`}>
				<button type="button" class="clickable-icon" aria-label="Zoom out" onclick={() => zoomBy(1 / (1 + buttonZoomStep))} {@attach icon('lucide-minus')}></button>
				<button type="button" class="oxidian-drawing-zoom-level" aria-label={`${Math.round(camera.zoom * 100)}%, reset to 100% (right-click or Shift+F10 for more)`} onclick={() => zoomTo(1)} oncontextmenu={zoomMenu} {@attach longPressMenu({ accepts: (e) => e.pointerType === 'touch' || e.pointerType === 'pen' })}>{Math.round(camera.zoom * 100)}%</button>
				<button type="button" class="clickable-icon" aria-label="Zoom in" onclick={() => zoomBy(1 + buttonZoomStep)} {@attach icon('lucide-plus')}></button>
			</div>
			<SyncNotice notice={drawingNotice(session.syncNotice, readOnly)} />
		</div>

		<!-- The hidden editor selected text is formatted in, without editing it ("Formatting without editing"). -->
		<div class="oxidian-drawing-formatter" aria-hidden="true" inert bind:this={formatterHost}></div>

		<!-- The table bar: the notes' table options, above the text bar while a table is being edited. -->
		{#if tableCell}
			<div class={['oxidian-format-bar', 'oxidian-table-bar', 'oxidian-drawing-table-bar', { 'is-open': tableOpen, 'has-active': !tableOpen && session.options.showActiveStyle && anyTableActive }]}>
				<div class="oxidian-format-items" role="toolbar" aria-label="Table">
					{#each tableOptions as group, i (i)}
						{#if i > 0}
							<span class="oxidian-format-separator"></span>
						{/if}
						{#each group as option (option.id)}
							{@const state = tableStates?.get(option)}
							<button
								type="button"
								class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!state?.active, 'is-disabled': !state?.available }]}
								aria-label={option.label}
								aria-disabled={!state?.available}
								data-table-option={option.id}
								{@attach styleButton({ run: () => runTable(option) })}
								{@attach icon(option.icon)}
							></button>
						{/each}
					{/each}
				</div>
				<button type="button" class="oxidian-format-toggle clickable-icon" aria-label="Table" aria-expanded={tableOpen} {@attach styleButton({ run: () => (tableOpen = !tableOpen) })} {@attach icon('lucide-table')}></button>
			</div>
		{/if}

		{#if tableCell}
			<div class="oxidian-drawing-table-style-host" {@attach mountTableStyleBar}></div>
		{/if}

		<!-- The text bar: the notes' formatting options for drawing text, above the style button. Not editing,
		     they act on the selected text as a whole (a hidden editor, without opening it). -->
		{#if textContext}
			<div class={['oxidian-format-bar', 'oxidian-drawing-text-bar', { 'is-open': textOpen, 'has-active': !textOpen && session.options.showActiveStyle && anyTextChanged }]}>
				<div class="oxidian-format-items" role="toolbar" aria-labelledby={`${uid}-text`}>
					{#each noteFormats as item, i (item.id)}
						{#if i > 0 && noteFormats[i - 1].group !== item.group}
							<span class="oxidian-format-separator"></span>
						{/if}
						<button
							type="button"
							class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!formatting && item.active(formatting), 'is-disabled': plainField }]}
							style:--no-tooltip={session.options.menusOnHover && item.menu ? 'true' : null}
							aria-label={item.label}
							aria-disabled={plainField}
							data-format={item.id}
							{@attach formatButton(item)}
						></button>
					{/each}
				</div>
				<button type="button" class="oxidian-format-toggle clickable-icon" aria-label="Text formatting" aria-expanded={textOpen} {@attach styleButton({ run: () => (textOpen = !textOpen) })} {@attach icon('lucide-type')}></button>
			</div>
		{/if}

		<!-- The style bar: a round button opening a row of style options above it, like the formatting bar in
		     notes. Only there when it has something to style: a selection, or a tool that draws. -->
		{#if styleContext}
		<div class={['oxidian-format-bar', 'oxidian-drawing-style-bar', { 'is-open': styleOpen, 'has-active': !styleOpen && session.options.showActiveStyle && anyChanged, 'is-above': styleAbove }]} bind:this={styleBarEl}>
				<div class="oxidian-format-items" role="toolbar" bind:this={styleItemsEl} aria-labelledby={`${uid}-style`}>
					{#if embedShown}
						{@const embed = embedShown}
						<!-- Embeds: their own look, rather than a line, fill or text (they have none). -->
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': embed.header !== false }]} aria-label={embed.header === false ? 'Show the title bar' : 'Hide the title bar'} aria-pressed={embed.header !== false} {@attach styleButton({ run: () => setEmbedLook({ header: embed.header === false }) })} {@attach icon('lucide-panel-top')}></button>
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': embed.border !== false }]} aria-label={embed.border === false ? 'Show the border' : 'Hide the border'} aria-pressed={embed.border !== false} {@attach styleButton({ run: () => setEmbedLook({ border: embed.border === false }) })} {@attach icon('lucide-square')}></button>
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': !!embed.caption }]} aria-label={embed.caption ? 'Change the caption…' : 'Add a caption…'} {@attach styleButton({ run: () => void askEmbedCaption(), clear: () => setEmbedLook({ caption: undefined }) })} {@attach icon('lucide-captions')}></button>
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': zoomOf(embed) !== 1 }]} aria-label="Content size" {@attach styleButton({ menu: embedZoomMenu, clear: () => setEmbedZoom(1) })} {@attach icon('lucide-zoom-in')}></button>
						{#if single}
							{@const embedId = single.id}
							<span class="oxidian-format-separator"></span>
							<button type="button" class="oxidian-format-item clickable-icon" aria-label={isWebSrc(embed.src) ? 'Change the address…' : 'Change the note…'} {@attach styleButton({ run: () => void changeEmbedTarget(embedId) })} {@attach icon('lucide-replace')}></button>
						{/if}
					{:else if chartsOnly && single && isPlot(single)}
						{@const plotId = single.id}
						<!-- A plot, likewise: its look is its text's, in the plot panel. -->
						<button type="button" class="oxidian-format-item clickable-icon" aria-label="Edit plot…" {@attach styleButton({ run: () => openPlotEditor(plotId) })} {@attach icon('lucide-chart-spline')}></button>
					{:else if chartsOnly && single}
						{@const chartId = single.id}
						<!-- A chart has no line, fill or text of its own: its look is the chart editor's. -->
						<button type="button" class="oxidian-format-item clickable-icon" aria-label="Edit chart…" {@attach styleButton({ run: () => openChartEditor(chartId) })} {@attach icon('lucide-chart-column')}></button>
					{:else}
					{#if !textOnly}
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.stroke }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={'Line colour'} {@attach styleButton({ menu: () => colorMenu('stroke'), clear: () => setStyle({ stroke: 'default' }) })}>
							<span {@attach icon('lucide-pen-line')}></span>
							<span class="oxidian-format-color" style:--oxidian-format-color={strokeCss(currentStroke)}></span>
						</button>
					{/if}
					{#if showFill}
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.fill }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={'Fill'} {@attach styleButton({ menu: () => colorMenu('fill'), clear: () => setStyle({ fill: 'none' }) })}>
							<span {@attach icon('lucide-paint-bucket')}></span>
							<span class="oxidian-format-color" style:--oxidian-format-color={currentFill === 'none' ? 'transparent' : strokeCss(currentFill)}></span>
						</button>
					{/if}
					{#if !textOnly}
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.width }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={sizesPen ? 'Pen size' : 'Line width'} {@attach styleButton({ menu: widthMenu, clear: clearWidth })} {@attach icon('lucide-line-squiggle')}></button>
						{#if showPenStyle}
							<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.penStyle }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={'Pen style'} {@attach styleButton({ menu: penStyleMenu, clear: () => setStyle({ widthBy: ['pressure'], brush: 'clean', fadeBy: undefined }) })} {@attach icon('lucide-brush')}></button>
						{/if}
						{#if !penMode && !iconsOnly}
							<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.lineStyle }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={'Line style'} {@attach styleButton({ menu: lineStyleMenu, clear: () => setStyle({ strokeStyle: 'solid', strokeEdges: 'round', flow: 0 }) })} {@attach icon('lucide-square-dashed')}></button>
						{/if}
					{/if}
					{#if showText}
						{#if !textOnly}<span class="oxidian-format-separator"></span>{/if}
						<button
							type="button"
							class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.textColor || !!formatting?.color }]}
							style:--no-tooltip={session.options.menusOnHover ? 'true' : null}
							aria-label={'Text colour'}
							{@attach styleButton({
								menu: textColorMenu,
								clear: () => {
									const view = textEditor?.view
									if (view && !view.state.selection.main.empty && session.options.textStyles) {
										applyColor(view, null)
										editorVersion++
									} else setTextColor(undefined)
								}
							})}
						>
							<span {@attach icon('lucide-baseline')}></span>
							<span class="oxidian-format-color" style:--oxidian-format-color={textColorSource ? textCss(textColorSource) : strokeCss(style.textColor)}></span>
						</button>
						{#if textBoxes.length}
							<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.textFill }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={'Background'} {@attach styleButton({ menu: textFillMenu, clear: () => setTextFill('none') })}>
								<span {@attach icon('lucide-paint-bucket')}></span>
								<span class="oxidian-format-color" style:--oxidian-format-color={textFillValue === 'none' ? 'transparent' : fillCss(textFillValue)}></span>
							</button>
						{/if}
						{#if sizableTexts.length}
							<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.textSize }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={autoSizeValue ? 'Text box size: auto size' : 'Text box size: fixed width'} {@attach styleButton({ menu: textSizeMenu, clear: () => setTextSizing(true) })} {@attach icon(autoSizeValue ? 'lucide-move-horizontal' : 'lucide-wrap-text')}></button>
						{/if}
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.font }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={'Text size'} {@attach styleButton({ menu: fontMenu, clear: clearTextSize })} {@attach icon('lucide-a-large-small')}></button>
						{#if selected.size}
							<button type="button" class={['oxidian-format-item', 'clickable-icon', 'oxidian-align-button', { 'is-active': changed.align }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label={'Align text'} {@attach styleButton({ menu: alignMenu, clear: () => setStyle({ align: alignDefault, valign: valignDefault }) })} {@attach (b: HTMLElement) => void b.replaceChildren(alignGlyph(alignValue, verticalAlign ? valignValue : null))}></button>
						{/if}
					{/if}
					{#if mindSelected}
						<span class="oxidian-format-separator"></span>
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.mind }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label="Mind map: layout, branches, ideas, centre, spacing and colours" {@attach styleButton({ menu: mindMenu, clear: resetLook })} {@attach icon('lucide-network')}></button>
					{/if}
					{#if pathSelected}
						<span class="oxidian-format-separator"></span>
						{#if !pathSelected.closed}
						<span id={`${uid}-end-hint`} hidden>Click to show or hide; right-click for the kind of end</span>
						<button type="button" class={['oxidian-format-item', 'clickable-icon', 'oxidian-glyph-button', { 'is-active': startHeadValue !== 'none' }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label="Line start" aria-describedby={`${uid}-end-hint`} aria-haspopup="menu" aria-pressed={startHeadValue !== 'none'} {@attach styleButton({ menu: () => headMenu(true), toggle: () => toggleHead(true) })} {@attach glyphButton((g) => drawHead(g, 24, 24, startHeadValue, true, 10, 2))}></button>
						<button type="button" class={['oxidian-format-item', 'clickable-icon', 'oxidian-glyph-button', { 'is-active': endHeadValue !== 'none' }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label="Line end" aria-describedby={`${uid}-end-hint`} aria-haspopup="menu" aria-pressed={endHeadValue !== 'none'} {@attach styleButton({ menu: () => headMenu(false), toggle: () => toggleHead(false) })} {@attach glyphButton((g) => drawHead(g, 24, 24, endHeadValue, false, 10, 2))}></button>
						<button type="button" class={['oxidian-format-item', 'clickable-icon', 'oxidian-glyph-button', { 'is-active': changed.route }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label="Connection" {@attach styleButton({ menu: routeMenu, clear: () => setStyle({ route: 'straight', avoid: false, jump: false } as Partial<DrawingElement>) })} {@attach glyphButton((g) => drawRoute(g, 24, 24, routeValue, { x: 3, y: 4 }))}></button>
						{/if}
						{#if labelTarget?.text}
							<button type="button" class={['oxidian-format-item', 'clickable-icon', 'oxidian-glyph-button', { 'is-active': changed.label }]} style:--no-tooltip={session.options.menusOnHover ? 'true' : null} aria-label="Label background" {@attach styleButton({ menu: labelMenu, clear: () => setStyle({ labelStyle: defaultLabelStyle, labelFill: undefined } as Partial<DrawingElement>) })} {@attach glyphButton((g) => drawLabelStyle(g, 24, 24, labelStyleValue))}></button>
						{/if}
					{/if}
					{#if single && showValuesButton}
						<span class="oxidian-format-separator"></span>
						<button type="button" class={['oxidian-format-item', 'clickable-icon', { 'is-active': changed.values }]} aria-label="Values: set this shape's settings from variables" {@attach styleButton({ run: () => (showValues = !showValues) })} {@attach icon('lucide-variable')}></button>
					{/if}
					{/if}
				</div>
			<button type="button" class="oxidian-format-toggle clickable-icon" aria-label="Style" aria-expanded={styleOpen} {@attach styleButton({ run: () => (styleOpen = !styleOpen) })} {@attach icon('lucide-palette')}></button>
		</div>
		{/if}

		{#if single && showValues}
			<div class="oxidian-drawing-values" role="group" aria-labelledby={`${uid}-values`}>
				{#each bindableKeys as key}
					{@const error = bindErrors.get(single.id)?.[key]}
					<label class={['oxidian-drawing-value', { 'has-error': error }]} aria-label={error || undefined}>
						<span>{bindLabels[key]}</span>
						<input
							type="text"
							placeholder={key === 'stroke' || key === 'fill' ? '"red" or $colour' : '$x * 10'}
							value={single.bind?.[key] ?? ''}
							onkeydown={(e) => {
								e.stopPropagation()
								if (e.key === 'Enter') e.currentTarget.blur()
							}}
							onchange={(e) => setBinding(key, e.currentTarget.value)}
						/>
					</label>
				{/each}
			</div>
		{/if}
	</div>
{/if}
