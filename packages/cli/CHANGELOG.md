# @oxidian/cli

## 0.2.1

### Patch Changes

- Updated dependencies [f4037a8]
  - @oxidian/sync-client@0.2.1

## 0.2.0

### Minor Changes

- 004fec4: AI access: the program an agent runs tells your server which chat it works for, so you can see what each chat made. Where several work in one folder on one computer, you see which few it can have been. Claude Code, Codex, GitHub Copilot CLI and OpenCode say it by themselves; any other agent can with `--chat`. Opening a lane now answers where its files are, and the program's messages no longer speak of an end or a limit your access doesn't have.

### Patch Changes

- 004fec4: The program an agent runs: a file that was deleted in the vault, and that the agent moved twice in the same moment, is recognised at its last place too. It was held back there as a new file until somebody looked at it.
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
- Updated dependencies [004fec4]
  - @oxidian/sync-client@0.2.0
  - @oxidian/protocol@0.2.0
  - @oxidian/access@0.1.5
  - @oxidian/content@0.1.5
  - @oxidian/paths@0.1.5

## 0.1.2

### Patch Changes

- 8daca1c: AI agents: steadier where their work and people's meet.
  
  - What you delete, move or close stays that way on an agent's computer too, also after its program was interrupted.
  - What you write in a file an agent has just made is kept.
  - What an agent deletes soon after it reached its computer, or after somebody moved it there, stays deleted. Before, it could come back for everyone.
  - A file that somebody changed or renamed before the agent's deletion got through still comes back. If it was renamed, it has its new name, and the agent is told so.

## 0.1.1

### Patch Changes

- 8fa5439: AI agents: `oxidian`, the program an agent runs. It lists what is in the vault, downloads only the folders it's asked for, keeps them in step as ordinary files, and says for certain when everything it made is on the server. Logins, half-written files and build output stay out of the vault, and deleting many files at once has to be confirmed. The engine can leave files alone, hold back what may not go up, and keep a folder's files exact.
- Updated dependencies [8fa5439]
  - @oxidian/sync-client@0.1.11
  - @oxidian/protocol@0.1.4
  - @oxidian/paths@0.1.4
  - @oxidian/access@0.1.4
  - @oxidian/content@0.1.4
