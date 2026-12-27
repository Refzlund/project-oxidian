import { describe, expect, test } from 'bun:test'
import { PICTURE_PROPERTIES } from '@oxidian/metadata'
import { SERVER_REPO } from '@oxidian/protocol'
import { maxPaletteColors } from '../shared/color-palette'
import { defaultSettings, withDefaults } from './settings'

describe('Danish addresses', () => {
	test('off by default, and when saved settings lack it or hold anything else', () => {
		expect(defaultSettings.locations.danishAddresses).toBe(false)
		expect(withDefaults({ locations: { openIn: 'sidebar' } }).locations.danishAddresses).toBe(false)
		expect(withDefaults({ locations: { danishAddresses: 'yes' } }).locations.danishAddresses).toBe(false)
	})

	test('kept on when turned on', () => {
		expect(withDefaults({ locations: { danishAddresses: true } }).locations.danishAddresses).toBe(true)
	})
})

test('the server knows the picture property by its name as it comes', () => {
	expect(PICTURE_PROPERTIES.has(defaultSettings.imageProperties.pictureProperty.toLowerCase())).toBe(true)
})

describe('withDefaults', () => {
	test('nothing saved gives the defaults', () => {
		expect(withDefaults(undefined)).toEqual(defaultSettings)
		expect(withDefaults(null)).toEqual(defaultSettings)
	})

	test('keeps valid saved values', () => {
		const settings = withDefaults({ imageProperties: { size: 2, defaultStyle: 'circle', livePreview: false } })
		expect(settings.imageProperties.size).toBe(2)
		expect(settings.imageProperties.defaultStyle).toBe('circle')
		expect(settings.imageProperties.livePreview).toBe(false)
		expect(settings.imageProperties.pictureProperty).toBe('Picture')
	})

	test('embed layers saved as one list become every kind of embed’s; a saved kind is kept, a missing one defaulted', () => {
		const all = defaultSettings.pdf.embedLayers.region
		expect(withDefaults({ pdf: { embedLayers: 'highlights,ink' } }).pdf.embedLayers).toEqual({ region: 'highlights,ink', page: 'highlights,ink', range: 'highlights,ink', whole: 'highlights,ink' })
		expect(withDefaults({ pdf: { embedLayers: { region: 'none', page: 7 } } }).pdf.embedLayers).toEqual({ region: 'none', page: all, range: all, whole: all })
		expect(withDefaults({ pdf: { embedLayers: 3 } }).pdf.embedLayers).toEqual(defaultSettings.pdf.embedLayers)
		expect(withDefaults({ pdf: {} }).pdf.embedLayers).toEqual(defaultSettings.pdf.embedLayers)
	})

	test('a saved server repository is kept, unless it is the public release repository', () => {
		expect(withDefaults({ updates: { serverRepo: 'me/oxidian-sync' } }).updates.serverRepo).toBe('me/oxidian-sync')
		expect(withDefaults({ updates: { serverRepo: SERVER_REPO } }).updates.serverRepo).toBe('')
	})

	test('replaces invalid saved values with defaults', () => {
		const settings = withDefaults({
			imageProperties: { size: 'big', defaultStyle: 'wobbly', enabled: 'yes', pictureProperty: 3 }
		})
		expect(settings.imageProperties).toEqual(defaultSettings.imageProperties)
	})

	test('a saved MathLive switch from before its removal is dropped, and the rest is kept', () => {
		expect(withDefaults({ integrations: { notebookNavigator: false, mathlive: true } }).integrations).toEqual({
			notebookNavigator: false,
			basesCssClasses: true
		})
	})

	test('the once-set property types list', () => {
		expect(withDefaults({ typesSetOnce: ['picture', 3, 'variables'] }).typesSetOnce).toEqual(['picture', 'variables'])
		expect(withDefaults({ typesSetOnce: 'picture' }).typesSetOnce).toEqual([])
	})

	test('the maths editor’s conversions turned off: a list of ids, else none; the palette is opt-in', () => {
		expect(withDefaults({ math: { conversionsOff: ['>=', 'pi'] } }).math.conversionsOff).toEqual(['>=', 'pi'])
		expect(withDefaults({ math: { conversionsOff: '>=' } }).math.conversionsOff).toEqual([])
		expect(withDefaults({ math: { conversionsOff: ['>=', 3] } }).math.conversionsOff).toEqual([])
		expect(defaultSettings.math.palette).toBe(false)
	})

	test('the maths editor’s new conversions are on by default; `*` becomes · unless × is chosen', () => {
		expect(defaultSettings.math.conversionsOff).toEqual([])
		expect(defaultSettings.math.timesSign).toBe('dot')
		expect(withDefaults({}).math.timesSign).toBe('dot')
		expect(withDefaults({ math: { timesSign: 'cross' } }).math.timesSign).toBe('cross')
		expect(withDefaults({ math: { timesSign: 'star' } }).math.timesSign).toBe('dot')
		expect(withDefaults({ math: { timesSign: 3 } }).math.timesSign).toBe('dot')
	})

	test('a typed fraction is full size unless turned off; anything but a boolean is the default', () => {
		expect(defaultSettings.math.fullSizeFractions).toBe(true)
		expect(withDefaults({}).math.fullSizeFractions).toBe(true)
		expect(withDefaults({ math: { fullSizeFractions: false } }).math.fullSizeFractions).toBe(false)
		expect(withDefaults({ math: { fullSizeFractions: 'no' } }).math.fullSizeFractions).toBe(true)
		expect(withDefaults({ math: { fullSizeFractions: 0 } }).math.fullSizeFractions).toBe(true)
	})

	test('an answer’s fraction is \\dfrac unless \\frac is chosen; anything else is the default', () => {
		expect(defaultSettings.math.answerFractions).toBe('dfrac')
		expect(withDefaults({}).math.answerFractions).toBe('dfrac')
		expect(withDefaults({ math: { answerFractions: 'frac' } }).math.answerFractions).toBe('frac')
		expect(withDefaults({ math: { answerFractions: 'tfrac' } }).math.answerFractions).toBe('dfrac')
		expect(withDefaults({ math: { answerFractions: true } }).math.answerFractions).toBe('dfrac')
	})

	// Mutant killed: the palette taken as saved (a hand-edited data.json could put anything in the pickers).
	test('My Palette: its hex colours kept long and lower case, theme colours by name, once each, in order; anything else dropped', () => {
		expect(withDefaults({ colors: { palette: ['#EF4444', '#f80', 'red', 42, '#ef4444', 'x; url(a)', 'red/50'] } }).colors.palette).toEqual(['#ef4444', '#ff8800', 'red'])
		expect(withDefaults({ colors: 'x' }).colors).toEqual({ palette: [] })
		expect(withDefaults({}).colors).toEqual({ palette: [] })
	})

	// Mutants killed: the drawings' kept colours lost, or put before the palette's own; kept twice (a colour in
	// both); the cap passed; `colorPicks` still in the drawing settings (saved again, it would come back).
	test("the drawings' kept colours (before My Palette) join it once, after its own colours, names and all", () => {
		const moved = withDefaults({ colors: { palette: ['#111111', 'red'] }, drawings: { colorPicks: ['accent', '#ABCDEF', 'red', '#111', 'none', 7] } })
		expect(moved.colors.palette).toEqual(['#111111', 'red', 'accent', '#abcdef'])
		expect('colorPicks' in moved.drawings).toBe(false)
		expect(withDefaults({ drawings: { colorPicks: ['#ff8800', 'pink'] } }).colors.palette).toEqual(['#ff8800', 'pink'])
		// Read again before anything was saved (data.json still holding them): nothing added twice.
		expect(withDefaults({ colors: moved.colors, drawings: { colorPicks: ['accent', '#ABCDEF'] } }).colors.palette).toEqual(moved.colors.palette)
		const full = Array.from({ length: maxPaletteColors - 1 }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`)
		expect(withDefaults({ colors: { palette: full }, drawings: { colorPicks: ['#aaaaaa', '#bbbbbb'] } }).colors.palette).toEqual([...full, '#aaaaaa'])
	})

	test('keeps unknown top-level sections for future features', () => {
		expect(withDefaults({ later: { a: 1 } })).toMatchObject({ later: { a: 1 } })
	})
})

describe('mind map defaults', () => {
	test('new installs get the look chosen as the default, the line the text colour at 40%', () => {
		const { drawings } = withDefaults({})
		expect(drawings).toMatchObject({ mindLayout: 'map', mindBranch: 'rounded', mindIdeas: 'text', mindCentre: 'capsule', mindSpacing: 'normal', mindColours: 'single', mindLineColour: 'default', mindLineOpacity: 40 })
	})

	test('saved choices are kept; anything not on the lists falls back to the default', () => {
		const saved = { drawings: { mindLayout: 'down', mindBranch: 'wiggly', mindLineColour: 'purple', mindLineOpacity: 33, mindCentre: 'circle' } }
		const { drawings } = withDefaults(saved)
		expect(drawings.mindLayout).toBe('down')
		expect(drawings.mindCentre).toBe('circle')
		expect(drawings.mindLineColour).toBe('purple')
		expect(drawings.mindBranch).toBe(defaultSettings.drawings.mindBranch)
		expect(drawings.mindLineOpacity).toBe(defaultSettings.drawings.mindLineOpacity)
	})
})

describe('collapsing the PDF view’s tools', () => {
	test('on by default, and when saved settings lack it or hold anything else; kept off when turned off', () => {
		expect(defaultSettings.pdf.collapseTools).toBe(true)
		expect(withDefaults({ pdf: { layout: 'grid' } }).pdf.collapseTools).toBe(true)
		expect(withDefaults({ pdf: { collapseTools: 'no' } }).pdf.collapseTools).toBe(true)
		expect(withDefaults({ pdf: { collapseTools: false } }).pdf.collapseTools).toBe(false)
	})
})

describe('snapping the highlighter to text lines (PDFs)', () => {
	test('on by default, and when saved settings lack it or hold anything else', () => {
		expect(defaultSettings.pdf.snapToLines).toBe(true)
		expect(withDefaults({ pdf: { layout: 'grid' } }).pdf.snapToLines).toBe(true)
		expect(withDefaults({ pdf: { snapToLines: 'no' } }).pdf.snapToLines).toBe(true)
	})

	test('kept off when turned off', () => {
		expect(withDefaults({ pdf: { snapToLines: false } }).pdf.snapToLines).toBe(false)
	})
})

describe('how PDF pages look', () => {
	test('in their original colours by default, in dark and light themes', () => {
		expect(defaultSettings.pdf).toMatchObject({ darkMode: 'original', lightMode: 'original' })
		expect(withDefaults({}).pdf).toMatchObject({ darkMode: 'original', lightMode: 'original', originalByDefault: true })
		expect(withDefaults({ pdf: { darkMode: 'neon' } }).pdf.darkMode).toBe('original')
	})

	test('a Theme saved before Original was the default was that default, and becomes Original; Sepia and Original stay', () => {
		expect(withDefaults({ pdf: { darkMode: 'theme', lightMode: 'theme' } }).pdf).toMatchObject({ darkMode: 'original', lightMode: 'original', originalByDefault: true })
		expect(withDefaults({ pdf: { darkMode: 'sepia', lightMode: 'original' } }).pdf).toMatchObject({ darkMode: 'sepia', lightMode: 'original' })
		expect(withDefaults({ pdf: { darkMode: 'theme', lightMode: 'sepia' } }).pdf).toMatchObject({ darkMode: 'original', lightMode: 'sepia' })
	})

	test('Theme chosen since then is kept, and so is it once the settings are saved and read again', () => {
		expect(withDefaults({ pdf: { darkMode: 'theme', lightMode: 'original', originalByDefault: true } }).pdf).toMatchObject({ darkMode: 'theme', lightMode: 'original' })
		const chosen = withDefaults({ pdf: { darkMode: 'theme' } })
		chosen.pdf.darkMode = 'theme'
		expect(withDefaults(JSON.parse(JSON.stringify(chosen))).pdf.darkMode).toBe('theme')
	})
})

describe('calendar settings', () => {
	test('both devices ring by default, snooze is 5 minutes, the clock follows the language', () => {
		expect(withDefaults({}).calendar).toEqual({ remindOnThisDevice: 'always', snoozeMinutes: 5, clock: 'auto', deadlineStyle: 'bars', scheduleSource: '' })
	})

	test('saved choices are kept; anything else falls back to the default', () => {
		expect(withDefaults({ calendar: { remindOnThisDevice: 'never', snoozeMinutes: 10, clock: '12h', deadlineStyle: 'rings', scheduleSource: 'Cal.base#Month' } }).calendar).toEqual({ remindOnThisDevice: 'never', snoozeMinutes: 10, clock: '12h', deadlineStyle: 'rings', scheduleSource: 'Cal.base#Month' })
		expect(withDefaults({ calendar: { remindOnThisDevice: 'sometimes', snoozeMinutes: 0, clock: 12, deadlineStyle: 'lanes', scheduleSource: 3 } }).calendar).toEqual(defaultSettings.calendar)
	})
})

describe('typeset answers', () => {
	test('only when it reads better by default; a saved choice is kept, anything else falls back', () => {
		expect(defaultSettings.math.typesetAnswers).toBe('needed')
		expect(withDefaults({ math: { typesetAnswers: 'always' } }).math.typesetAnswers).toBe('always')
		expect(withDefaults({ math: { typesetAnswers: 'never' } }).math.typesetAnswers).toBe('never')
		expect(withDefaults({ math: { typesetAnswers: 'sometimes' } }).math.typesetAnswers).toBe('needed')
	})
})

describe('redaction boxes', () => {
	test('black and unlabelled by default; a saved colour is kept only when it is #rrggbb', () => {
		expect(withDefaults({}).pdf).toMatchObject({ redactColour: '#000000', redactLabel: '' })
		expect(withDefaults({ pdf: { redactColour: '#B22222', redactLabel: 'Redacted' } }).pdf).toMatchObject({ redactColour: '#B22222', redactLabel: 'Redacted' })
		for (const redactColour of ['red', '#fff', 'url(x)', 3]) expect(withDefaults({ pdf: { redactColour } }).pdf.redactColour).toBe('#000000')
	})
})

describe('comments', () => {
	test('on by default, gutter on the right, highlight on, resolved hidden', () => {
		expect(defaultSettings.comments).toEqual({ enabled: true, side: 'right', highlight: true, showResolved: false })
		expect(withDefaults({}).comments).toEqual(defaultSettings.comments)
	})

	test('keeps valid saved values and drops a side that is neither right nor left', () => {
		expect(withDefaults({ comments: { side: 'left', showResolved: true } }).comments).toEqual({ enabled: true, side: 'left', highlight: true, showResolved: true })
		expect(withDefaults({ comments: { side: 'top', enabled: 'no' } }).comments).toEqual(defaultSettings.comments)
	})
})

describe('the cursor colour', () => {
	const of = (sync: unknown) => withDefaults({ sync }).sync

	test('none until one is chosen; the violet everybody had before counts as none', () => {
		expect(withDefaults(null).sync).toMatchObject({ color: '', colorChosen: false })
		expect(of({ color: '#7c3aed' })).toMatchObject({ color: '', colorChosen: false })
		expect(of({ color: 'violet' }).color).toBe('')
	})

	test('a chosen one stays, that violet too, saved and read again', () => {
		expect(of({ color: '#12ab34' }).color).toBe('#12ab34')
		const violet = { color: '#7c3aed', colorChosen: true }
		expect(of(of(violet))).toMatchObject(violet)
	})
})
