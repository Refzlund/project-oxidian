# @oxidian/plugin

## 0.5.0

### Minor Changes

- 165abf6: A base can have `cssclasses`, as a note can, so a CSS snippet can style one base: at the top of the `.base` file for every view, or inside one view for only that view. They apply in the base's own tab, in `![[x.base]]` embeds and in `base` code blocks, and Obsidian keeps them when you change the base in its toolbar. Turn it off under Settings → Project Oxidian → Other plugins.

## 0.4.2

### Patch Changes

- 29b829c: The Bases toolbar now works on calendar views. Sort decides the order of events that start at the same time, and of all-day events on the same day. The properties picked under Properties show on an event's pop-up, one "name: value" line each, leaving out what the pop-up already shows. The Group button is gone while a calendar is the view, because a calendar can't show groups (Colour by does that job); it comes back when you switch to a table. Filter, Search and Limit work as before.
- c6669eb: A calendar view's Sort over a property that mixes yes/no values, numbers and text now orders those events the same way every time: yes/no first, then numbers, then text. Events with one kind of value sort as before. A Sort by a formula, or any property Bases reads as a number, now orders the numbers by size (2.25 before 2.5) rather than as text, and dates and durations by time.
- c717c76: The server reads a note's properties the way Obsidian 1.15.1 does, with the same YAML reader. A property holding a nested list or map (`meta:` with indented lines under it, `loc: {lat: 1}`), text over several lines, anchors and other YAML now read as in Obsidian; before, such a note was left out of every view on the phone. The frontmatter starts and ends where Obsidian finds it: `---` alone on the first line opens it, the first line starting with `---` closes it, and `...` doesn't. A note whose frontmatter isn't valid YAML (a property written twice, say) shows no properties, as in Obsidian, but still appears in views that don't ask about properties. A note with a property that is a markdown link with nothing between its brackets (`[x]()`) has nothing at all, as in Obsidian, whose reader gives up on it: no properties, and none of its tags or links, the body's included. Tags come from `tags` alone, as in Obsidian: not from `tag`, and a value with a space in it (`tags: a b`) gives no tag. A link in a property counts only when the whole value is one link.
  
  Sharing follows the same reading. A note whose frontmatter couldn't be read before was kept as it was; now it is shared by its properties and the sharing rules, as any other note, so one that says it is private is hidden, and one that was hidden only because it couldn't be read may open up, for a note already on the server only once you share it (below). A rule on tags stops matching a note whose tags came from `tag` or from a value with spaces. So a note written from now on with `--- ` (a space after the dashes) as its first line, `...` closing its frontmatter, or `tags: private work` is not private, as in Obsidian, which shows it no properties or tags. A note whose frontmatter isn't valid YAML, or that has nothing at all as above, keeps the access it had (a new one is shared with nobody), and opens up none of the pictures it embeds, as before.
  
  After the upgrade the server reads every note it already holds again, a few at a time, so notes left out of the phone's views before appear there without anyone editing them; no note's text is changed. Nobody made that change, so a note that turns out to be private is hidden from the others at once, and one that would now open up stays as strict as it was until you choose "Share as it is now" for it in the Sharing view (then it opens after the usual 30 seconds). That way a note the server kept private before the upgrade stays private, however it reads now: one written with `--- `, `...` or `tags: private work`, say, or one whose frontmatter it couldn't read and someone else edited. (A note kept on the server as a whole file, because it was too large to edit live when it was uploaded, is read again at its next upload.) A note that fails to be read again keeps what it had, is tried once more when the server next restarts, and after that waits for its next edit. A frontmatter too large or too tangled to read (over 64 KB, more than 200 anchors and aliases, nested over 256 deep, or an alias inside what it names) leaves its note out of views and shared with nobody new; before, the limit was 1 MB. The largest frontmatter in a real vault we measured was under 2 KB, and every edit to a note re-reads its frontmatter when the frontmatter itself changed, so the limit keeps typing in one quick; typing in the rest of the note no longer re-reads the frontmatter at all. Changing properties from the phone refuses an edit that would break the note's YAML or change a property it didn't name. A handwriting note's drawing goes after the frontmatter as Obsidian finds it, so it can no longer push a frontmatter (and its `private`) down. In Obsidian, the sharing rule preview, the placeholder kept of a note that is only on the server, and where a long note is cut into segments follow the same rules.
  
  Bases are read with the same YAML reader and limits, so a base and a note's frontmatter read alike: a large base (up to its 256 KB limit) takes about a second at most, where it could take most of a minute, a key written twice or more than 200 anchors and aliases are refused as in a note, YAML 1.1 types such as `!!timestamp` read as plain text, and a base with an alias inside what it names is kept without views instead of failing the whole upload it is part of.
- 48e0342: Oxidian now leaves a small note in each vault folder it syncs (`.oxidian/paired.json`, which never syncs) saying which server, vault and person it syncs it as, and removes it when the device unpairs or is removed. The phone app reads notes from a vault on the same phone only while that note names its own vault and person.
- 6665be1: Settings → Sync → Phone app no longer has "Folders the phone may see", and paired phones no longer have folder ticks. A phone may see whatever you may (sharing rules still apply) and downloads only what its calendar, widgets and chosen notes need. Pairing a phone with a server that hasn't been updated yet still works, but that server then shows the new phone only the Calendar folder until it is updated.

## 0.4.1

### Patch Changes

- 7945fb5: Calendar: the layout button stays in one place when you switch layouts, so a second click lands on it again.

## 0.4.0

### Minor Changes

- 8fc803a: A calendar in a base is now one view, **Calendar**, that switches between Day, Week, Month and Schedule from a button in its toolbar, keeping the date on screen. "Opens on" in the view's options sets the layout a new tab shows (Month by default), and each tab remembers the layout it was left on, across restarts. The old Month, Week and day, and Schedule views in every base are turned into Calendar views that open on the layout they were, keeping their names and options. Update Oxidian on every device together: an older Oxidian shows the new view as an unknown type.

## 0.3.1

### Patch Changes

- c85b389: A click on a `[[link]]` in a spreadsheet cell opens it again. Ctrl/Cmd-click, Ctrl/Cmd+Alt-click and a middle click open it in a new tab, a split or a window, as Obsidian does in notes.

## 0.3.0

### Minor Changes

- dcd56b3: A spreadsheet cell's maths is drawn as maths while it is typed, in the cell and in the formula bar, also beside text and in `=` formulas, and stays drawn when the caret leaves it.
