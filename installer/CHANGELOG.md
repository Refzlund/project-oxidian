# @oxidian/installer

## 0.2.2

### Patch Changes

- 9947a52: From this release on, the Windows setup program says on its first page when it is too old for the vault's server, and asks you to download it again from the page your link opens. You can still go on with it, and this doesn't use up your link.

## 0.2.1

### Patch Changes

- 309b154: The Windows setup program no longer closes by itself while you scroll through the list of what this device keeps. It could happen as soon as a note came into view.
- f2fbaa9: When the Windows setup program stops because of a fault of its own, it now usually says so in plain words, and where it left a short report. The report holds none of your file names, and no web address or key. You can run the same file again.
- cd5a206: The Windows setup program no longer stops when the server's list names something inside a file. It leaves that entry out.

## 0.2.0

### Minor Changes

- d696201: Setup's "What this device keeps" step now lists the vault's files under their folders, not only its folders, and each file can be kept on this computer, kept on demand or not kept, as a folder can. Someone adding a computer of their own is asked the same. A vault with more than 20,000 files, or a server that doesn't list files yet, shows folders only, as before. Downloading the vault before Obsidian opens is also much faster: notes come 500 at a time and are written several at once, and small attachments come many to a request.
