//! Which calls to a vault that is only listed ([`Vault::open_listed`]) can be
//! answered, and which wait until its notes are read. Every shell that opens a
//! vault this way goes by it: the Web Worker and the Tauri app.
//!
//! [`Vault::open_listed`]: crate::Vault::open_listed

/// When a call gets its turn while the notes are still being read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Turn {
    /// At once: its answer does not depend on what the notes say. Only not
    /// before an earlier [`Turn::Changes`], as the file it is about may be the
    /// one that was renamed.
    Files,
    /// Once the notes are read. It leaves the vault's files alone, so later
    /// calls may go before it.
    Notes,
    /// Once the notes are read, and before every later call.
    Changes,
}

impl Turn {
    /// The turn of `call`, by its name in `@rocky/client`. One that is not
    /// known waits, and keeps the others waiting: that is never wrong.
    pub fn of(call: &str) -> Self {
        match call {
            "tree" | "readNote" | "readFile" | "openFile" | "showInExplorer" | "writeNote"
            | "writeFile" | "writeFileBytes" | "createNote" | "createFile" | "copyFile"
            | "createFromTemplate" | "checkFromTemplate" | "insertTemplate" | "newNoteTemplate"
            | "runTemplateScript" | "folderSettings" | "createFolder" | "readDictionary"
            | "addWord" | "removeWord" | "readSettings" | "hasSettings" | "listSnippets"
            | "listPlugins" | "readPluginFile" | "readLayout" | "writeLayout"
            | "readProperties" | "writeProperties" | "exportVault" | "recentVaults"
            | "removeRecentVault" | "lastVault" => Self::Files,
            "resolveLink" | "resolveParent" | "linkTarget" | "noteHeadings" | "listNotes"
            | "listProperties" | "propertyTypes" | "search" | "pendingText" | "contentHash"
            | "setText" | "clearText" | "backlinks" | "sheetBacklinks" | "unreadLinks"
            | "unreadable" | "usedBy" | "dependents" | "trashed" | "renameRewrites"
            | "moveRewrites" | "drawingConversion" => Self::Notes,
            _ => Self::Changes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Turn;

    #[test]
    fn a_call_that_the_notes_answer_waits_for_them() {
        for call in [
            "backlinks",
            "listNotes",
            "listProperties",
            "propertyTypes",
            "resolveLink",
            "search",
            "trashed",
        ] {
            assert_eq!(Turn::of(call), Turn::Notes, "{call}");
        }
        for call in ["tree", "readNote", "writeNote", "readLayout", "addWord"] {
            assert_eq!(Turn::of(call), Turn::Files, "{call}");
        }
    }

    #[test]
    fn one_that_rewrites_links_or_is_not_known_goes_before_the_later_ones() {
        for call in [
            "rename",
            "moveTo",
            "trash",
            "writeSettings",
            "setPropertyType",
            "setPropertyHidden",
            "changeFolderSettings",
            "addClone",
            "newCall",
        ] {
            assert_eq!(Turn::of(call), Turn::Changes, "{call}");
        }
    }
}
