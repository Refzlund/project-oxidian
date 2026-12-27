---
"@oxidian/plugin": patch
"@oxidian/sync-client": patch
---

What you and others type in an open note mostly stays there while another program keeps saving that note.

- A program reads a note and saves it whole a moment later, so its text lacks what was typed in between. Oxidian puts that back. When it happened twice in a row, some seconds of everybody's typing could still go, without a word.
- Now it stays in nearly all of these cases. It can still go when a program takes more than a second between reading and saving, adds its text exactly where you type, or adds the very same line each time, if that happens twice in a row while nobody types.
- The price: when a program takes out what was typed a moment ago, you may see that come back a few times within some seconds. What the program wrote for it may then be there more than once. Then the program gets its way.
- A line that such a program adds could come in twice when it saved again within a moment. That is rarer now.
