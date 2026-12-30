---
'@oxidian/sync-client': patch
'@oxidian/plugin': patch
---

When you have missing files brought back and the server fails over some of them, a plugin, Oxidian too, is put in place only once its main.js and manifest.json are both here. Until now the rest of it went in at once, and without them the plugin couldn't start. If only its styles.css is missing, the plugin runs without it until it comes. As long as Oxidian's own files can't come from your vault, an update of Oxidian goes in all the same, and no Reload goes ahead without them.
