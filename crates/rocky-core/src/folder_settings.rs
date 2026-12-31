//! What the user chose for a folder (ADR-0043): `.rocky.json` in it. Reading is
//! lenient, as for the workspace settings; a change is made in the text, and
//! keeps the rest of the file as it was.

use std::collections::BTreeMap;
use std::fmt;

use serde::de::{self, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};

use crate::folder_items::{FolderItem, ItemsChange, clone_name, read_items};
use crate::json_edit::{Entries, with_entry};
use crate::settings::take;
use crate::text::text_of;
use crate::{Error, Result, VaultPath};

/// The name of the file in a folder.
pub(crate) const FOLDER_FILE: &str = ".rocky.json";

/// The settings of a folder that Rocky knows; the file can have more.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSettings {
    /// What the tree shows instead of its name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// As a note's `icon` property.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// The file name of the note in it that is its folder note.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<String>,
    /// Whether the tree starts with it open.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open: Option<bool>,
    /// What new notes in it, and in the folders inside it, start from, by
    /// document type.
    pub templates: BTreeMap<String, FolderTemplate>,
    /// The order of what is in it, with separators and links. What it does not
    /// name comes after it. [`FolderDetails::items`](crate::FolderDetails::items)
    /// has it with that.
    #[serde(skip)]
    pub items: Vec<FolderItem>,
}

/// What a new note starts from: `"/Templates/Meeting.typ"` in the file, or
/// `false`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FolderTemplate {
    /// Nothing, whatever a folder further out says.
    None,
    File(VaultPath),
}

impl Serialize for FolderTemplate {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::None => serializer.serialize_bool(false),
            Self::File(path) => serializer.collect_str(&format_args!("/{path}")),
        }
    }
}

impl<'de> Deserialize<'de> for FolderTemplate {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct TemplateVisitor;

        impl Visitor<'_> for TemplateVisitor {
            type Value = FolderTemplate;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a path from the vault's folder, or false")
            }

            fn visit_bool<E: de::Error>(self, value: bool) -> Result<FolderTemplate, E> {
                match value {
                    false => Ok(FolderTemplate::None),
                    true => Err(E::invalid_value(de::Unexpected::Bool(true), &self)),
                }
            }

            fn visit_str<E: de::Error>(self, value: &str) -> Result<FolderTemplate, E> {
                match VaultPath::new(value) {
                    Ok(path) if !path.is_root() => Ok(FolderTemplate::File(path)),
                    _ => Err(E::invalid_value(de::Unexpected::Str(value), &self)),
                }
            }
        }

        deserializer.deserialize_any(TemplateVisitor)
    }
}

/// What to change in a folder's settings. What is not there stays, and `null`
/// takes a choice back.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct FolderChanges {
    #[serde(deserialize_with = "given")]
    pub title: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub icon: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub index: Option<Option<String>>,
    #[serde(deserialize_with = "given")]
    pub open: Option<Option<bool>>,
    pub templates: BTreeMap<String, Option<FolderTemplate>>,
    pub items: Option<ItemsChange>,
}

/// Tells `null` from what is not there.
fn given<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

/// `text` without the space around it, unless that is all there is.
fn said(text: Option<String>) -> Option<String> {
    let text = text?.trim().to_owned();
    (!text.is_empty()).then_some(text)
}

impl FolderSettings {
    /// What the file holding `bytes` says; nothing when it is not valid.
    pub(crate) fn read(bytes: &[u8]) -> Self {
        let mut settings = Self::default();
        let text = text_of(bytes);
        let Ok(mut map) = serde_json::from_str::<Map<String, Value>>(&text) else {
            return settings;
        };
        if map.contains_key("items") {
            settings.items = read_items(&text);
        }
        let map = &mut map;
        take(map, "title", &mut settings.title);
        take(map, "icon", &mut settings.icon);
        take(map, "index", &mut settings.index);
        take(map, "open", &mut settings.open);
        let mut templates: Map<String, Value> = Map::new();
        take(map, "templates", &mut templates);
        // One that is wrong leaves the others as they are.
        settings.templates = templates
            .into_iter()
            .filter_map(|(of, value)| Some((of, serde_json::from_value(value).ok()?)))
            .collect();
        settings.title = said(settings.title);
        settings.icon = said(settings.icon);
        settings
    }

    /// What changes in the settings of `folder` now that what was at `from` is
    /// at `to`, or in the trash: they name it there. A folder note that left the
    /// folder is that no more. What went to the trash can come back, so only the
    /// order forgets it, and its clones. `inside` is the folder that `from`
    /// becomes the folder note of, and which stands for it then (ADR-0025).
    pub(crate) fn following(
        &self,
        folder: &VaultPath,
        from: &VaultPath,
        to: Option<&VaultPath>,
        inside: Option<&VaultPath>,
    ) -> FolderChanges {
        let mut changes = FolderChanges::default();
        let mut names = Vec::new();
        for item in &self.items {
            let Some(name) = item.name() else {
                continue;
            };
            let now = match item.clone_of() {
                // What goes to the trash along with the folder can come back so.
                Some(_) if to.is_none() && folder.starts_with(from) => continue,
                Some(target) if target.starts_with(from) => {
                    to.map(|to| self.clone_after(folder, &target, from, to, inside))
                }
                None if from.parent().as_ref() == Some(folder) && name == from.name() => {
                    to.and_then(|to| self.place_of(folder, to, inside))
                }
                _ => continue,
            };
            names.push((name.to_owned(), now));
        }
        if !names.is_empty() {
            changes.items = Some(ItemsChange::Entries(names));
        }
        let Some(to) = to else {
            return changes;
        };
        if let Some(index) = &self.index
            && folder.join(index).as_ref() == Ok(from)
        {
            let stays = to.parent().as_ref() == Some(folder);
            changes.index = Some(stays.then(|| to.name().to_owned()));
        }
        for (of, template) in &self.templates {
            if let FolderTemplate::File(path) = template
                && path.starts_with(from)
            {
                let template = FolderTemplate::File(moved(path, from, to));
                changes.templates.insert(of.clone(), Some(template));
            }
        }
        changes
    }

    /// The name in the order of `folder` of what was in it and is at `to` now.
    fn place_of(
        &self,
        folder: &VaultPath,
        to: &VaultPath,
        inside: Option<&VaultPath>,
    ) -> Option<String> {
        if to.parent().as_ref() == Some(folder) {
            return Some(to.name().to_owned());
        }
        let name = inside?.name();
        (!self.has_item(name)).then(|| name.to_owned())
    }

    /// The name in the order of `folder` of the clone of `target` once what was
    /// at `from` is at `to`. One whose home is then that folder is no clone.
    fn clone_after(
        &self,
        folder: &VaultPath,
        target: &VaultPath,
        from: &VaultPath,
        to: &VaultPath,
        inside: Option<&VaultPath>,
    ) -> String {
        let stands = inside.filter(|inside| {
            // A folder is not shown inside itself.
            target == from && !folder.starts_with(inside) && !self.has_item(&clone_name(inside))
        });
        let target = stands.cloned().unwrap_or_else(|| moved(target, from, to));
        let folder = match folder.starts_with(from) {
            true => moved(folder, from, to),
            false => folder.clone(),
        };
        match target.parent().as_ref() == Some(&folder) {
            true => target.name().to_owned(),
            false => clone_name(&target),
        }
    }

    fn has_item(&self, name: &str) -> bool {
        self.items.iter().any(|item| item.name() == Some(name))
    }
}

/// Where `path`, which is at `from` or in it, is once that is at `to`.
fn moved(path: &VaultPath, from: &VaultPath, to: &VaultPath) -> VaultPath {
    let rest = &path.as_str()[from.as_str().len()..];
    VaultPath::new(&format!("{to}{rest}")).unwrap_or_else(|_| path.clone())
}

/// Why `text` cannot be a folder's settings, if so.
pub(crate) fn problem_in(text: &str) -> Option<String> {
    let read = serde_json::from_str::<Entries>(text);
    read.err().map(|error| error.to_string())
}

impl FolderChanges {
    /// `text`, a folder's settings, with these changes. None when there is
    /// nothing left in it.
    pub(crate) fn apply(&self, text: &str) -> serde_json::Result<Option<String>> {
        let old = FolderSettings::read(text.as_bytes());
        let mut text = text.to_owned();
        let mut set = |key: &str, value: Option<Value>| {
            text = with_entry(&text, key, value.map(|value| value.to_string()).as_deref())?;
            Ok::<_, serde_json::Error>(())
        };
        let texts = [
            ("title", self.title.clone().map(said), &old.title),
            ("icon", self.icon.clone().map(said), &old.icon),
            ("index", self.index.clone(), &old.index),
        ];
        for (key, new, old) in texts {
            if let Some(new) = new.filter(|new| new != old) {
                set(key, new.map(Value::from))?;
            }
        }
        if let Some(open) = self.open.filter(|open| *open != old.open) {
            set("open", open.map(Value::from))?;
        }
        for (of, template) in &self.templates {
            if old.templates.get(of) == template.as_ref() {
                continue;
            }
            let value = template.as_ref().map(serde_json::to_string).transpose()?;
            text = with_template(&text, of, value.as_deref())?;
        }
        if let Some(items) = &self.items {
            text = items.apply(&text)?;
        }
        let is_empty = serde_json::from_str::<Entries>(&text)?.0.is_empty();
        Ok((!is_empty).then_some(text))
    }
}

/// `text` with `value` for the document type `of` in its `templates`.
fn with_template(text: &str, of: &str, value: Option<&str>) -> serde_json::Result<String> {
    const KEY: &str = "templates";
    let entries: Entries = serde_json::from_str(text)?;
    let known = entries.get(KEY).map(|raw| raw.get());
    // What is no object, or has nothing in it, is as good as nothing.
    let known = known.filter(|known| {
        serde_json::from_str::<Entries>(known).is_ok_and(|entries| !entries.0.is_empty())
    });
    let templates = match (known, value) {
        (Some(known), value) => Some(with_entry(known, of, value)?),
        (None, Some(value)) => {
            let of = serde_json::to_string(of)?;
            Some(format!("{{\n    {of}: {value}\n  }}"))
        }
        (None, None) => None,
    };
    let templates = templates.filter(|templates| {
        serde_json::from_str::<Entries>(templates).is_ok_and(|entries| !entries.0.is_empty())
    });
    with_entry(text, KEY, templates.as_deref())
}

/// The error of a folder's file that Rocky cannot change.
pub(crate) fn unreadable(path: &VaultPath, problem: &str) -> Error {
    Error::Storage(format!("\"{path}\" is not valid JSON: {problem}"))
}
