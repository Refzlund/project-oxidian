---
'@oxidian/protocol': patch
'@oxidian/server': patch
'@oxidian/plugin': patch
'@oxidian/app': patch
---

The phone app rings the reminders that a calendar's rules give, too, such as "1 day before at 09:00" for every birthday. It rings those of the calendar it shows, and of the calendars that one brings in. Until now only Obsidian rang them, while it was open.

"Only when my phone isn't reminding me" now covers these reminders as well. The phone says which calendars' rules it rings, and Obsidian keeps quiet for those alone. Where the phone can't be sure that it has all of a calendar's reminders, both ring, so that none is lost: with an older server or an older Obsidian plugin, when the calendar's filter goes by today's date, a link or another note, when the filter or a rule goes by a formula, or when the calendar's Limit leaves notes out. A note that isn't synced, or that changed after the phone last fetched, rings in Obsidian too.
