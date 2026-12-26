/*
	──────────────────────────────
	   The Svelte ↔ Kotlin bridge
	──────────────────────────────
	The app's screens are SvelteKit; everything that must run while the app is
	closed (sync, reminders, widgets, push) is native Kotlin. They meet only here.

	→ KEY: every call is `invoke('companion_call', { method, args })`, a Rust command that
	  forwards to the Kotlin `CompanionPlugin` (one forwarder instead of one Rust command per method).
	→ Native → JS events arrive through `addPluginListener('companion', <event>, cb)`.
	→ The Kotlin side owns the data: the webview never talks to the server itself, so the
	  widgets, the reminders and the screens always show the same local copy.
*/

/** The server and vault the app is paired with. */
export interface Pairing {
	/** The server's base URL, such as `https://oxidian-sync.example.workers.dev`. */
	server: string
	vaultId: string
	/** The person's name and this device's name, as the server knows them. */
	personName: string
	deviceName: string
}

/** One page of `findNotes`: notes by path, in path order, and how to go on. */
export interface FoundNotes {
	notes: { fileId: string; path: string }[]
	/** Pass it back as `after` for the next page; null on the last page. */
	next: string | null
	/**
	 * Other notes match that no page will list: a server before 0.1.36 lists only its first 200 (and, there,
	 * only notes in the folders the phone was paired with). Searching narrows them down.
	 */
	capped: boolean
}

/** Whether reminders can ring, for the settings screen and Obsidian's "is the phone reminding" check. */
export interface ReminderHealth {
	notifications: boolean
	exactAlarms: boolean
	/** Android's full-screen permission: a reminder wakes a locked phone and shows its screen only with it. */
	fullScreen: boolean
	/** Whether the app has asked for the notification permission before; it asks once by itself, then only from Settings. */
	askedNotifications: boolean
	/** When the planned reminders run out, ms since epoch; null when nothing is planned. */
	plannedUntil: number | null
	/** How many reminders are scheduled right now. */
	scheduled: number
}

/** The app's state, for the settings screen and the first-run flow. */
export interface Status {
	pairing: Pairing | null
	/** ms since epoch of the last successful fetch; null before the first. */
	lastSync: number | null
	/** True while a fetch is running. */
	syncing: boolean
	/** The last sync error's code (`offline`, `unauthorized`, `revoked`, …), or null. */
	syncError: string | null
	push: {
		/** False when this build has no Firebase config or Google Play services are missing. */
		available: boolean
		registered: boolean
		/** True when Google has recently delivered urgent pushes at normal priority. */
		delayed: boolean
		/**
		 * The last wake-up push: when it came (`at`, ms), how long Google took to deliver it (`deliveryMs`; null
		 * from an older relay), and how long the phone's fetch and redraw took after (`fetchMs`). `ok` is false when
		 * the fetch failed or outlasted the push's wait. Null before the first one.
		 */
		lastWake: { at: number; deliveryMs: number | null; fetchMs: number; ok: boolean } | null
	}
	reminders: ReminderHealth
	/** True when Samsung/Android has put the app to sleep (background restricted / battery optimised). */
	sleeping: boolean
	/** Edits waiting to be sent. */
	queued: number
	/** The phone's own Obsidian vault, set up from a join link (the start screen's Install / Open Obsidian). */
	vault: VaultSetup
	/** Oxidian itself in the vault on this phone: what the app has to say about it. Absent from an older app. */
	oxidian?: OxidianCare
	/** `play` or `direct`: which build this is (the donate link exists only in `direct`). */
	flavor: 'play' | 'direct'
	version: string
}

/**
 * The phone's own Obsidian vault (Kotlin `VaultSetup`). A join link redeemed in the app brings a second,
 * single-use code for it, kept (sealed) on the phone until the vault is installed; the code itself never
 * crosses to the webview.
 */
export interface VaultSetup {
	/**
	 * `ready`: a code is kept (Install the vault on this phone); `installed`: a vault was set up (Open Obsidian);
	 * `expired`: the kept code ran out or was used, nothing installed; `none`: neither.
	 */
	state: 'none' | 'ready' | 'expired' | 'installed'
	/** The kept code's vault name (the suggested folder name), who made the link, and when the code runs out; null without one. */
	vaultName: string | null
	by: string | null
	expires: number | null
	/** Where the vault was installed: its folder (its name in Obsidian), where that is in words, and its path when known. Null too once it is `gone`. */
	installed: { folder: string; location: string; path: string | null } | null
	/**
	 * Where the vault was, in words, when it isn't in any folder the app knows any more: the person deleted or moved the
	 * folder, and Obsidian may have made an empty one in its place. It can be installed again then. Null otherwise; absent
	 * from an older app.
	 */
	gone?: string | null
	/** Obsidian is installed on this phone. */
	obsidian: boolean
	/** The vault folder on this phone note texts are read from (Settings → Vault and sync); null when none is linked. Absent from an older app. */
	link?: VaultLink | null
}

/**
 * The vault folder on this phone the app reads note texts from, instead of keeping copies (Kotlin VaultLink.kt). The
 * server still picks the calendar's notes and sends their properties; texts are read from the folder while Oxidian
 * there syncs this vault as this person.
 */
export interface VaultLink {
	/**
	 * `linked`: texts are read from the folder. Otherwise the app works as without it, texts from the server:
	 * `waiting` (Oxidian there hasn't joined yet, or is too old to say which vault it syncs), `other` (it syncs another
	 * vault, or this one as someone else), `lost` (the folder, or the permission to read it, is gone).
	 */
	state: 'linked' | 'waiting' | 'other' | 'lost'
	/** The folder's name, and where it is in words (`Documents/Family`). */
	folder: string
	location: string
}

/**
 * Oxidian in the vault on this phone, looked after by the app (Kotlin vault/guard/OxidianGuard.kt): the app keeps a good
 * copy and puts Oxidian back when its files go missing or are damaged, as Oxidian then can't do it itself.
 */
export interface OxidianCare {
	/**
	 * The start screen's card. `repaired`: the app put Oxidian back (Obsidian must be restarted). `missing`: its files are
	 * gone or damaged and the app doesn't put them back by itself: the person took Oxidian off Obsidian's plugin list, the
	 * app may not write there, or it couldn't fetch Oxidian. Null for nothing to say.
	 */
	card: 'missing' | 'repaired' | null
	/** The vault folder the card is about, in words (`Documents/Family`). */
	location: string | null
	/** Repair asks for the vault's folder first: the app may not write to it yet (a vault from app 0.2). */
	needsFolder: boolean
	/** Settings offers "Let the app look after Oxidian": a vault is on this phone, and the app may not write to it. */
	offer: boolean
	/**
	 * The newest release's version when it is too old to put back (Kotlin `FIRST_SAFE_OXIDIAN`): it could lose its own files
	 * again, so the app waits for a newer one. Null otherwise.
	 */
	tooOld: string | null
	/** The app puts Oxidian back by itself once it can; false when only Repair does. */
	byItself: boolean
}

/** One line of the install's checklist: still to do, being done now, or done. */
export type InstallStep = 'todo' | 'active' | 'done'

/**
 * "Install your vault" (Kotlin vault/install/InstallState.kt): the app installs the whole vault into a folder the
 * person picks, before Obsidian first opens it, and the plugin then joins with a one-time code without downloading
 * anything twice. The code itself never crosses to the webview.
 */
export interface InstallState {
	/**
	 * `idle`: nothing picked; `confirm`: a folder picked (its size being worked out); `waiting`: started, waiting for the
	 * network chosen; `running`; `done`; `failed` (`error` says why, and it can be started again).
	 */
	phase: 'idle' | 'confirm' | 'waiting' | 'running' | 'done' | 'failed'
	/** The vault folder's name (the pairing's vault name before a folder is picked). */
	vaultName: string
	/** Where the vault folder is, in words (`Documents/Family`); null before a folder is picked. */
	location: string | null
	/**
	 * The picked folder IS the vault (it was empty when picked), named by its own name; false when the vault is a folder
	 * made inside the picked one, whose name the person may change (`installName`).
	 */
	inPlace: boolean
	/** In place, when the folder's own name may not work on every computer: words for the screen (it is used anyway); null otherwise. */
	nameWarning: string | null
	/** Where the vault folder's parent is, in words (`Documents`), for showing the path as its name is typed; null in place or when unknown. */
	parent: string | null
	/** The download's size in bytes, once the vault's file list was read; null before (or from an older server). */
	size: number | null
	/** The phone's network now costs by the byte (not NET_CAPABILITY_NOT_METERED), or there is none. */
	metered: boolean
	/**
	 * The confirm screen's buttons, the default first: `wifi` (Install, or Install on Wi-Fi), and `mobile` on a metered
	 * network, first when the download fits the mobile-data limits for where the phone is (`MobileDataSettings`).
	 */
	choices: ('wifi' | 'mobile')[]
	/** The network chosen, once started. */
	network: 'wifi' | 'mobile' | null
	/** Obsidian is installed on this phone now. */
	obsidian: boolean
	steps: { obsidian: InstallStep; folder: InstallStep; files: InstallStep; link: InstallStep }
	/** How far the files have got, and the line to show for it ("1,240 of 3,100 files · 180 of 340 MB"); null before. */
	progress: { filesDone: number; filesTotal: number; bytesDone: number; bytesTotal: number; text: string } | null
	/** The server can't download for the phone yet: only Oxidian was put in the vault, and it downloads the files itself. */
	olderServer: boolean
	/** The vault's Oxidian is older than one that reads the phone's file list: only Oxidian was put in the vault, and it downloads the files itself. */
	oldPlugin: boolean
	/**
	 * Whether the server can make this phone's codes: true it took the phone's step-up key, false it is too old to (then
	 * only a join link's code can install the vault), null not known yet.
	 */
	serverReady: boolean | null
	/** The phone had no room for the attachments: notes only, Oxidian brings the rest. */
	notesOnly: boolean
	/** Files left for Oxidian to bring itself (names this phone can't hold, too large, refused). */
	leftToPlugin: number
	/** Why the install stopped, in words for the screen; null unless `failed`. */
	error: string | null
	/** The guide to Obsidian's first-run taps was shown; "Open Obsidian" then opens the vault itself. */
	guideSeen: boolean
	/** The phone has a screen lock now: making links and installing the vault need one ("Confirm it's you"). */
	screenLock: boolean
	/** What this phone keeps ("Choose what to keep"): only settings that differ from what they inherit; empty: everything. */
	keep: KeepChoice[]
	/** Days unused before "On demand" files go back to placeholders; null: Oxidian's default. */
	quietDays: number | null
	/** A code for the vault is kept (made for "Choose what to keep"): Install needs no second "Confirm it's you". */
	codeReady: boolean
	/** Only in `installPickFolder`'s answer: the vault is in the picked folder already (where, in words), and the app uses it from there now. */
	found?: string
	/** "Confirm it's you" passed within the last 5 minutes: Install starts without asking again. */
	checkFresh: boolean
}

/** What a device keeps of a part of the vault: on it, a placeholder that downloads when used, or nothing. */
export type KeepMode = 'keep' | 'demand' | 'skip'

/** One choice of what to keep: a folder or a file, and its mode. */
export interface KeepChoice {
	path: string
	mode: KeepMode
}

/** One row of "Choose what to keep": a folder or a file of the vault, and what this phone does with it. */
export interface KeepEntry {
	path: string
	name: string
	folder: boolean
	/** Files in it (a folder), or 1. */
	files: number
	size: number
	/** Its own choice, or the one it inherits from its nearest folder (`own` false: shown dimmed). */
	mode: KeepMode
	own: boolean
}

/**
 * How "Confirm it's you" ended: `no-lock` when the phone has no screen lock to check with; `key-lost` when the phone's
 * step-up key stopped working (the screen lock was removed since), so the app must be paired again.
 */
export type IdentityOutcome = 'passed' | 'cancelled' | 'no-lock' | 'key-lost' | 'failed'

/**
 * A link the phone made (Settings → Vault and sync → Links, Kotlin core/Links.kt): `device` sets up a computer of
 * yours, `person` invites someone new, `widget` pairs another phone. Each works once.
 */
export interface MadeLink {
	kind: 'device' | 'person' | 'widget'
	/** The join page (`<server>/join/<vault>/<code>`): what is copied and shared. */
	url: string
	/** What the QR code carries: the join page, or for another phone the `oxidian://pair?…` link its Pair screen scans. */
	qr: string
}

/** What a join code is for, as the server's join page tells without using it (protocol `JoinInfo`). */
export interface JoinInfo {
	/** `person`: someone new joins the vault; `device`: another device of `personName`. */
	kind: 'person' | 'device'
	personName?: string
	/** That person's id (absent for a new person, and from a server before e8c401f); Kotlin's `joinPlan` compares it. */
	personId?: string
	/** Who made the link. */
	by: string
	vaultName: string
	/** When the code stops working, ms since epoch. */
	expires: number
}

/** The join screen's look at a link before anything is used. */
export interface JoinPreview {
	/** The server's origin and the vault's id on it. */
	server: string
	vault: string
	info: JoinInfo
	/**
	 * What joining does to the pairing: `pair` (not paired yet); `keep` (already paired as this person in this vault:
	 * the pairing stays and the link is kept for the phone's vault); `replace` (paired elsewhere or as someone else:
	 * joining replaces it, and must be confirmed).
	 */
	plan: 'pair' | 'keep' | 'replace'
}

/** One note from a subscription, as the server sent it. */
export interface NoteItem {
	fileId: string
	path: string
	properties: Record<string, unknown>
	/**
	 * The note's text, when the phone has it: Ink notes and Note widget notes whenever it does (read from the linked vault
	 * when it holds them); other events only without a linked vault (`VaultSetup.link`), and never a brought-in
	 * calendar's. Ask `noteText` for one that has none.
	 */
	text?: string
	/** The address and coordinates a linked `Location` points to, when the person may read it. */
	linkedLocation?: { address: string; coordinates: { lat: number; lng: number } | null } | null
}

/**
 * Which calendar the phone shows (a per-phone pref): `auto` the first calendar view of `Calendar/Calendar.base`
 * (else the folders), `folders` the notes in the Calendars note's `Calendar Folders` (the app before views), or
 * one view of one base (`base` its path, `view` its name).
 */
export type CalendarPref = 'auto' | 'folders' | { base: string; view: string }

/** A calendar layout (`CalendarMode` in @oxidian/calendar). */
export type CalendarLayout = 'day' | 'week' | 'month' | 'schedule'

/** One calendar view of a base the phone can see, as the Settings picker lists it (`calendarViewsOf`). */
export interface CalendarChoice {
	/** The `.base` file's path. */
	base: string
	/** The view's name in it. */
	view: string
	/** The layout it opens on (`viewMode`; an old Week view showing one day opens on `day`). */
	mode: CalendarLayout
	/** It has reminder rules that give any reminder. */
	hasReminderRules: boolean
}

/**
 * The notes one calendar view lets through (the server ran the base's and the view's filters), as the phone
 * stored them. The screens read them with @oxidian/calendar, as the Kotlin widgets and reminders do (Views.kt):
 * `viewEntries(items.map((i) => ({ file: i, path: i.path, properties: i.properties })), readViewSetup(options,
 * settings), settings.colorBy)`. Each entry then has its `names` (the view's lists: read AND write with them),
 * `keys`, `colorValue`, `style`, `ruleReminders` and, when only the view repeats it, `pattern` (READ-ONLY: no
 * edit, drag or delete; "Repeats every year in Birthdays; open the note to change Date of Birth").
 */
export interface CalendarSource {
	/** The `.base` file's path. */
	base: string
	/** The view's name. */
	view: string
	/**
	 * Null for the shown view's own notes; for a brought-in calendar, the name of the base it comes from
	 * (`Family`, the plugin's `CalendarEntry.from`).
	 */
	from: string | null
	/** The view's object as the `.base` file holds it (`viewIn`): its options, rules and property lists. */
	options: Record<string, unknown>
	/**
	 * Its notes, properties as written (only those the view reads: its lists' names, its rules' properties).
	 * Text only in the shown view's own source (Ink notes are drawn from it).
	 */
	items: NoteItem[]
	/**
	 * Its base's own names for its properties (`properties.<id>.displayName`, by id): the names the event page
	 * gives the view's chosen Properties (`readViewSetup(options, settings, displayNames)`). Absent from an older app.
	 */
	displayNames?: Record<string, string>
	/** Its base's `filters`, for the filter warning the desktop shows too (`filterWarning`); absent or null for none. */
	baseFilters?: unknown
}

/**
 * The calendar view the phone shows, from the local copy (Kotlin owns the subscriptions; the screens read the
 * entries themselves with the same shared code, see `CalendarSource`).
 *
 * → KEY: the entries to show are `sources[0]`'s followed by every brought-in source's, in order, a note shown
 *   twice kept where it first appears (`withBroughtIn(own, rest, (e) => e.file.path)`). Calendar Folders do NOT
 *   limit them. `Snapshot.events` is unchanged (the folders' notes) and is what the screens show when
 *   `shown` is null.
 * → An entry's title as drawn (`label`): the shared `entryLabel` from @oxidian/calendar: its style's emoji
 *   icons (an Obsidian icon id is left out: only Obsidian can draw it), each followed by a space, then
 *   `style.prefix`, then the title: `🇩🇰 🇩🇪 Greta Vogel`. The widgets draw Kotlin's port of it, graded by the
 *   same examples.
 * → Its colour: `eventColor(settings, entry)` (own Color › style colour › Colour by value › default).
 */
export interface CalendarView {
	/** The pref as stored (set it with `setCalendarView`). */
	pref: CalendarPref
	/** The view shown; null in folder mode (the pref, or a fallback a warning explains). */
	shown: {
		base: string
		view: string
		/** The layout to open on when the phone hasn't remembered one (the phone's own week start and clock win). */
		mode: CalendarLayout
		weekNumbers: boolean
		/** Week layout: days across; null when the base doesn't say. */
		days: 3 | 5 | 7 | null
		/** Day and Week layouts: the hour at the top. */
		firstHour: number
		/** Schedule layout: a heading for every week. */
		weekHeadings: boolean
		/** The shown view's own notes first, then each brought-in calendar's, in its "Bring in calendars" order. */
		sources: CalendarSource[]
	} | null
	/** Every calendar view among the bases the phone can see, by base path then the base's order. */
	choices: CalendarChoice[]
	/**
	 * One line each, to show above the calendar: a filter the server couldn't apply ("may show more"), a
	 * property only Obsidian can read, a base or brought-in calendar the phone can't see, an old server.
	 */
	warnings: CalendarWarning[]
}

/** A line about what the phone can't show as Obsidian would; `text` is ready to show. */
export interface CalendarWarning {
	/**
	 * `skipped`: the server left out filters it can't run, or couldn't read some notes yet (the view may show more);
	 * `unsupported`: a rule, Sort or Colour by reads a file property only Obsidian has, or a formula the server didn't
	 * work out (one before 0.1.36, or for some notes); `missing`: the chosen base or view (or a brought-in one) isn't
	 * among those the phone sees; `old-server`: the server can't run views (folders shown).
	 */
	kind: 'skipped' | 'unsupported' | 'missing' | 'old-server'
	text: string
}

/** Everything the screens show, from the local copy. */
export interface Snapshot {
	/** Calendar notes (events and Ink notes) in the calendar folders. */
	events: NoteItem[]
	/** The calendar view shown, its sources, the views to choose from and warnings (Kotlin and the mock always send it; optional so an empty snapshot needs none). */
	calendar?: CalendarView
	/** `Calendar/Calendars.md`'s properties, or null when the vault has none yet. */
	calendars: Record<string, unknown> | null
	/** The Calendars note's file id, for `set-properties` from the settings screen; null when it doesn't exist. */
	calendarsFileId: string | null
	/** The notes chosen for Note widgets, by file id. */
	notes: Record<string, NoteItem>
	/** ms since epoch of the data. */
	updated: number | null
}

/** Small edits, sent as widget commands. Mirrors the server's WidgetCommandSchema. */
export type Command =
	| { t: 'set-properties'; fileId: string; set?: Record<string, string | string[] | number | boolean | null>; remove?: string[]; add?: Record<string, string[]>; drop?: Record<string, string[]>; expect?: Record<string, unknown> }
	| { t: 'add-note'; folder: string; title: string; properties?: Record<string, string | string[] | number | boolean>; body?: string }
	| { t: 'add-note'; folder: string; name: string; properties?: Record<string, string | string[] | number | boolean>; body?: string }
	| { t: 'delete-note'; fileId: string }
	| { t: 'toggle-task'; fileId: string; n: number; done: boolean; expect?: string }
	| { t: 'add-task'; fileId: string; text: string }
	/** `height`: the day's height in day units (width 100), written into a NEW Ink note's header. */
	| { t: 'ink'; day: string; height?: number; add?: unknown[]; remove?: string[] }

/** The outcome of a command. */
export type CommandResult =
	/** Applied on the server (or queued offline: `queued: true`). */
	| { ok: true; queued: boolean; value?: unknown }
	/** Refused because a property changed elsewhere; `current` holds the server's values. */
	| { ok: false; error: 'changed'; current: Record<string, unknown> }
	| { ok: false; error: string }

/** Per-phone preferences (never synced into the vault). */
export interface Prefs {
	/**
	 * Reminders ring alarm-style (with the alarm sound; every reminder shows full screen on a locked phone). Prefs stored with the old per-calendar
	 * `alarmCalendars` read as on when that list held any calendar (Kotlin `Prefs.fromStored`).
	 */
	alarms: boolean
	snoozeMinutes: number
	/** 'auto' follows the phone's 24-hour setting. */
	clock: 'auto' | '24h' | '12h'
	weekStart: 1 | 7
	/**
	 * The supporter look: gold horns on the bull (in the app and on the launcher icon). Switched by tapping About
	 * ten times; absent until then, which means the build's default: on in the paid Play build, off in the free APK
	 * (`AppState.supporter`, Kotlin `LauncherIcon.wantsGold`).
	 */
	supporter?: boolean
	/** Which calendar the phone shows; `auto` until chosen. Change it with `setCalendarView`, which also fetches it. */
	calendar: CalendarPref
	/** "Check for update when opening the app" (at most every 20 minutes); on by default. */
	updateCheck: boolean
	/** "Ask to update immediately when opening the app" (off: the update waits in the menu); on by default. */
	updateAsk: boolean
}

/**
 * One place's mobile-data limits (round-2 contract, section C; Kotlin mobiledata/MobileDataSettings.kt). Bytes are
 * decimal: 1 MB is 1,000,000.
 */
export interface MobileDataLimits {
	/** The largest attachment that syncs on mobile data: `never` (nothing does), a size, or `always` (any size). */
	maxFileBytes: number | 'never' | 'always'
	/** Attachment bytes, up and down together, in a rolling hour. */
	bytesPerHour: number | 'unlimited'
	/** More new attachment files than this waiting means waiting for Wi-Fi; `never` never waits. */
	waitAboveFiles: number | 'never'
}

/** The vault's `.oxidian/mobile-data.json`, as the app and the plugin both write it; the newer `changedAt` wins. */
export interface MobileDataSettings {
	/** When it was last changed, ms since 1970; 0 for the defaults nobody set. */
	changedAt: number
	home: MobileDataLimits
	/** While the phone roams on a foreign network. */
	roaming: MobileDataLimits
}

/** Settings → Vault and sync → Mobile data. */
export interface MobileDataView {
	settings: MobileDataSettings
	/** The network now: `wifi` (unmetered), `mobile` (metered, at home), `roaming`, or `offline`. */
	network: 'wifi' | 'mobile' | 'roaming' | 'offline'
	/** How many vault folders on this phone the app can write the settings into (0: only the app's own copy). */
	folders: number
}

/** What this build's updater knows: the free APK's (GitHub releases) or the Google Play build's (Play's In-App Updates). */
export interface UpdateInfo {
	/** This build can update itself here (false: the Play build where Play's updates can't be reached). */
	enabled: boolean
	/** Where updates come from. */
	source: 'github' | 'play'
	/** This app's version. */
	current: string
	/** The newer release on GitHub, or null when this is the latest (or nothing was found yet). */
	latest: {
		/** Its version name; null from Google Play, which gives only its code. */
		version: string | null
		/** Google Play's version code for it. */
		versionCode?: number
		/** What's new, as its release on GitHub describes it (Markdown). */
		notes: string
		/** The release's page on GitHub. */
		page: string
		/** The APK's size, in bytes. */
		size: number
	} | null
	/** ms since epoch of the last check; null before the first. */
	checkedAt: number | null
	/** Why the last check failed (`offline`), or null. */
	error: string | null
	/** Android lets this app hand an update to its installer ("Install unknown apps"). */
	canInstall: boolean
	/** Google Play is downloading the update in the background. */
	downloading: boolean
	/** Google Play has downloaded it: a restart installs it ("Restart to update"). */
	ready: boolean
}

/** Every method the Kotlin `CompanionPlugin` implements, with its arguments and result. */
/** The home-screen widgets. */
/** `strip` is the 4×1 deadline strip. */
export type WidgetKind = 'month' | 'day' | 'list' | 'note' | 'strip'

/**
 * How a widget shows deadlines (entries with a `Deadline`, see packages/calendar/src/deadline.ts). Every widget
 * keeps all of them; each kind uses its own: the list widget `show` to `overdueFirst`, the strip `within`,
 * `timeUsed`, `urgency`, `overdueFirst` and `alwaysRings`, the month widget `show` and `monthStyle`.
 */
export interface DeadlineOptions {
	/** List widget: the Deadlines section above the days. Month widget: any deadline at all (flags, tints, lanes, chips). */
	show: boolean
	/** List widget: a bar per deadline, or all of them as one row of rings. */
	style: 'bars' | 'rings'
	/** List widget with bars: how many show before the rest fold into "+2 more" (1–5). */
	max: number
	/** Only deadlines due within this many days (1–365). */
	within: number
	/** Bars and rings fill with the share of the lead-up used (true), or the share left. */
	timeUsed: boolean
	/** The countdown and the fill take the urgency colour (true), or the note's own colour. */
	urgency: boolean
	/** Overdue deadlines first (true), or everything by when it's due. */
	overdueFirst: boolean
	/** Strip: rings at any count; otherwise 1–3 deadlines show as bars and 4 or more as rings. */
	alwaysRings: boolean
	/** Month widget: every deadline as a lane under the dates, or only the selected one's days tinted. */
	monthStyle: 'lanes' | 'one'
}

/** One placed widget's own options. */
export interface WidgetOptions {
	kind: WidgetKind
	/** How see-through its card is: 0 (only the text) to 100 (solid). */
	opacity: number
	/** How many days ahead the list widget shows, today included (1–60); the others ignore it. */
	days: number
	/** A Note widget's note: one picked, today's daily note by folder and date format (`path` is today's), or none; null for the others. */
	note: { kind: 'note'; fileId: string; path: string } | { kind: 'daily'; folder: string; format: string; path: string } | null
	/** How it shows deadlines. */
	deadlines: DeadlineOptions
}

export interface NativeMethods {
	status: { args: Record<string, never>; result: Status }
	/** Pairs from a QR payload `oxidian://pair?s=<server>&v=<vaultId>&c=<code>&n=<vault name>` or the same fields typed in. */
	pair: { args: { payload: string; deviceName: string }; result: Status }
	/** Forgets the pairing and every local note (asks the server to revoke this device first when online). */
	unpair: { args: Record<string, never>; result: Status }
	/** Asks the server what a join link (`oxidian://join?…` or `https://<server>/join/<vault>/<code>`) is for; uses nothing. */
	joinInfo: { args: { link: string }; result: JoinPreview }
	/**
	 * Redeems a join link as its preview's `plan` says; `personName` is needed for a `person` code, and `replace`
	 * must be true when the plan is `replace` (it rejects `needs-confirmation` otherwise).
	 */
	join: { args: { link: string; deviceName: string; personName: string | null; replace: boolean }; result: Status }
	/**
	 * Asks for a folder with Android's folder picker, then installs the phone's vault into it with the kept code
	 * (a new folder named after the vault, never over one with anything in it). `cancelled` when no folder was picked.
	 */
	installVault: { args: Record<string, never>; result: { state: 'installed' | 'cancelled'; vault: VaultSetup } }
	/** Opens the installed vault in Obsidian (by its folder's name); rejects when Obsidian is missing, or `vault-gone`. */
	openVault: { args: Record<string, never>; result: null }
	/** Where "Install your vault" is. */
	installState: { args: Record<string, never>; result: InstallState }
	/**
	 * Asks for the folder to put the vault in (the picker opens on Documents) and names the vault folder in it; the size
	 * follows as `install` events. Resolves with the state as it was when the picker was closed without a folder, or with
	 * `found` when the vault is in that folder already. Rejects `is-vault` for another Obsidian vault's folder.
	 */
	installPickFolder: { args: Record<string, never>; result: InstallState }
	/**
	 * Starts the install, right after a passed `confirmIdentity` (it rejects `identity` otherwise): waits for Wi-Fi, or
	 * uses any network with `mobileData`. It runs on while the app is closed, with a progress notification.
	 */
	installStart: { args: { mobileData: boolean }; result: InstallState }
	/** "Cancel install": stops the install's job and goes back to the confirm step, the folder kept (installing again resumes). */
	installCancel: { args: Record<string, never>; result: InstallState }
	/**
	 * Names the vault folder made inside the picked one, before the install starts. Rejects `bad-name` (not a name every
	 * system takes), `name-taken` (a file, or a folder with something in it), `in-place` (the vault is the picked folder
	 * and keeps its name) or `busy` (installing: the name is fixed), each with words for the screen.
	 */
	installName: { args: { name: string }; result: InstallState }
	/**
	 * Opens "Choose what to keep": reads the vault's file list with the install's code. Without a code kept, call it
	 * right after `confirmIdentity` for `device` (a code is made then, and Install uses it without asking again).
	 * Rejects `identity`, `older-server` (only Oxidian can ask then), `offline`, `busy`.
	 */
	installChoices: { args: Record<string, never>; result: InstallState }
	/** One level of the vault's tree (`folder`, '' for the top), or the entries whose name holds `query` (`more`: narrow it). */
	installTree: { args: { folder?: string; query?: string }; result: { entries: KeepEntry[]; more: boolean } }
	/** What this phone keeps of a folder or file; no `mode`: it follows its folder again. Rejects `too-many`, `busy`. */
	installKeep: { args: { path: string; mode?: KeepMode }; result: InstallState }
	/** Days unused before "On demand" files go back to placeholders (0 to 90); no `days`: Oxidian's default. */
	installQuietDays: { args: { days?: number }; result: InstallState }
	/** Opens Obsidian on Google Play, and watches for it being installed (the checklist's first line, or a notification). */
	installGetObsidian: { args: Record<string, never>; result: null }
	/** Opens Obsidian after the install: the first time Obsidian itself (after the guide), then the vault by its name. */
	installOpenObsidian: { args: Record<string, never>; result: null }
	/**
	 * "Confirm it's you" with the phone's lock (a strong biometric, or the PIN, pattern or password). With `kind`, the check
	 * also signs an invite of that kind with the phone's step-up key, which the action right after sends to the server.
	 * Rejects `key-conflict` before asking when the server holds another key for this phone (pair again).
	 */
	confirmIdentity: { args: { title?: string; kind?: 'device' | 'person' | 'widget' }; result: { state: IdentityOutcome } }
	/** Opens Android's screen to set a screen lock; resolves once the person comes back, saying whether there is one now. */
	openLockSettings: { args: Record<string, never>; result: { locked: boolean } }
	/**
	 * Makes a link right after a passed `confirmIdentity` for the same `kind` (it rejects `identity` otherwise). Rejects
	 * `forbidden` with "Only an admin can invite people." for a `person` link from someone who isn't one.
	 */
	makeLink: { args: { kind: MadeLink['kind'] }; result: MadeLink }
	/** Opens Android's share sheet with a text. */
	shareText: { args: { text: string; title?: string }; result: null }
	/** Copies a text to the clipboard, marked sensitive (Android doesn't preview it). */
	copyText: { args: { text: string }; result: null }
	/** Opens Obsidian's page on Google Play. */
	getObsidian: { args: Record<string, never>; result: null }
	/** Forgets a kept vault code that ran out (hides the notice). */
	forgetVaultCode: { args: Record<string, never>; result: Status }
	/**
	 * Asks for the vault's folder on this phone with Android's folder picker, then reads note texts from it. Rejects
	 * `other-vault` (another vault, or this one synced as someone else), `not-synced` (Oxidian there hasn't joined, or
	 * is too old to say), `vault-read` (it can't be read), `empty-folder` (empty, while the vault is in another);
	 * `cancelled` when no folder was picked. `install`: an empty folder, and no vault on this phone: the vault is to be
	 * installed there, which the install screen (`InstallState` `confirm`) asks.
	 */
	linkVault: { args: Record<string, never>; result: { state: 'linked' | 'cancelled' | 'install'; vault: VaultSetup } }
	/**
	 * Forgets the vault on this phone, installed or linked: it isn't opened, read or looked after any more, and can be
	 * installed again. Its folder stays as it is.
	 */
	unlinkVault: { args: Record<string, never>; result: Status }
	/**
	 * "Repair" on the card about Oxidian: puts its files back (the app's good copy, else the latest release) and switches
	 * it on in Obsidian's plugin list; opens the folder picker first when `needsFolder`. `fine`: it was whole and on.
	 * `waiting`: nothing was put back, as the newest release is too old (`OxidianCare.tooOld`).
	 * `switch-on`: its files are back, but the plugin list can't be read, so the person switches it on in Obsidian.
	 * Rejects `other-folder` (not the vault's), `offline`, `bad-release`, `vault-write`, `busy`, or as `linkVault`.
	 */
	repairOxidian: { args: Record<string, never>; result: { state: 'repaired' | 'fine' | 'switch-on' | 'waiting' | 'cancelled'; status: Status } }
	/** Closes a card about Oxidian, or the offer in Settings for good. */
	dismissOxidian: { args: { what: 'missing' | 'repaired' | 'offer' }; result: Status }
	/**
	 * One note's text, for a screen showing a note that came without it: from the vault on this phone (or, when that
	 * lacks it or is behind, the server's, not kept). Without a linked vault only what the phone has; null for none.
	 * `stale`: it is the vault's copy, shown because the server's couldn't be had (offline, refused, or one the server
	 * doesn't send), so it may be out of date.
	 */
	noteText: { args: { fileId: string }; result: { text: string | null; stale: boolean } }
	snapshot: { args: Record<string, never>; result: Snapshot }
	/** Fetches now; resolves with the new snapshot. */
	refresh: { args: Record<string, never>; result: Snapshot }
	/**
	 * A live connection's address (`wss://…?ticket=…`, good for a minute), for `LiveUpdates` while the app is open.
	 * Rejects when unpaired, offline, or the server refuses (one before 0.1.26 refuses a phone).
	 */
	liveSocket: { args: Record<string, never>; result: { url: string } }
	/** Sends (or queues) one edit, then updates the local copy. */
	command: { args: { cmd: Command }; result: CommandResult }
	/**
	 * One page of the notes this phone's person may see whose path holds `q` (any capitals), for the Note widget
	 * picker; `after` is the previous page's `next`. Only names: no note is downloaded.
	 */
	findNotes: { args: { q: string; after?: string }; result: FoundNotes }
	/** Subscribes a note for a Note widget (and keeps it while any widget shows it). */
	setNoteWidget: { args: { widgetId: number; fileId: string }; result: Snapshot }
	/** A placed widget's options (its Settings on the home screen); fails `no-widget` once it's removed. */
	widgetOptions: { args: { widgetId: number }; result: WidgetOptions }
	/** Changes a placed widget's options and redraws it; an absent option is kept. */
	/** Each option given is saved (clamped to its limits); one left out keeps its value. */
	setWidgetOptions: { args: { widgetId: number; opacity?: number; days?: number; deadlines?: Partial<DeadlineOptions> }; result: WidgetOptions }
	/** A Note widget shows today's daily note (`folder` kept as written, `format` Obsidian's date format), or nothing when `format` is null. */
	setNoteWidgetSource: { args: { widgetId: number; folder: string; format: string | null }; result: Snapshot }
	/** This app's widgets on the home screen, so Settings can open each one's settings. */
	placedWidgets: { args: Record<string, never>; result: { widgets: { widgetId: number; kind: WidgetKind }[] } }
	getPrefs: { args: Record<string, never>; result: Prefs }
	/** The mobile-data limits (the newest of the app's copy and the vault folders'), and the network now. */
	mobileData: { args: Record<string, never>; result: MobileDataView }
	/**
	 * Saves the mobile-data limits, both places whole, into the app and every vault folder it can write; an invalid
	 * field keeps its value.
	 */
	setMobileData: { args: { home: MobileDataLimits; roaming: MobileDataLimits }; result: MobileDataView }
	/** Saves prefs; a `calendar` given here is saved too, but fetched only at the next refresh (use `setCalendarView`). */
	setPrefs: { args: { prefs: Partial<Prefs> }; result: Prefs }
	/**
	 * Saves which calendar the phone shows (`Prefs.calendar`), fetches it, plans reminders and redraws the widgets;
	 * resolves with the new snapshot (offline: the stored copy, `calendar` saying what it can).
	 */
	setCalendarView: { args: { calendar: CalendarPref }; result: Snapshot }
	/** Opens Android's screen for one permission. */
	requestPermission: {
		args: {
			kind: 'notifications' | 'exactAlarm' | 'fullScreen' | 'unrestricted'
			/** Notifications only: show Android's prompt if it still can, and never open a settings screen instead. */
			promptOnly?: boolean
		}
		result: Status
	}
	/** Opens a note in Obsidian through `obsidian://open`; rejects with `vault-gone` when the vault's folder is gone, `installing`, or `guide-due` while Obsidian wasn't shown the folder yet. */
	openInObsidian: { args: { path: string }; result: null }
	/** Opens a map app at the coordinates (or searches the address). */
	openMaps: { args: { address: string; coordinates: string | null }; result: null }
	/** Asks the home screen to place a widget; `asked` is false when the home screen can't. */
	addWidget: { args: { kind: WidgetKind }; result: { asked: boolean } }
	/** Opens a web page in the browser (the donate page, the download page). */
	openUrl: { args: { url: string }; result: null }
	/** The free APK's update check: asks GitHub when `force`, or when the last check is a day old. */
	checkUpdate: { args: { force: boolean }; result: UpdateInfo }
	/**
	 * Downloads the newer release, checks it, and opens Android's installer (`installing`); or, when Android
	 * doesn't allow this app to install yet, opens that setting (`permission`). The Google Play build: Play's prompt,
	 * then a download in the background (`downloading`, or `cancelled`); once `ready`, it installs and restarts the
	 * app (`restarting`).
	 */
	installUpdate: { args: Record<string, never>; result: { state: 'installing' | 'permission' | 'downloading' | 'restarting' | 'cancelled' } }
	/** Where the app was opened from (a widget tap or notification), consumed once. */
	takeLaunch: { args: Record<string, never>; result: Launch | null }
}

/** Where a widget, a notification or a join link wants the app to go. */
export type Launch =
	| { to: 'day'; day: string }
	| { to: 'event'; fileId: string; original: string | null }
	| { to: 'new'; day: string | null }
	| { to: 'write'; day: string | null }
	| { to: 'pick-note'; widgetId: number }
	| { to: 'widget-settings'; widgetId: number }
	| { to: 'note'; fileId: string }
	/** An install notification ("Obsidian is installed — tap to continue", the end): the install screen. */
	| { to: 'install' }
	/** A join link opened the app (the join page's "Open in the app"); `link` is rebuilt from its checked fields. */
	| { to: 'join'; link: string }

/** Events Kotlin sends to the webview. */
export interface NativeEvents {
	/** The local copy changed (after a fetch or an edit). */
	changed: { updated: number }
	/** The status changed (sync started/finished, permissions, push). */
	status: Status
	/** A widget or notification asked to open somewhere while the app was already open. */
	launch: Launch
	/** How far the update's download has got, in bytes (`total` 0 when unknown). */
	updateProgress: { received: number; total: number }
	/** "Install your vault" changed: a step done, files counted, Obsidian installed, finished or failed. */
	install: InstallState
}
