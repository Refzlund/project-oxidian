---
"@oxidian/app": patch
---

A calendar view now says, in one line, how many of its notes the server couldn't read yet ("3 notes couldn't be read yet; the phone may show more."), instead of a line for each property of those notes. A handwriting or Note widget note whose text couldn't be fetched because of a server error or a refusal is now tried again after a while (from 15 minutes, up to once a day), instead of staying blank until the note changes. "Write on calendar" checks a moved selection against the days it can't write on before changing anything.
