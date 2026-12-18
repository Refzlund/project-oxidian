# @oxidian/app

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
