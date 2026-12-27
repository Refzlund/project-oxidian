/*
    ──────────────────────────────
         The folders, as a tree
    ──────────────────────────────
    What the folder question shows and remembers: the vault's folders at every depth (from the server's
    `/folders?nested=1`), and its files under them when the server listed every one (`&files=1`), which are open,
    which row is selected, and what this device keeps of each. Pure, so every rule is tested here; the window
    (window.rs) draws it and turns clicks and keys into calls.

    → KEY: it behaves as the plugin's Sharing view does (plugin/src/features/sync/sharing): the nearest
      choice wins (`settingFor`), a folder or file with no choice of its own follows its folder, and choosing what
      it would follow anyway drops its own choice (`withMode`), so only real exceptions are written.
    → KEY: only the person's own choices reach join.json (`choices`), parents before children: an untouched
      folder is kept, which is the plugin's default, and a subfolder's or file's choice under its folder's is kept.
    → NOTE: a folder whose parent isn't in the list is left out (the server always keeps parents, so only a
      broken list has one); leaving it out keeps it, the safe default. A file whose folder isn't listed (one the
      server's folder cap cut, `more`) is left out too: it follows the nearest folder that is.
*/

use crate::join_choices::{Folder, FolderChoice, Mode, VaultFile};

/** One row of the tree: a folder, or a file in one. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Node {
    /** Its path inside the vault, '/'-separated, exactly as the server sent it: what join.json names. */
    pub path: String,
    /** Its own name (the path's last part), as the server sent it; made safe where it is shown. */
    pub name: String,
    /** A folder: files in it at any depth that this person would get. A file: 1. */
    pub files: u64,
    /** Their size (notes not counted: the server knows none). */
    pub bytes: u64,
    /** 0 at the vault's top level. */
    pub depth: usize,
    pub parent: Option<usize>,
    /** One past its last descendant: the nodes are in display order, so a folder's subtree is `index + 1..end`. */
    pub end: usize,
    /** Subfolders of it were left out of the server's list; they follow its choice like any subfolder. */
    pub more: bool,
    /** A file, not a folder: it holds nothing. */
    pub file: bool,
}

impl Node {
    /** @description Whether it holds folders or files of its own (only then does it get an expander). */
    pub fn has_children(&self, index: usize) -> bool {
        self.end > index + 1
    }
}

/** The tree with what the person has done to it so far. */
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FolderTree {
    /** Every row in display order: each folder right before its subtree, its subfolders before its files, siblings in the server's order. */
    nodes: Vec<Node>,
    /** The person's own choice per node (None: it follows its folder, else is kept). */
    own: Vec<Option<Mode>>,
    /** Whether each node's contents are shown. */
    open: Vec<bool>,
    /** The selected node. */
    pub selected: usize,
    /** The first row on show, when there are more rows than fit. */
    pub scroll: usize,
}

/** A key the tree acts on itself (Enter and Space open the mode menu, which is the window's). */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Up,
    Down,
    /** Open a closed folder, else go to its first subfolder. */
    Right,
    /** Close an open folder, else go to its parent. */
    Left,
    Home,
    End,
    /** A page of rows up or down. */
    PageUp,
    PageDown,
}

/**
 * @description Whether setup offers `path` as a folder or file to choose for: '/'-separated parts, none empty,
 *   hidden (starting with '.') or holding a '\', at most 1024 UTF-16 units. Stricter than the plugin, whose
 *   `folderChoice` (`VaultPathSchema`) refuses only a hidden first part, empty, '.' and '..' parts and longer
 *   paths: the server hides hidden folders at any depth, and a `\` would be a second level on Windows.
 */
pub fn usable_path(path: &str) -> bool {
    path.encode_utf16().count() <= 1024 && path.split('/').all(|part| !part.is_empty() && !part.starts_with('.') && !part.contains('\\'))
}

/** One folder or file on its way into the tree. */
struct Entry<'a> {
    path: &'a str,
    files: u64,
    bytes: u64,
    more: bool,
    file: bool,
}

impl FolderTree {
    /** @description `with_files` with no files: a tree of folders only (as an older server's answer makes). */
    #[cfg(any(test, feature = "screenshots"))]
    pub fn new(folders: &[Folder]) -> FolderTree {
        FolderTree::with_files(folders, &[])
    }

    /**
     * @description The tree of `folders`, with `files` under their folders (after the subfolders), all closed, the
     *   first row selected, nothing chosen. Unusable paths, repeats (in any letter case, as the plugin matches
     *   paths; a folder wins over a file of the same name) and entries whose folder isn't listed are left out;
     *   siblings keep the order they came in.
     */
    pub fn with_files(folders: &[Folder], files: &[VaultFile]) -> FolderTree {
        let key = |path: &str| path.to_lowercase();
        let parent_of = |path: &str| path.rsplit_once('/').map(|(parent, _)| parent.to_string());

        let entries: Vec<Entry> = folders
            .iter()
            .map(|f| Entry { path: &f.path, files: f.files, bytes: f.bytes, more: f.more, file: false })
            .chain(files.iter().map(|f| Entry { path: &f.path, files: 1, bytes: f.size, more: false, file: true }))
            .collect();
        // Folders first, parents before children (by depth, stably), so an entry is taken only once its folder has
        // been; files after every folder, since none is a parent.
        let mut by_depth: Vec<(usize, &Entry)> = entries.iter().enumerate().filter(|(_, e)| usable_path(e.path)).collect();
        by_depth.sort_by_key(|(_, e)| (e.file, e.path.matches('/').count()));
        // Every path taken so far, and whether it is a folder: a file can't hold anything.
        let mut taken: std::collections::HashMap<String, bool> = std::collections::HashMap::new();
        let mut kept: Vec<(usize, &Entry)> = Vec::new();
        for (order, entry) in by_depth {
            let parent_known = parent_of(entry.path).is_none_or(|parent| taken.get(&key(&parent)) == Some(&true));
            if parent_known && !taken.contains_key(&key(entry.path)) {
                taken.insert(key(entry.path), !entry.file);
                kept.push((order, entry));
            }
        }
        // Back to the order they came in, which is the siblings' order (and puts every file after the folders).
        kept.sort_by_key(|(order, _)| *order);
        let kept: Vec<&Entry> = kept.into_iter().map(|(_, entry)| entry).collect();
        let at: std::collections::HashMap<String, usize> = kept.iter().enumerate().filter(|(_, e)| !e.file).map(|(i, e)| (key(e.path), i)).collect();

        let mut children: Vec<Vec<usize>> = vec![Vec::new(); kept.len()];
        let mut roots = Vec::new();
        for (index, entry) in kept.iter().enumerate() {
            match parent_of(entry.path) {
                Some(parent) => children[at[&key(&parent)]].push(index),
                None => roots.push(index),
            }
        }

        let mut nodes = Vec::with_capacity(kept.len());
        // Depth first: (kept index, depth, parent's display index), each folder's children pushed in reverse.
        let mut stack: Vec<(usize, usize, Option<usize>)> = roots.iter().rev().map(|&root| (root, 0, None)).collect();
        while let Some((index, depth, parent)) = stack.pop() {
            let entry = kept[index];
            let at = nodes.len();
            let name = entry.path.rsplit('/').next().unwrap_or(entry.path).to_string();
            nodes.push(Node { path: entry.path.to_string(), name, files: entry.files, bytes: entry.bytes, depth, parent, end: 0, more: entry.more, file: entry.file });
            stack.extend(children[index].iter().rev().map(|&child| (child, depth + 1, Some(at))));
        }
        // A subtree ends where the next node at its depth or shallower starts.
        for at in (0..nodes.len()).rev() {
            let next = at + 1;
            let mut end = next;
            while end < nodes.len() && nodes[end].depth > nodes[at].depth {
                end = nodes[end].end.max(end + 1);
            }
            nodes[at].end = end;
        }

        let count = nodes.len();
        FolderTree { nodes, own: vec![None; count], open: vec![false; count], selected: 0, scroll: 0 }
    }

    /** @description How many rows the tree holds, folders and files, at every depth. */
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    pub fn node(&self, index: usize) -> &Node {
        &self.nodes[index]
    }

    /** @description Whether `index`'s subfolders are shown. */
    pub fn is_open(&self, index: usize) -> bool {
        self.open[index]
    }

    /** @description The rows on show, top to bottom: every folder whose parents are all open. */
    pub fn rows(&self) -> Vec<usize> {
        let mut rows = Vec::new();
        let mut at = 0;
        while at < self.nodes.len() {
            rows.push(at);
            at = if self.open[at] { at + 1 } else { self.nodes[at].end };
        }
        rows
    }

    /** @description The node whose choice decides `index`'s mode: its own, its nearest parent's, or None (kept by default). */
    pub fn source(&self, index: usize) -> Option<usize> {
        let mut at = Some(index);
        while let Some(node) = at {
            if self.own[node].is_some() {
                return Some(node);
            }
            at = self.nodes[node].parent;
        }
        None
    }

    /** @description What this device keeps of `index`: its own choice, else its nearest parent's, else Keep. */
    pub fn mode(&self, index: usize) -> Mode {
        self.source(index).and_then(|node| self.own[node]).unwrap_or(Mode::Keep)
    }

    /** @description The person's own choice for `index`, if they made one. */
    #[cfg(test)]
    pub fn own(&self, index: usize) -> Option<Mode> {
        self.own[index]
    }

    /**
     * @description Chooses `mode` for `index`, as the plugin's `withMode` does: its own choice is replaced, and
     *   dropped when `mode` is what it would follow anyway. Its subfolders' own choices stay.
     */
    pub fn choose(&mut self, index: usize, mode: Mode) {
        self.own[index] = None;
        if self.mode(index) != mode {
            self.own[index] = Some(mode);
        }
    }

    /** @description Whether some folder is on demand on this device (then the quiet period is asked). */
    pub fn any_on_demand(&self) -> bool {
        self.own.contains(&Some(Mode::Demand))
    }

    /** @description The person's own choices, parents before children: what join.json's `folders` gets. */
    pub fn choices(&self) -> Vec<FolderChoice> {
        self.nodes.iter().zip(&self.own).filter_map(|(node, own)| own.map(|mode| FolderChoice { path: node.path.clone(), mode })).collect()
    }

    /**
     * @description Shows or hides `index`'s subfolders. Hiding them moves the selection up to `index` when it
     *   was inside.
     */
    pub fn set_open(&mut self, index: usize, open: bool) {
        if !self.nodes[index].has_children(index) {
            return;
        }
        self.open[index] = open;
        if !open && (index + 1..self.nodes[index].end).contains(&self.selected) {
            self.selected = index;
        }
    }

    /**
     * @description Acts on a key: moves the selection, or opens or closes the selected folder.
     * @param page - the rows that fit at once (PageUp / PageDown move by one less, keeping one row in view)
     * @returns whether anything changed
     */
    pub fn key(&mut self, key: Key, page: usize) -> bool {
        let rows = self.rows();
        let Some(row) = rows.iter().position(|&r| r == self.selected) else { return false };
        let before = (self.selected, self.open.clone());
        let step = page.saturating_sub(1).max(1);
        let node = &self.nodes[self.selected];
        match key {
            Key::Up => self.selected = rows[row.saturating_sub(1)],
            Key::Down => self.selected = rows[(row + 1).min(rows.len() - 1)],
            Key::Home => self.selected = rows[0],
            Key::End => self.selected = rows[rows.len() - 1],
            Key::PageUp => self.selected = rows[row.saturating_sub(step)],
            Key::PageDown => self.selected = rows[(row + step).min(rows.len() - 1)],
            Key::Right if node.has_children(self.selected) && !self.open[self.selected] => self.set_open(self.selected, true),
            Key::Right if node.has_children(self.selected) => self.selected += 1,
            Key::Right => {}
            Key::Left if self.open[self.selected] => self.set_open(self.selected, false),
            Key::Left => self.selected = node.parent.unwrap_or(self.selected),
        }
        (self.selected, self.open.clone()) != before
    }

    /**
     * @description Scrolls so the selected row is on show, and never past the last row.
     * @param page - the rows that fit at once
     */
    pub fn scroll_to_selected(&mut self, page: usize) {
        let rows = self.rows();
        let row = rows.iter().position(|&r| r == self.selected).unwrap_or(0);
        if row < self.scroll {
            self.scroll = row;
        } else if page > 0 && row >= self.scroll + page {
            self.scroll = row + 1 - page;
        }
        self.scroll_by(0, page);
    }

    /** @description Scrolls by `rows` (up when negative), held between the first row and the last page. */
    pub fn scroll_by(&mut self, rows: isize, page: usize) {
        let most = self.rows().len().saturating_sub(page);
        self.scroll = self.scroll.saturating_add_signed(rows).min(most);
    }

    /**
     * @description What a screen reader says for `index`: its name and where it is, what this device keeps of it
     *   and why, and whether its subfolders are shown.
     * @example "2024 in Notes: Don't keep on this device, follows Notes. Has subfolders, closed."
     * @example "File plan.md in Notes: On demand on this device."
     */
    pub fn describe(&self, index: usize) -> String {
        let node = &self.nodes[index];
        let name = crate::join_server::label(&node.name, "?");
        let name = if node.file { format!("File {name}") } else { name };
        let place = match node.parent {
            Some(parent) => format!("{name} in {}", crate::join_server::label(&self.nodes[parent].path, "?")),
            None => name,
        };
        let why = match self.source(index) {
            Some(source) if source != index => format!(", follows {}", crate::join_server::label(&self.nodes[source].path, "?")),
            _ => String::new(),
        };
        // A folder's subfolders come before its files, so its first child says whether it has any.
        let holds = if self.nodes.get(index + 1).is_some_and(|child| !child.file) { "subfolders" } else { "files" };
        let below = match (node.has_children(index), self.open[index]) {
            (false, _) => String::new(),
            (true, true) => format!(" Has {holds}, open."),
            (true, false) => format!(" Has {holds}, closed."),
        };
        let unlisted = if node.more { " More folders inside follow it." } else { "" };
        format!("{place}: {}{why}.{below}{unlisted}", self.mode(index).title())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(path: &str) -> Folder {
        Folder { path: path.into(), files: 1, bytes: 0, more: false }
    }

    /** Notes (2024 (Jan), 2023), Archive, Photos (Trips): three levels deep. */
    fn sample() -> FolderTree {
        FolderTree::new(&["Notes", "Notes/2024", "Notes/2024/Jan", "Notes/2023", "Archive", "Photos", "Photos/Trips"].map(folder))
    }

    fn paths(tree: &FolderTree, rows: &[usize]) -> Vec<String> {
        rows.iter().map(|&r| tree.node(r).path.clone()).collect()
    }

    /// A list that contradicts itself (a file inside what it says is a file) loses that entry, and setup goes on.
    #[test]
    fn a_file_said_to_be_in_a_file_is_left_out() {
        let file = |path: &str| VaultFile { path: path.into(), size: 0 };
        let tree = FolderTree::with_files(&[folder("Notes")], &[file("plan"), file("Plan/x.md"), file("Notes/a.md")]);
        assert_eq!(paths(&tree, &(0..tree.len()).collect::<Vec<_>>()), ["Notes", "Notes/a.md", "plan"]);
    }

    #[test]
    fn the_flat_list_becomes_a_tree_with_each_parent_before_its_subtree() {
        let tree = sample();
        assert_eq!(paths(&tree, &(0..tree.len()).collect::<Vec<_>>()), ["Notes", "Notes/2024", "Notes/2024/Jan", "Notes/2023", "Archive", "Photos", "Photos/Trips"]);
        assert_eq!(tree.node(2).name, "Jan");
        assert_eq!((tree.node(2).depth, tree.node(2).parent), (2, Some(1)));
        assert_eq!(tree.node(0).end, 4, "Notes' subtree is 2024, Jan and 2023");
        assert!(tree.node(1).has_children(1) && !tree.node(2).has_children(2) && !tree.node(4).has_children(4));
        assert_eq!(paths(&tree, &tree.rows()), ["Notes", "Archive", "Photos"], "everything starts closed");

        // Any order in, the same tree out; siblings keep the order they came in.
        let shuffled = FolderTree::new(&["Notes/2024/Jan", "Photos/Trips", "Notes", "Notes/2024", "Archive", "Notes/2023", "Photos"].map(folder));
        assert_eq!(paths(&shuffled, &(0..shuffled.len()).collect::<Vec<_>>()), ["Notes", "Notes/2024", "Notes/2024/Jan", "Notes/2023", "Archive", "Photos", "Photos/Trips"]);
    }

    fn file(path: &str, size: u64) -> VaultFile {
        VaultFile { path: path.into(), size }
    }

    #[test]
    fn files_sit_under_their_folders_after_the_subfolders_and_follow_them() {
        let files = [
            file("Notes/2024/Jan/plan.md", 0),
            file("Notes/a.md", 0),
            file("top.md", 0),
            file("Photos/Trips/beach.jpg", 3_000),
            file("Gone/x.md", 0),
            file("Notes/.hidden.md", 0),
            file("archive", 5),
            file("notes/A.md", 0),
        ];
        let mut tree = FolderTree::with_files(&["Notes", "Notes/2024", "Notes/2024/Jan", "Notes/2023", "Archive", "Photos", "Photos/Trips"].map(folder), &files);
        assert_eq!(
            paths(&tree, &(0..tree.len()).collect::<Vec<_>>()),
            ["Notes", "Notes/2024", "Notes/2024/Jan", "Notes/2024/Jan/plan.md", "Notes/2023", "Notes/a.md", "Archive", "Photos", "Photos/Trips", "Photos/Trips/beach.jpg", "top.md"],
            "subfolders before files; an unlisted folder's file, a hidden one, a folder's namesake and a case repeat left out"
        );
        let at = |tree: &FolderTree, path: &str| (0..tree.len()).find(|&i| tree.node(i).path == path).unwrap();
        let (plan, a, beach, top) = (at(&tree, "Notes/2024/Jan/plan.md"), at(&tree, "Notes/a.md"), at(&tree, "Photos/Trips/beach.jpg"), at(&tree, "top.md"));
        assert!(tree.node(plan).file && !tree.node(plan).has_children(plan) && !tree.node(0).file);
        assert_eq!((tree.node(beach).bytes, tree.node(beach).depth, tree.node(top).depth), (3_000, 2, 0));
        assert_eq!(paths(&tree, &tree.rows()), ["Notes", "Archive", "Photos", "top.md"], "everything starts closed; a top-level file is a row of its own");

        // Modes: a file follows its nearest folder, its own choice wins, and repeating its folder's writes nothing.
        tree.choose(0, Mode::Skip);
        assert_eq!((tree.mode(a), tree.source(a)), (Mode::Skip, Some(0)));
        tree.choose(a, Mode::Skip);
        assert_eq!(tree.own(a), None, "the same as Notes: no exception");
        tree.choose(plan, Mode::Keep);
        tree.choose(beach, Mode::Demand);
        tree.choose(top, Mode::Skip);
        let written: Vec<(String, Mode)> = tree.choices().into_iter().map(|c| (c.path, c.mode)).collect();
        assert_eq!(
            written,
            [("Notes".into(), Mode::Skip), ("Notes/2024/Jan/plan.md".into(), Mode::Keep), ("Photos/Trips/beach.jpg".into(), Mode::Demand), ("top.md".into(), Mode::Skip)],
            "files' choices in display order, after their folders'"
        );
        assert!(tree.any_on_demand(), "a file on demand asks for the quiet period");

        // A folder holding only files opens onto them, and a screen reader hears which is which.
        let jan = at(&tree, "Notes/2024/Jan");
        assert_eq!(tree.describe(jan), "Jan in Notes/2024: Don't keep on this device, follows Notes. Has files, closed.");
        assert_eq!(tree.describe(plan), "File plan.md in Notes/2024/Jan: Keep on this device.");
        assert_eq!(tree.describe(a), "File a.md in Notes: Don't keep on this device, follows Notes.");
        assert_eq!(tree.describe(0), "Notes: Don't keep on this device. Has subfolders, closed.");
    }

    #[test]
    fn the_keys_walk_into_files_as_into_subfolders() {
        let mut tree = FolderTree::with_files(&[folder("Notes")], &[file("Notes/a.md", 0), file("Notes/b.md", 0), file("z.md", 0)]);
        assert!(tree.key(Key::Right, 5) && tree.is_open(0), "a folder of files opens");
        assert!(tree.key(Key::Right, 5) && tree.selected == 1, "and Right goes to its first file");
        assert!(!tree.key(Key::Right, 5), "a file opens onto nothing");
        assert!(tree.key(Key::End, 5) && tree.selected == 3);
        assert!(tree.key(Key::Up, 5) && tree.key(Key::Left, 5) && tree.selected == 0, "Left from a file goes to its folder");
    }

    #[test]
    fn an_older_servers_top_level_list_is_a_tree_of_one_level() {
        let tree = FolderTree::new(&["Archive", "Notes"].map(folder));
        assert_eq!(paths(&tree, &tree.rows()), ["Archive", "Notes"]);
        assert!(!tree.node(0).has_children(0));
    }

    #[test]
    fn what_the_plugin_would_refuse_and_orphans_and_repeats_are_left_out() {
        let tree = FolderTree::new(&["Notes", "notes", ".obsidian", "Notes/.trash", "a\\b", "Notes//x", "", "Gone/Child", "Notes/Ok"].map(folder));
        assert_eq!(paths(&tree, &(0..tree.len()).collect::<Vec<_>>()), ["Notes", "Notes/Ok"]);
        assert!(!usable_path(&"x".repeat(1025)) && usable_path(&"x".repeat(1024)));
        assert!(usable_path(&"\u{1F600}".repeat(512)) && !usable_path(&"\u{1F600}".repeat(513)), "counted in UTF-16 units, as the plugin counts");
    }

    #[test]
    fn a_folder_follows_its_nearest_choice_and_the_nearest_wins() {
        let mut tree = sample();
        assert!((0..tree.len()).all(|i| tree.mode(i) == Mode::Keep), "untouched: kept");
        tree.choose(0, Mode::Skip);
        assert_eq!((tree.mode(2), tree.own(2), tree.source(2)), (Mode::Skip, None, Some(0)), "Jan follows Notes");
        tree.choose(1, Mode::Demand);
        assert_eq!((tree.mode(1), tree.mode(2), tree.mode(3)), (Mode::Demand, Mode::Demand, Mode::Skip), "2024 and Jan on demand; 2023 still follows Notes");
        tree.choose(0, Mode::Keep);
        assert_eq!((tree.own(0), tree.mode(3), tree.mode(2)), (None, Mode::Keep, Mode::Demand), "back to the default: no own choice; 2024's stays");
        assert_eq!(tree.mode(4), Mode::Keep, "a sibling is never touched");
    }

    #[test]
    fn choosing_what_a_folder_follows_anyway_drops_its_own_choice() {
        let mut tree = sample();
        tree.choose(0, Mode::Skip);
        tree.choose(1, Mode::Skip);
        assert_eq!(tree.own(1), None, "the same as Notes: no exception to write");
        tree.choose(1, Mode::Keep);
        assert_eq!(tree.own(1), Some(Mode::Keep), "unlike Notes: an exception");
        tree.choose(4, Mode::Keep);
        assert_eq!(tree.own(4), None, "Keep on an untouched top-level folder writes nothing");
    }

    #[test]
    fn only_the_persons_own_choices_are_written_parents_first() {
        let mut tree = sample();
        assert!(tree.choices().is_empty() && !tree.any_on_demand());
        tree.choose(2, Mode::Keep);
        tree.choose(0, Mode::Skip);
        tree.choose(2, Mode::Keep);
        tree.choose(5, Mode::Demand);
        let written: Vec<(String, Mode)> = tree.choices().into_iter().map(|c| (c.path, c.mode)).collect();
        assert_eq!(written, [("Notes".into(), Mode::Skip), ("Notes/2024/Jan".into(), Mode::Keep), ("Photos".into(), Mode::Demand)]);
        assert!(tree.any_on_demand());
        tree.choose(5, Mode::Keep);
        assert!(!tree.any_on_demand(), "nothing on demand: no quiet period");
    }

    #[test]
    fn folders_open_and_close_and_closing_takes_the_selection_up() {
        let mut tree = sample();
        tree.set_open(0, true);
        tree.set_open(1, true);
        assert_eq!(paths(&tree, &tree.rows()), ["Notes", "Notes/2024", "Notes/2024/Jan", "Notes/2023", "Archive", "Photos"]);
        tree.selected = 2;
        tree.set_open(0, false);
        assert_eq!((tree.selected, paths(&tree, &tree.rows())), (0, vec!["Notes".into(), "Archive".into(), "Photos".into()]));
        tree.set_open(0, true);
        assert_eq!(tree.rows().len(), 6, "2024 stayed open inside it");
        tree.set_open(4, true);
        assert!(!tree.is_open(4), "a folder with no subfolders has nothing to open");
    }

    #[test]
    fn the_keys_move_open_and_close_as_in_a_tree() {
        let mut tree = sample();
        assert!(tree.key(Key::Down, 5));
        assert_eq!(tree.selected, 4, "Archive: Notes' subfolders are hidden");
        assert!(tree.key(Key::Up, 5) && tree.selected == 0);
        assert!(!tree.key(Key::Up, 5), "the first row stays");
        assert!(tree.key(Key::Right, 5) && tree.is_open(0) && tree.selected == 0, "Right opens");
        assert!(tree.key(Key::Right, 5) && tree.selected == 1, "Right again goes in");
        assert!(tree.key(Key::Right, 5) && tree.is_open(1));
        assert!(tree.key(Key::Down, 5) && tree.selected == 2);
        assert!(!tree.key(Key::Right, 5), "Jan has no subfolders");
        assert!(tree.key(Key::Left, 5) && tree.selected == 1, "Left from a closed folder goes to its parent");
        assert!(tree.key(Key::Left, 5) && !tree.is_open(1) && tree.selected == 1, "Left closes an open one");
        assert!(tree.key(Key::End, 5) && tree.selected == 5);
        assert!(tree.key(Key::Home, 5) && tree.selected == 0);
        assert!(tree.key(Key::PageDown, 3) && tree.selected == 3, "a page less one: from Notes past 2024 to 2023");
        assert!(tree.key(Key::PageUp, 3) && tree.selected == 0);
        assert!(tree.key(Key::Left, 5) && !tree.is_open(0), "Left closes Notes");
        assert!(!tree.key(Key::Left, 5), "a top-level closed folder has no parent to go to");
    }

    #[test]
    fn the_selection_stays_on_show_and_scrolling_stops_at_the_last_page() {
        let names: Vec<String> = (0..20).map(|i| format!("F{i:02}")).collect();
        let mut tree = FolderTree::new(&names.iter().map(|n| folder(n)).collect::<Vec<_>>());
        tree.selected = 12;
        tree.scroll_to_selected(5);
        assert_eq!(tree.scroll, 8, "the selected row is the last on show");
        tree.selected = 3;
        tree.scroll_to_selected(5);
        assert_eq!(tree.scroll, 3);
        tree.scroll_by(100, 5);
        assert_eq!(tree.scroll, 15, "never past the last page");
        tree.scroll_by(-100, 5);
        assert_eq!(tree.scroll, 0);
        tree.scroll_by(3, 30);
        assert_eq!(tree.scroll, 0, "everything fits: nothing to scroll");
    }

    #[test]
    fn a_screen_reader_hears_the_name_place_mode_and_why() {
        let mut tree = sample();
        tree.choose(0, Mode::Skip);
        assert_eq!(tree.describe(0), "Notes: Don't keep on this device. Has subfolders, closed.");
        tree.set_open(0, true);
        assert_eq!(tree.describe(0), "Notes: Don't keep on this device. Has subfolders, open.");
        assert_eq!(tree.describe(2), "Jan in Notes/2024: Don't keep on this device, follows Notes.");
        assert_eq!(tree.describe(4), "Archive: Keep on this device.");
        let cut = FolderTree::new(&[Folder { more: true, ..folder("Big") }]);
        assert_eq!(cut.describe(0), "Big: Keep on this device. More folders inside follow it.");
        let hostile = FolderTree::new(&[folder("a\u{202E}b\nc")]);
        assert_eq!(hostile.describe(0), "ab c: Keep on this device.", "made safe like every name from the server");
    }
}
