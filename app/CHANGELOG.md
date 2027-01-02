# @oxidian/app

## 0.5.10

### Patch Changes

- @oxidian/drawing@0.2.21
  - @oxidian/calendar@0.1.24

## 0.5.9

### Patch Changes

- @oxidian/drawing@0.2.20
  - @oxidian/calendar@0.1.23

## 0.5.8

### Patch Changes

- Updated dependencies [9380b2a]
  - @oxidian/drawing@0.2.19
  - @oxidian/calendar@0.1.22

## 0.5.7

### Patch Changes

- @oxidian/drawing@0.2.18
  - @oxidian/calendar@0.1.21

## 0.5.6

### Patch Changes

- @oxidian/drawing@0.2.17
  - @oxidian/calendar@0.1.20

## 0.5.5

### Patch Changes

- Updated dependencies [6d1d321]
  - @oxidian/drawing@0.2.16
  - @oxidian/calendar@0.1.19

## 0.5.4

### Patch Changes

- e9d9893: A note that changes while the phone app is just fetching no longer goes without the reminder that a calendar's rule gives it: Obsidian rings it when the phone may not have the change yet. An app that isn't up to date doesn't say when it fetched: after a note or its calendar changes, Obsidian may ring such a reminder too, until the phone has reported again at least five minutes later.
- Updated dependencies [7521d1d]
  - @oxidian/drawing@0.2.15
  - @oxidian/calendar@0.1.18

## 0.5.3

### Patch Changes

- 603275e: The phone app rings the reminders that a calendar's rules give, too, such as "1 day before at 09:00" for every birthday. It rings those of the calendar it shows, and of the calendars that one brings in. Until now only Obsidian rang them, while it was open.
  
  "Only when my phone isn't reminding me" now covers these reminders as well. The phone says which calendars' rules it rings, and Obsidian keeps quiet for those alone. Where the phone can't be sure that it has all of a calendar's reminders, both ring, so that none is lost: with an older server or an older Obsidian plugin, when the calendar's filter goes by today's date, a link or another note, when the filter or a rule goes by a formula, or when the calendar's Limit leaves notes out. A note that isn't synced, or that changed after the phone last fetched, rings in Obsidian too.
- @oxidian/calendar@0.1.17
  - @oxidian/drawing@0.2.14

## 0.5.2

### Patch Changes

- @oxidian/calendar@0.1.16
  - @oxidian/drawing@0.2.13

## 0.5.1

### Patch Changes

- 6862d98: When the app installs your vault, it marks the folder as new before it writes anything else there, so an Obsidian that is opened meanwhile never takes it for an earlier vault in the same place.

## 0.5.0

### Minor Changes

- a50d352: You can start your vault on the phone over.
  
  - When the vault's folder is deleted, the app says so and offers to install the vault again. Before, it kept showing old information and could open an empty vault in Obsidian.
  - "Unlink the vault on this phone" (Settings → Vault and sync) makes the app forget the folder completely: "Open Obsidian" goes away, and "Install your vault" comes back.
  - "Use the vault on this phone" takes a new, empty folder too: your vault gets installed there.
  - If you moved the vault's folder, tap "I moved it" there and pick it.
  - Notes, widgets and "Open Obsidian" open the vault by its folder's name, the only thing Obsidian on Android goes by, and never one whose folder is gone. Every new folder gets the steps to open it in Obsidian again.
  - A vault you install into the same place again counts as a new folder, so files you left out aren't mistaken for deleted ones.

## 0.4.13

### Patch Changes

- @oxidian/calendar@0.1.15
  - @oxidian/drawing@0.2.12

## 0.4.12

### Patch Changes

- @oxidian/calendar@0.1.14
  - @oxidian/drawing@0.2.11

## 0.4.11

### Patch Changes

- @oxidian/calendar@0.1.13
  - @oxidian/drawing@0.2.10

## 0.4.10

### Patch Changes

- @oxidian/calendar@0.1.12
  - @oxidian/drawing@0.2.9

## 0.4.9

### Patch Changes

- @oxidian/calendar@0.1.11
  - @oxidian/drawing@0.2.8

## 0.4.8

### Patch Changes

- @oxidian/calendar@0.1.10
  - @oxidian/drawing@0.2.7

## 0.4.7

### Patch Changes

- @oxidian/calendar@0.1.9
  - @oxidian/drawing@0.2.6

## 0.4.6

### Patch Changes

- @oxidian/calendar@0.1.8
  - @oxidian/drawing@0.2.5

## 0.4.5

### Patch Changes

- @oxidian/calendar@0.1.7
  - @oxidian/drawing@0.2.4

## 0.4.4

### Patch Changes

- @oxidian/calendar@0.1.6
  - @oxidian/drawing@0.2.3

## 0.4.3

### Patch Changes

- @oxidian/calendar@0.1.5
  - @oxidian/drawing@0.2.2

## 0.4.2

### Patch Changes

- @oxidian/calendar@0.1.4
  - @oxidian/drawing@0.2.1

## 0.4.1

### Patch Changes

- Updated dependencies [2fe9d62]
- Updated dependencies [5282232]
  - @oxidian/drawing@0.2.0

## 0.4.0

### Minor Changes

- 7c6ece2: The app looks after Oxidian in the vault on your phone. When Oxidian's files there go missing or are damaged, Obsidian can't start it and Oxidian can't mend itself, so the app now puts it back: from the last good copy it keeps, or from the latest release. It tells you when it did, and never brings back an Oxidian you uninstalled. It doesn't install an older release that could lose its files again: the start screen then says that it waits for a newer one. For a vault the app may not write to (one installed with app 0.2, say), the start screen shows "Oxidian is missing from your vault" with Repair, which asks for the folder once.

## 0.3.1

### Patch Changes

- 82744b3: "What to keep on this phone": an open folder's arrow points down, and a folder with one file says "1 file".

## 0.3.0

### Minor Changes

- d696201: Settings → Vault and sync → Mobile data: how much the vault syncs on mobile data, at home and when travelling abroad (the largest file, a limit per hour, and a file count above which it waits for Wi-Fi), shared with Oxidian's Sync settings in Obsidian. The app tells Oxidian whether the phone is on mobile data or roaming, and "Install your vault" defaults to mobile data when the download fits these limits.
- d696201: Choose what your phone keeps before it installs your vault. On the install screen, "What to keep on this phone" says "Everything" until you tap it. It then lists your vault's folders and files, with a search box, and you can set each one to "Keep on this device", "On demand" or "Don't keep". A folder's choice applies to everything inside it, unless you choose differently for something inside. Only what you keep is downloaded, and Oxidian follows the same choice when it starts.
  
  Installing is also faster. Notes come down in larger batches, several files are written at once, and small attachments arrive many to a request when the server supports it.
- d696201: The app now looks for an update when you open it, at most every 20 minutes. When there is one, it asks "Update Oxidian from 0.2.2 to 0.3.0", with Install now or Later. Either way, the menu (☰) gets a small dot and a row to update. The free APK downloads the update and opens Android's installer, as before. The Google Play version updates through Google Play: Install now downloads it in the background, and "Restart to update" finishes it. Two new switches in Settings → Updates and about turn off the check, or just the question, when the app opens.

### Patch Changes

- @oxidian/calendar@0.1.3
  - @oxidian/drawing@0.1.3

## 0.2.2

### Patch Changes

- 64be986: The "Vault not on your phone" card on the calendar now has an X. If you don't want to install your vault on the phone, close it: "Install your vault" then waits in the menu (☰), which shows a small dot until you've opened it once. Once your vault is installed, "Open Obsidian" is in the menu instead of on the calendar.

## 0.2.1

### Patch Changes

- 2ed3682: Installing your vault into an empty folder now uses that folder as the vault, instead of making another folder of the same name inside it. A folder that already has things in it still gets the vault in a folder of its own, and you can now choose that folder's name on the confirm screen.

## 0.2.0

### Minor Changes

- aa55014: Install your vault on your phone from the app. When your vault isn't on the phone yet, the start screen says "Vault not on your phone" with "Install your vault": pick where it goes (Documents is offered first), see how big it is, and tap Install (or "Install on Wi-Fi" or "Use mobile data" when you're on a paid connection). The phone asks you to confirm it's you with its own lock first. The app then puts Oxidian and all your files in the folder, and a checklist ticks off as it goes: getting Obsidian from Google Play, creating the folder, syncing your files, and linking Oxidian to your vault. It carries on while the app is closed, with a notification showing how far it has got, waits for Wi-Fi if you asked it to, and picks up where it stopped, also after the phone restarts. "Cancel install" stops it. When it's done, "Open Obsidian" first shows the few taps Obsidian asks for the first time. With a server that can't do this yet, the app puts in Oxidian only, as before, and Oxidian downloads your files.
  
  Links are new too, in Settings → Vault and sync → Links: "Set up a computer" makes a join link for a computer of yours, "Invite someone" makes one for someone new (admins only), and "Pair another phone" shows a QR code to scan in the app on the other phone. Each link is shown as text you can copy or share, and as a QR code, and the phone asks you to confirm it's you before making it. Links and installing need a screen lock on the phone; a phone without one says so once on the start screen. A phone paired before this update sets up its link confirmation by itself, and your other devices running Oxidian 0.6.2 or later are told once when it does.

### Patch Changes

- @oxidian/calendar@0.1.2
  - @oxidian/drawing@0.1.2

## 0.1.22

### Patch Changes

- @oxidian/calendar@0.1.1
  - @oxidian/drawing@0.1.1

## 0.1.21

### Patch Changes

- 262c77f: The phone follows more of the calendar view's Bases toolbar. Events that start at the same time, and all-day events on the same day, are in the view's Sort order. The view's Limit keeps the same events Obsidian keeps: the first ones in the Sort order. The line about it ("The limit of 10 results can leave events out.") shows under the layout switcher, as in Obsidian, and so does Obsidian's line about a filter that hides repeating events. An event's page shows the properties picked under the view's Properties, one "name: value" row each, named as the base names them. A Sort by a formula is read on the phone when the server works the formula out (0.1.36 or later); with an older server the phone says it can't and leaves those events in their usual order.
- 35ca9ad: With a server at 0.1.36 or later, the phone reads a calendar view's formulas. It tells the server which base each view comes from, so the base's formulas work in the view's filter and `this` means that base. It also asks for the formula values the view uses, so a Sort, a Style or reminder rule, Colour by or a chosen Property that reads a formula now works on the phone. When the server can't work a formula out the way Obsidian would for some notes, the warning line says so. An older server can't do this, and the phone still says it can't read the formula.
  
  When your vault is also in Obsidian on the phone, the app now asks the server for a fingerprint of each note's text instead of the text. It uses the fingerprint to tell whether the vault's copy is the server's version. This replaces the guesses by time and by "does it have a body". So an edit made elsewhere to an event's text now shows on its page after the app's next sync, without waiting for Obsidian on the phone to sync it, and a note that is only properties is no longer mistaken for an "On demand" placeholder. Handwriting and Note widget notes now arrive without their texts too. A change to the text alone still reaches the widgets at once, and the app fetches the server's text only for a note whose copy on the phone isn't current yet, and keeps it only until the phone has caught up. With an older server, everything works as before.
- 6ce95bf: When your vault is also in Obsidian on the phone, the app can now read notes from it instead of keeping its own copies. Turn it on in Settings → Vault and sync → "Use the vault on this phone" and pick the vault's folder once; a vault the app installs itself is used this way as soon as Oxidian in it has joined. The app checks that the folder really is your vault, synced as you, and refuses another one. The calendar then downloads only the properties it needs. An event's note text is read from the vault when you open the event; it is fetched from the server for that one note when the vault doesn't have it, keeps it "On demand", or is behind on its properties. A change made elsewhere to an event's text shows on the phone once Obsidian on the phone has synced it. Handwriting and Note widget notes still arrive from the server the moment they change (so a to-do ticked on the computer shows at once), but the app keeps their text only while the vault on the phone doesn't hold the same. Edits still go through the server. "Stop reading notes from this folder" goes back to keeping copies, and so does the app by itself if the folder or its permission goes away. Without a vault on the phone nothing changes.
- 6665be1: The phone no longer has a list of folders it can see: it sees whatever you may in the vault, and downloads only what it needs. "Choose a note" for the Note widget searches every note you may see, by name or path, with "More notes" to go on past the first 200; only the note you choose is downloaded and kept up to date. A widget's note that was renamed is found again even in a big vault. The messages about folders this phone can't see are gone. With an older server, the picker lists what that server allows, and says when it can't list more.
- 245f2a9: A calendar view now says, in one line, how many of its notes the server couldn't read yet ("3 notes couldn't be read yet; the phone may show more."), instead of a line for each property of those notes. A handwriting or Note widget note whose text couldn't be fetched because of a server error or a refusal is now tried again after a while (from 15 minutes, up to once a day), instead of staying blank until the note changes. "Write on calendar" checks a moved selection against the days it can't write on before changing anything.
- c6669eb: Fixes for reading notes from the vault on the phone. A handwriting or Note widget note whose text the server can't send (a very long note, or a request the server refuses) no longer makes the app sync again and again, back to back, while it is open or each time a widget redraws. The app now asks for such a text once, and again only after the note changes. "Write on calendar" no longer hides the handwriting already on a day whose text the vault hasn't caught up with yet. It loads that handwriting first, and until it arrives, writing on that day is refused with a message. An event's page now says so when it shows the vault's copy of the note because the server's couldn't be had, since that copy may be out of date. When a calendar view picks more properties under Properties than the server can send (50 at most), the ones only shown on an event's page are left out first, so no events go missing. A Sort over a property that mixes yes/no values, numbers and text now puts yes/no first, then numbers, then text, instead of an order that could make the widgets and the reminders fail. A Sort by a formula that gives numbers now orders them by size (2.25 before 2.5) rather than as text.

## 0.1.20

### Patch Changes

- fb75828: An event moved to a later time after its reminder rang now rings again at the new time. Before, the moved reminder stayed silent. Moving an event whose new reminder time has already passed shows nothing, rather than a "Missed" reminder.

## 0.1.19

### Patch Changes

- bb2cd9b: The phone shows the same calendar as Obsidian's calendar view, not just every note in the Calendar folder. By default that is the first calendar view in `Calendar/Calendar.base`; Settings → Calendar → "Calendar shown on this phone" picks another view, or "Every event note" as before. Calendars the view brings in show too, such as birthdays from a family base, with their Style rule icons (flags) before the title and the view's colours. Entries a view repeats for every note (birthdays) can't be changed on the phone: their page says which property to change in the note. Editing a note writes to the property names its view reads, such as Date of Birth. The month shows week numbers. The widgets show the same calendar. If the server can't apply part of a view's filter, a line under the layout switcher says so, and the phone shows more rather than less. This needs the server update that reads bases; with an older server the phone keeps showing the Calendar folder and says so.

## 0.1.18

### Patch Changes

- 55d67f6: Deadlines on the phone, as in Obsidian: the event editor has a Deadline field (1 day to 1 month before, or any lead-up you type), a Time zone for timed events (whose times are typed in that zone, as in Obsidian), and Notes for a new event. An event's page shows its countdown, the lead-up used and its to-dos done, with Mark done; an overdue one says how late it is, with Mark done and New date…. Deadlines show their countdown in every view, and overdue ones lead today's schedule. In the month, long-press an event and drag it to another day; in the week, long-press empty hours and drag to make an event that long. Saving an edit, dragging an event and Mark done can be undone from the notice (not an edit that also makes a note, such as "only this one" when it splits off, or "this and the following"), and a "Custom…" choice now opens its sheet instead of closing straight away.

## 0.1.17

### Patch Changes

- ed39208: A quick swipe on the top of Settings that would stop part-way now carries straight on to the end in one smooth glide, instead of stopping and then finishing.

## 0.1.16

### Patch Changes

- 757439a: The bull at the top of Settings no longer reaches the bar early and waits there: it leads the way and settles in just as "Settings" lands beside it, which now rises first and then slides in.

## 0.1.15

### Patch Changes

- aee333e: The header at the top of Settings now moves smoothly with your finger: the bull glides at a steady pace in a straight line into the bar, and the title follows. Letting go half-way finishes the move for you: a short pull springs back open, a long one collapses, and in between it goes the way you were scrolling.

## 0.1.14

### Patch Changes

- dc21a2b: Settings has a search button at the top right. It finds any setting by name and opens its page at the right section, with that section briefly outlined. The bull at the top of Settings is bigger, both large at the top and small in the bar; everything else stays where it was.

## 0.1.13

### Patch Changes

- 2ff9da2: Settings is redesigned: the bull at the top shrinks into the bar as you scroll, and the settings are sorted into Reminders, Calendar, Widgets, Vault and sync, and Updates and about. Above them, a card points out anything Android is blocking, with a button to fix it. Each widget's settings start with a live preview of that widget. Tapping About ten times turns the supporter look on or off: gold horns on the bull in the app and on the app icon. It is on from the start in the Play Store build.

## 0.1.12

### Patch Changes

- 0303096: The Month widget's selected deadline chip no longer fills in its colour or gets an outline: it keeps the same faint pill as the others, with a bigger dot and a white name while the other names dim, as the design draws it. In Lanes, where nothing is selected, every name stays bright.

## 0.1.11

### Patch Changes

- 4bccf6a: A timed entry lasting a day or more (a trip from 03:00 one day to 11:00 a week later) sits in the Week view's all-day row and among the Day widget's all-day bars, with its start time on its first day and its end time on its last, instead of filling the hours of every day. One under a day that crosses midnight still shows in the hours, and on its second day the Day widget reads "Until 20:00" rather than its start time. The Schedule widget shows a multi-day entry's start time on its first day only, "All day" on the days between, and "Until 11:00" on its last.

## 0.1.10

### Patch Changes

- 0943d1a: The app's icon and logo are the new Project Oxidian bull, with an Android 13+ themed icon.
- 0943d1a: No more outline round a selected deadline on the Schedule widget and the deadline strip: its ring or bar is drawn thicker instead, for 15 seconds or until the app leaves the screen. Rings share out the widget's width, so a ring's title is no longer cut short where there's room.

## 0.1.9

### Patch Changes

- e8e9c1e: A selected deadline on the Schedule widget and the deadline strip gets a thin light outline instead of a block in the note's colour, which hid its text and showed as a background on a see-through widget. The month widget's settings can turn deadlines off.

## 0.1.8

### Patch Changes

- e8e9c1e: A selected deadline on the Schedule widget and the deadline strip gets a thin light outline instead of a block in the note's colour, which hid its text and showed as a background on a see-through widget. The month widget's settings can turn deadlines off.

## 0.1.7

### Patch Changes

- 469ab10: Deadlines on the widgets: a Deadlines section in the Schedule widget, a new 4×1 deadline strip, and two deadline styles on the month widget. A tap selects a deadline and a tap on the selected one opens it (in the month widget's Lanes style a tap opens it at once).
