import { pictureStyles, type PictureStyle } from '../features/image-properties/parse'
import { branchStyles, centerStyles, defaultLook, mindColorModes, mindLayouts, mindSpacings, nodeStyles, type BranchStyle, type CenterStyle, type MindColors, type MindLayout, type MindSpacing, type NodeStyle } from '../features/drawings/mindmap'
import { colorNames, opacityLevels } from '../shared/colors'
import { savedBrushesOf, type SavedBrush } from '../features/drawings/brushes'
import { savedPaletteOf } from '../shared/color-palette'
import { isHexColor } from '../shared/person-color'
import { isOwnRepo } from '../features/updates/server-updater'
import { typesetModes, type TypesetMode } from '../features/variables/typeset-modes'
import { fractionSizes, typedTimesSigns, type FractionSize, type TypedTimesSign } from '../features/math/notation-symbols'
import { isSharingRecords, type SharingRecords } from '../features/pdf/snippets/sharing'
import { embedKinds, type EmbedLayerDefaults } from '../features/pdf/core/types'

export interface ImagePropertiesSettings {
	enabled: boolean
	/** Frontmatter property holding the picture (path, wikilink or URL). */
	pictureProperty: string
	/** Frontmatter property that overrides the style per note. */
	styleProperty: string
	defaultStyle: PictureStyle
	/** Picture size, relative to the text size (em). */
	size: number
	readingView: boolean
	livePreview: boolean
}

export interface VariablesSettings {
	enabled: boolean
	/** Write each variable's end-of-note value to the `variables` frontmatter property. */
	saveToFrontmatter: boolean
	/** Type `\$` instead of `$` where a variable starts, so Obsidian's inline maths can't swallow it. */
	autoEscape: boolean
	readingView: boolean
	livePreview: boolean
}

export interface MathSettings {
	/** Show the answer after calculations ending in `=`. */
	enabled: boolean
	readingView: boolean
	livePreview: boolean
	/** The maths editor (`features/maths-editor`): formulas drawn as typeset maths and edited as maths. Followed as it changes. */
	editor: boolean
	/**
	 * The ids of the maths editor's typing conversions turned off (`typed` in `math/notation-symbols.ts`, and
	 * `/` for fractions). Read when a field opens.
	 */
	conversionsOff: string[]
	/** What `*` becomes as it is typed in a maths field (its conversion, id `*`, may be off): `·`, or `×`. Read when a field opens. */
	timesSign: TypedTimesSign
	/**
	 * A fraction made in a maths field, by typing `/` or with the palette's Fraction, is full size (`\dfrac`), as
	 * display maths draws it; off, `\frac`, which a line of text draws smaller. In a power it is `\frac` either
	 * way. Read when a field opens, and at each palette pick.
	 */
	fullSizeFractions: boolean
	/** The maths palette: a button above the formatting button, with templates and symbols. Opt-in. */
	palette: boolean
	/**
	 * Fetch currency rates from the European Central Bank when a note first converts a currency, and daily after
	 * (`math/units/currency-service.ts`). Off: no request is ever made; rates already on the device still apply.
	 */
	currencyRates: boolean
	/** When an answer is drawn as typeset maths: only when that reads better, always, or never (`variables/typeset.ts`). */
	typesetAnswers: TypesetMode
	/**
	 * How an answer that is a fraction is written as LaTeX (`variables/typeset.ts`): inserted as LaTeX, and drawn
	 * as typeset maths in notes, Reading view and drawings. `dfrac` full size, `frac` the line's size.
	 */
	answerFractions: FractionSize
	/** Where "Open maths examples" wrote its note (`variables/examples-note.ts`); '' before it first did. Not shown in settings. */
	examplesNote: string
}

export const mapTargets = ['split', 'sidebar', 'browser'] as const
export type MapTarget = (typeof mapTargets)[number]

export interface LocationsSettings {
	enabled: boolean
	/** The property that holds a note's address; it gets the Location type. */
	locationProperty: string
	/** The name of the secret (in Obsidian's keychain, not synced) holding a Google Maps Platform API key. Empty: OpenStreetMap search. */
	googleApiKeySecret: string
	/** Search the Danish address register (with floors and doors) unless the search names another country. */
	danishAddresses: boolean
	/** Where clicking an address opens Google Maps. */
	openIn: MapTarget
	/** Height of an embedded map without a size, in pixels. */
	mapHeight: number
	/** Zoom of an embedded map without a zoom option (1 world – 21 building). */
	zoom: number
}

/** Markdown formatting whose markers can stay hidden while editing. */
export const hideableFormatting = [
	'bold',
	'italic',
	'strikethrough',
	'highlight',
	'code',
	'textStyles',
	'headings',
	'quotes',
	'callouts'
] as const
export type HideableFormatting = (typeof hideableFormatting)[number]

export type WysiwygSettings = {
	/** Live Preview keeps the chosen markers hidden even while the cursor is in the formatted text. */
	enabled: boolean
	/** Formatting shortcuts work like a word processor: on formatted text they remove it, and so on. */
	toggles: boolean
	/** A formatting button at the bottom right of notes in Live Preview, opening a bar of formats. */
	formatBar: boolean
	/** With the bar closed, the formats on at the selection still show beside the button. */
	formatBarActive: boolean
	/** Hovering an option with a menu (colour, highlight, heading) opens it at once, above the option. */
	formatBarHover: boolean
} & Record<HideableFormatting, boolean>

export interface TextStylesSettings {
	/** Text colour and underline, written `~={red}text=~`. */
	enabled: boolean
	readingView: boolean
	livePreview: boolean
}

export interface DrawingsSettings {
	/** Drawing notes open as drawings, `![[Drawing]]` shows a picture, and `oxidian-drawing` blocks are drawn. */
	enabled: boolean
	/** Folder for new drawing notes ('' = Obsidian's folder for new notes). */
	folder: string
	/** Show a grid and snap to it. */
	grid: boolean
	/** Grid spacing, in drawing units. */
	gridSize: number
	/** Once a pen has been used, touches only move the view, so a resting hand doesn't draw. */
	palmRejection: boolean
	/** A pen stroke held still at its end becomes the shape it looks like (`shape-snap.ts`). */
	shapeSnap: boolean
	/** Obsidian's status bar is hidden while a drawing or spreadsheet is on screen, focused or not (`drawings/status-bar.ts`). */
	hideStatusBar: boolean
	/** New mind maps' look (`drawings/mindmap.ts`, `MindLook`); maps already made keep their own. */
	mindLayout: MindLayout
	mindBranch: BranchStyle
	mindIdeas: NodeStyle
	mindCentre: CenterStyle
	mindSpacing: MindSpacing
	mindColours: MindColors
	/** A new one-colour map's line colour: a theme colour's name (`shared/colors.ts`). */
	mindLineColour: string
	/** And its opacity, in percent: one of `opacityLevels`. */
	mindLineOpacity: number
	/** The person's own brushes, picked from the pen's style menu (`drawings/brushes.ts`). */
	brushes: SavedBrush[]
	/** A selection box selects only what's wholly inside it, rather than anything it touches. */
	marqueeContains: boolean
}

export interface SpreadsheetsSettings {
	/** Spreadsheet notes open as spreadsheets, `![[Sheet]]` shows a table, `oxidian-sheet` and `oxidian-chart` blocks are drawn, and `=SUM(…)` works in notes. */
	enabled: boolean
	/** Folder for new spreadsheet notes ('' = Obsidian's folder for new notes). */
	folder: string
	/** Most rows an embedded sheet shows before it scrolls. */
	embedRows: number
	/** The user's own lists the fill handle continues: one per line, entries comma-separated (`Low, Medium, High`). */
	fillLists: string
	/** A faint Flash Fill preview shows under the second example typed in a column. */
	flashFillPreview: boolean
}

/** What the colour pickers keep for the person (`shared/color-tabs.ts`); the tab last shown is the device's, not here. */
export interface ColorsSettings {
	/**
	 * My Palette: the person's own colours, each `#rrggbb` or a theme colour's name, in the order added
	 * (`shared/color-palette.ts`).
	 */
	palette: string[]
}

export const pdfThemeModes = ['theme', 'original', 'sepia'] as const
export type PdfThemeMode = (typeof pdfThemeModes)[number]
export const pdfLayouts = ['column', 'spread', 'spread-cover', 'row', 'grid'] as const
export type PdfLayout = (typeof pdfLayouts)[number]
/** How the PDF view's camera moves over the pages (`features/pdf/view/page-scroll.ts`): kept centred on them, or anywhere. */
export const pdfScrollings = ['center', 'free'] as const
export type PdfScrolling = (typeof pdfScrollings)[number]

/** The range the PDF wheel step may be set in (screen pixels a notch), and the settings slider's step. */
export const wheelSteps = { min: 20, max: 400, step: 10 } as const

/** PDFs open in Oxidian's own view (`features/pdf`; see `Docs/PDFs (design).md`). */
export interface PdfSettings {
	/** PDFs open in Oxidian's view, `![[x.pdf]]` embeds are Oxidian's, and the PDF tools are on. */
	enabled: boolean
	/** How pages look in dark themes when a PDF has no look of its own (its companion note's `look`). */
	darkMode: PdfThemeMode
	/** How pages look in light themes when a PDF has no look of its own. */
	lightMode: PdfThemeMode
	/**
	 * Whether `darkMode` and `lightMode` were saved after 2026-12-16, when pages became Original by default.
	 * Settings are saved whole, so a Theme saved before then can't be told from the old default: it is read as
	 * Original once (`withOriginalPages`), and this marks the settings as read that way.
	 */
	originalByDefault: boolean
	/** Photos and pictures keep their colours in Theme mode. */
	keepPictures: boolean
	/** The layout a PDF opens in when this device has none saved for it. */
	layout: PdfLayout
	/** How a PDF scrolls when none was chosen for it on this device (the display menu). */
	scrolling: PdfScrolling
	/**
	 * How far one notch of a mouse wheel scrolls a PDF, in screen pixels, on Windows and Linux (a touchpad scrolls
	 * as far as it's moved; on macOS, iPhone and iPad, so does the wheel: `pdf/view/wheel-scroll.ts`).
	 */
	wheelStep: number
	/**
	 * Companion notes (`Paper.pdf.annotations.md`) are hidden in the file explorer, and in Notebook Navigator while
	 * its integration is on (`features/pdf/store/navigator.ts`).
	 */
	hideCompanions: boolean
	/** Bookmarks are also added to Obsidian's core Bookmarks. */
	coreBookmarks: boolean
	/** A highlighter stroke held straight over a line of text snaps to the line's height. */
	snapToLines: boolean
	/**
	 * The PDF view's tools at the bottom left show only the tool in use until pointed at or clicked
	 * (`DrawingOptions.collapseTools`, `drawings/tools-hover.ts`); off, every tool always shows.
	 */
	collapseTools: boolean
	/** The quote source label: `{author}`, `{title}`, `{file}`, `{page}`. */
	sourceLabel: string
	/** Extra copy formats for the selection pop-up: one per line, `Name: template` (`{text}`, `{link}`, `{source}`). */
	copyFormats: string
	/** The folder holding snippets (signatures, stamps). */
	snippetsFolder: string
	/** The snippet *Sign* places (a note path); empty for the snippet named "Signature". */
	signatureSnippet: string
	/** *Sign* writes today's date beside the signature. */
	signatureDate: boolean
	/** How that date is written (`shared/date-format.ts`). */
	signatureDateFormat: string
	/** The snippets folders made Private, per sync account, so it's done once per folder (`snippets/sharing.ts`). */
	snippetsSharing: SharingRecords
	/**
	 * The layers `![[x.pdf…]]` embeds show by default, per kind of embed (a region, one page, a range or list of
	 * pages, the whole PDF): each a comma list of `highlights,ink,shapes,text,comments,bookmarks,covers`, or `none`.
	 * Saved as one list before 2026-12-13, which became every kind's.
	 */
	embedLayers: EmbedLayerDefaults
	/** OCR languages (Tesseract codes), comma-separated. */
	ocrLanguages: string
	/** The box colour (`#rrggbb`) new redaction marks get in a redacted copy; each mark keeps the colour it was made with. */
	redactColour: string
	/** The label new redaction marks get, drawn in their box; empty for plain boxes. */
	redactLabel: string
	/** The newest-than-tested PDF.js version last named in a notice, so it is named once (`render/pdfjs.ts`). */
	pdfjsNoticed: string
}

/** Every layer an embed can show, as the `embedLayers` setting writes them: what each kind shows by default. */
const allEmbedLayers = 'highlights,ink,shapes,text,comments,bookmarks,covers'

/** Which side of a note's text the comments gutter is on. */
export const commentSides = ['right', 'left'] as const
export type CommentSide = (typeof commentSides)[number]

/** Comments (`features/comments`). Which panes hide them is per device, in local storage. */
export interface CommentsSettings {
	/** Off: no comment UI anywhere and no highlight; comments in files are left untouched (and stay hidden). */
	enabled: boolean
	/** Where the gutter of cards sits beside a note's text. */
	side: CommentSide
	/** Commented text in notes is tinted. */
	highlight: boolean
	/** Resolved threads show as faded pins and cards, not only in the comments panel. */
	showResolved: boolean
}

export interface AutoScrollSettings {
	/** The middle mouse button scrolls like in a web browser, instead of selecting text in the editor. */
	enabled: boolean
}

export interface IntegrationsSettings {
	/** Notebook Navigator: `{{…|}}` images as note thumbnails, and `{{…}}` values in its preview text. */
	notebookNavigator: boolean
	/** Bases: a base's `cssclasses` (top level, and each view's) go on the base, as a note's do (`features/bases-css-classes`). */
	basesCssClasses: boolean
}

/** Per person (data.json syncs with the person's settings). What's per device lives in local storage. */
export interface SyncSettings {
	/** The name others see on your cursor; empty: the device's name. */
	displayName: string
	/** Your cursor's colour; empty: none chosen, so it is worked out from who you are (`shared/person-color.ts`). */
	color: string
	/**
	 * Whether `color` was chosen by you. Up to plugin 0.17.2 everybody's was the same violet unless they chose, and
	 * settings are saved whole, so that violet saved without this can't be told from the default: it is read as none chosen.
	 */
	colorChosen: boolean
	/** Folders and files never synced, one per line. */
	exclusions: string
	/** Folders and files each device keeps its own of (not synced), one per line, as well as the built-in ones. */
	deviceFiles: string
}

export interface UpdatesSettings {
	/** Install new releases of Project Oxidian by itself (checked every 6 hours). */
	auto: boolean
	/** Name of the GitHub token in Obsidian's keychain that runs the server's update workflow ('' = none). */
	githubTokenSecret: string
	/** The server's GitHub repository, "owner/name" ('' = ask the server, or look through the token's repositories). */
	serverRepo: string
}

/** Where this device rings calendar reminders. */
export const remindModes = ['always', 'phone-quiet', 'never'] as const
export type RemindMode = (typeof remindModes)[number]

/** How the calendar shows times: from Obsidian's language, or always 24-hour or 12-hour. */
export const clockModes = ['auto', '24h', '12h'] as const
export type ClockMode = (typeof clockModes)[number]

/** How the Schedule sidebar draws its Deadlines section: bars (the top three) or rings (all in one row). */
export const deadlineStyles = ['bars', 'rings'] as const
export type DeadlineStyle = (typeof deadlineStyles)[number]

/**
 * The calendar's plugin settings (this device only). The vault-wide ones live in `Calendar/Calendars.md`, a note, so the
 * phone app reads the same ones (see features/calendar).
 */
export interface CalendarPluginSettings {
	/** Ring reminders in Obsidian: always, only while the phone app isn't reminding, or never. */
	remindOnThisDevice: RemindMode
	/** How long Snooze waits, in minutes. */
	snoozeMinutes: number
	clock: ClockMode
	/** The Schedule sidebar's Deadlines section; Obsidian's own, apart from the phone widget's. */
	deadlineStyle: DeadlineStyle
	/** The calendar view the Schedule sidebar shows, as `path.base#View`; '' for every event note in the Calendar Folders. */
	scheduleSource: string
}

export interface OxidianSettings {
	sync: SyncSettings
	updates: UpdatesSettings
	imageProperties: ImagePropertiesSettings
	variables: VariablesSettings
	math: MathSettings
	locations: LocationsSettings
	wysiwyg: WysiwygSettings
	textStyles: TextStylesSettings
	drawings: DrawingsSettings
	spreadsheets: SpreadsheetsSettings
	colors: ColorsSettings
	autoScroll: AutoScrollSettings
	pdf: PdfSettings
	comments: CommentsSettings
	integrations: IntegrationsSettings
	calendar: CalendarPluginSettings
	/** Property names (lowercase) the plugin has given a type once; it never sets them again. Not shown in settings. */
	typesSetOnce: string[]
}

export const defaultSettings: OxidianSettings = {
	typesSetOnce: [],
	sync: {
		displayName: '',
		color: '',
		colorChosen: false,
		exclusions: '',
		deviceFiles: ''
	},
	updates: { auto: true, githubTokenSecret: '', serverRepo: '' },
	math: {
		enabled: true,
		readingView: true,
		livePreview: true,
		// On by default (adopted under the maths goal, 2026-12-12, reversible): Arthur made only the palette opt-in
		// and called the editor itself a must-have. Settings → Writing → "Maths editor" turns it off.
		editor: true,
		conversionsOff: [],
		// Arthur, 2026-12-16: `*` becomes `\cdot`; × is the setting's other choice.
		timesSign: 'dot',
		// Arthur, 2026-12-16: a fraction typed out is full size, `\dfrac` ("default: ON"), and so is an answer's.
		fullSizeFractions: true,
		// Opt-in (Arthur, 2026-12-11): "to reduce clutter for other users".
		palette: false,
		// Nothing is fetched until a note converts a currency.
		currencyRates: true,
		typesetAnswers: 'needed',
		answerFractions: 'dfrac',
		examplesNote: ''
	},
	variables: {
		enabled: true,
		saveToFrontmatter: true,
		autoEscape: true,
		readingView: true,
		livePreview: true
	},
	imageProperties: {
		enabled: true,
		pictureProperty: 'Picture',
		styleProperty: 'Picture Style',
		defaultStyle: 'square',
		size: 1.3,
		readingView: true,
		livePreview: true
	},
	locations: {
		enabled: true,
		locationProperty: 'Location',
		googleApiKeySecret: '',
		// Off by default: most users aren't in Denmark.
		danishAddresses: false,
		openIn: 'split',
		mapHeight: 300,
		zoom: 15
	},
	wysiwyg: {
		enabled: true,
		toggles: true,
		formatBar: true,
		formatBarActive: true,
		formatBarHover: true,
		bold: true,
		italic: true,
		strikethrough: true,
		highlight: true,
		textStyles: true,
		quotes: true,
		callouts: true,
		// Seeing # / ## tells heading levels apart; code is easier to edit with its backticks.
		code: false,
		headings: false
	},
	textStyles: {
		enabled: true,
		readingView: true,
		livePreview: true
	},
	drawings: {
		enabled: true,
		folder: '',
		grid: true,
		gridSize: 20,
		palmRejection: true,
		shapeSnap: true,
		hideStatusBar: true,
		mindLayout: defaultLook.layout,
		mindBranch: defaultLook.branch,
		mindIdeas: defaultLook.nodes,
		mindCentre: defaultLook.center,
		mindSpacing: defaultLook.spacing,
		mindColours: defaultLook.colors,
		// (The text colour at 40%: `singleColour`, as a name and an opacity.)
		mindLineColour: 'default',
		mindLineOpacity: 40,
		brushes: [],
		marqueeContains: false
	},
	spreadsheets: {
		enabled: true,
		folder: '',
		embedRows: 15,
		fillLists: '',
		flashFillPreview: true
	},
	colors: { palette: [] },
	autoScroll: { enabled: true },
	// Arthur's choices (Docs/PDFs (design).md): companions hidden (2026-12-12); pages in their original colours in
	// every theme, as any PDF reader shows them, with only what's around them following the theme (2026-12-16).
	pdf: {
		enabled: true,
		darkMode: 'original',
		lightMode: 'original',
		originalByDefault: true,
		keepPictures: true,
		layout: 'column',
		scrolling: 'center',
		// (Chromium's own notch at Windows' default of three lines.)
		wheelStep: 100,
		hideCompanions: true,
		coreBookmarks: true,
		snapToLines: true,
		// (Arthur, 2026-12-16: "only active tool is shown as selected (can be changed in the settings)".)
		collapseTools: true,
		sourceLabel: '{author}, {title}, p. {page}',
		copyFormats: '',
		snippetsFolder: 'Oxidian/Snippets',
		signatureSnippet: '',
		signatureDate: true,
		signatureDateFormat: 'YYYY-MM-DD',
		snippetsSharing: {},
		embedLayers: { region: allEmbedLayers, page: allEmbedLayers, range: allEmbedLayers, whole: allEmbedLayers },
		ocrLanguages: 'dan,eng',
		pdfjsNoticed: '',
		// Black boxes, as the design has it ("or a chosen colour, with an optional label").
		redactColour: '#000000',
		redactLabel: ''
	},
	comments: { enabled: true, side: 'right', highlight: true, showResolved: false },
	integrations: {
		notebookNavigator: true,
		basesCssClasses: true
	},
	// Both the phone and the computer ring by default (Arthur: the app notifies "as well").
	calendar: { remindOnThisDevice: 'always', snoozeMinutes: 5, clock: 'auto', deadlineStyle: 'bars', scheduleSource: '' }
}

/**
 * Fills in defaults for anything missing or invalid in saved data
 * (e.g. settings added in a newer version, or a hand-edited data.json).
 */
export function withDefaults(saved: unknown): OxidianSettings {
	const data = isRecord(saved) ? saved : {}
	return {
		...data,
		imageProperties: section(data.imageProperties, defaultSettings.imageProperties, {
			defaultStyle: (v) => (pictureStyles as readonly unknown[]).includes(v),
			size: (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10
		}),
		variables: section(data.variables, defaultSettings.variables),
		math: section(data.math, defaultSettings.math, {
			conversionsOff: (v) => Array.isArray(v) && v.every((id) => typeof id === 'string'),
			typesetAnswers: oneOf(typesetModes),
			timesSign: oneOf(typedTimesSigns),
			answerFractions: oneOf(fractionSizes)
		}),
		locations: section(data.locations, defaultSettings.locations, {
			openIn: (v) => (mapTargets as readonly unknown[]).includes(v),
			mapHeight: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 100 && v <= 2000,
			zoom: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 21
		}),
		wysiwyg: section(data.wysiwyg, defaultSettings.wysiwyg),
		textStyles: section(data.textStyles, defaultSettings.textStyles),
		drawings: {
			...section(data.drawings, defaultSettings.drawings, {
				gridSize: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 4 && v <= 200,
				mindLayout: oneOf(mindLayouts),
				mindBranch: oneOf(branchStyles),
				mindIdeas: oneOf(nodeStyles),
				mindCentre: oneOf(centerStyles),
				mindSpacing: oneOf(mindSpacings),
				mindColours: oneOf(mindColorModes),
				mindLineColour: oneOf(colorNames),
				mindLineOpacity: oneOf(opacityLevels)
			}),
			// (Each brush checked on its own: one a newer version wrote doesn't lose the others.)
			brushes: savedBrushesOf(isRecord(data.drawings) ? data.drawings.brushes : undefined)
		},
		spreadsheets: section(data.spreadsheets, defaultSettings.spreadsheets, {
			embedRows: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 3 && v <= 200
		}),
		// (Each colour checked on its own: one that doesn't read doesn't lose the others.) The drawings' kept
		// colours (`drawings.colorPicks`, before My Palette) join it after its own, in the order they were shown;
		// the drawing settings no longer hold them, so the next save keeps them here alone.
		colors: { palette: savedPaletteOf([...listIn(data.colors, 'palette'), ...listIn(data.drawings, 'colorPicks')]) },
		autoScroll: section(data.autoScroll, defaultSettings.autoScroll),
		pdf: section(withOriginalPages(withEmbedLayerKinds(data.pdf)), defaultSettings.pdf, {
			embedLayers: (v) => isRecord(v) && embedKinds.every((kind) => typeof v[kind] === 'string'),
			darkMode: oneOf(pdfThemeModes),
			lightMode: oneOf(pdfThemeModes),
			layout: oneOf(pdfLayouts),
			scrolling: oneOf(pdfScrollings),
			wheelStep: (v) => typeof v === 'number' && Number.isFinite(v) && v >= wheelSteps.min && v <= wheelSteps.max,
			snippetsSharing: isSharingRecords,
			redactColour: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
		}),
		comments: section(data.comments, defaultSettings.comments, { side: oneOf(commentSides) }),
		integrations: section(data.integrations, defaultSettings.integrations),
		calendar: section(data.calendar, defaultSettings.calendar, {
			remindOnThisDevice: oneOf(remindModes),
			snoozeMinutes: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 240,
			clock: oneOf(clockModes),
			deadlineStyle: oneOf(deadlineStyles),
			scheduleSource: (v) => typeof v === 'string'
		}),
		updates: section(data.updates, defaultSettings.updates, {
			// The public release repository is never the user's own server; an earlier search could have saved it.
			serverRepo: (v) => typeof v === 'string' && (v === '' || isOwnRepo(v))
		}),
		sync: section(withoutOldColour(data.sync), defaultSettings.sync, {
			color: (v) => typeof v === 'string' && (v === '' || isHexColor(v))
		}),
		typesSetOnce: Array.isArray(data.typesSetOnce)
			? data.typesSetOnce.filter((k): k is string => typeof k === 'string')
			: []
	}
}

/** Takes each saved value only if it has the same type as its default (and passes any extra check). */
function section<T extends object>(
	saved: unknown,
	defaults: T,
	checks: { [K in keyof T]?: (value: unknown) => boolean } = {}
): T {
	const result = { ...defaults }
	if (!isRecord(saved)) return result
	for (const key of Object.keys(defaults) as (keyof T & string)[]) {
		const value = saved[key]
		const check = checks[key] ?? ((v: unknown) => typeof v === typeof defaults[key])
		if (value !== undefined && check(value)) result[key] = value as T[typeof key]
	}
	return result
}

/**
 * Saved PDF settings with the embed layers per kind of embed: one list saved before they were per kind becomes
 * every kind's, and a kind missing from a saved record gets the default.
 */
function withEmbedLayerKinds(saved: unknown): unknown {
	if (!isRecord(saved) || saved.embedLayers === undefined) return saved
	const layers = saved.embedLayers
	const layersOf = (kind: string) => {
		if (typeof layers === 'string') return layers
		const kept = isRecord(layers) ? layers[kind] : undefined
		return typeof kept === 'string' ? kept : allEmbedLayers
	}
	return { ...saved, embedLayers: Object.fromEntries(embedKinds.map((kind) => [kind, layersOf(kind)])) }
}

/**
 * Saved PDF settings from before pages were Original by default (no `originalByDefault`): a Theme in either
 * look was the default then (settings are saved whole, so it can't be told from a choice) and becomes Original.
 * Sepia and Original were chosen, and stay.
 */
function withOriginalPages(saved: unknown): unknown {
	if (!isRecord(saved) || saved.originalByDefault === true) return saved
	const original = (look: unknown) => (look === 'theme' ? 'original' : look)
	return { ...saved, darkMode: original(saved.darkMode), lightMode: original(saved.lightMode), originalByDefault: true }
}

/** Saved sync settings without the violet everybody's cursor had by default (`SyncSettings.colorChosen`). */
function withoutOldColour(saved: unknown): unknown {
	if (!isRecord(saved) || saved.colorChosen === true || saved.color !== '#7c3aed') return saved
	return { ...saved, color: '' }
}

/** A check that a saved value is one of a list's. */
const oneOf = (values: readonly unknown[]) => (v: unknown) => values.includes(v)

/**
 * @description A list saved in a section, or none.
 * @param saved - the section as read from data.json
 * @param key - the list's name in it
 */
function listIn(saved: unknown, key: string): unknown[] {
	const list = isRecord(saved) ? saved[key] : undefined
	return Array.isArray(list) ? list : []
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}
