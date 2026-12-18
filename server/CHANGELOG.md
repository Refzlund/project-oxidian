# @oxidian/server

## 0.1.35

### Patch Changes

- b320a63: The server reads Obsidian bases (`.base` files), so the companion app can follow a base's calendar views: a subscription can ask for every base's filters and views, and can follow a view's filter as Obsidian reads it (`lenient`), saying which parts it had to skip. Bases stored before this release are read the next time the app asks for a subscription's answer. Filters now understand `file.fullname`, read a file field's name in any letter case, and refuse one the server can't read when the filter is given, instead of failing while it runs.

## 0.1.34

### Patch Changes

- 1a936dd: The calendar engine reads `Deadline` (the lead-up before an entry's start) and `Done`, so calendars the server serves carry deadlines to the phone.
