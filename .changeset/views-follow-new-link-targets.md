---
'@oxidian/server': patch
---

A calendar view or widget on the phone that goes by links, such as `Group == link("Family")`, now also changes when the note a link leads to is made, renamed, moved or deleted. Until now it stayed as it was until one of its own notes changed. It mostly takes up to a minute. Where a filter asks for a great many different notes, it can take ten minutes, or up to an hour if they aren't named in the notes it goes through. Views that were there before this update follow once the server has gone through them again, one every few seconds, which can take some minutes the first time.

A place given as a link, such as `Location: [[Work]]`, is also found as soon as the note Work is there, or gets that name as an alias. One whose name has a capital such as Å is now found too.
