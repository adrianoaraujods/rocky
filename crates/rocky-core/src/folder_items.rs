//! The order of what is in a folder, with separators and links between it: the
//! `items` of its settings (ADR-0043).

use std::collections::{HashMap, HashSet, VecDeque};

use serde::de::{self, Deserializer};
use serde::ser::{SerializeStruct as _, Serializer};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;

use crate::json_edit::{
    Entries, Margins, elements, with_added, with_element, with_elements, with_entry,
};
use crate::{NodeKind, VaultPath};

/// One of the `items` of a folder.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum FolderItem {
    /// A file or folder in it: its name, or an object for one with settings.
    /// A path from the vault's folder, with a slash before it, is a clone: what
    /// is there is shown here too.
    Entry {
        name: String,
        /// The title or alias the tree shows for a note, for as long as the note
        /// has it.
        show_as: Option<String>,
        /// Whether what is in a folder is listed in its place.
        inline: bool,
    },
    /// A line with a label, which can be empty.
    Separator { label: String },
    /// A page on the web, by its `http:` or `https:` address.
    Link {
        url: String,
        title: Option<String>,
        icon: Option<String>,
    },
    /// What Rocky does not understand, as it is in the file. It is kept.
    Other(String),
}

/// Whether `url` can be the address of a link.
fn is_web(url: &str) -> bool {
    let after = |scheme: &str| {
        let start = url.get(..scheme.len())?;
        start
            .eq_ignore_ascii_case(scheme)
            .then(|| &url[scheme.len()..])
    };
    let rest = after("https://").or_else(|| after("http://"));
    rest.is_some_and(|rest| !rest.is_empty() && !rest.contains(char::is_whitespace))
}

/// Whether `name` is that of something directly in a folder.
fn is_name(name: &str) -> bool {
    !name.contains('/') && VaultPath::new(name).is_ok_and(|path| path.as_str() == name)
}

/// Whether `name` can be that of an entry: a name or the path of a clone.
fn is_entry(name: &str) -> bool {
    is_name(name) || clone_target(name).is_some()
}

/// What the entry `name` is a clone of, if it is one.
fn clone_target(name: &str) -> Option<VaultPath> {
    name.starts_with('/').then_some(())?;
    VaultPath::new(name).ok().filter(|path| !path.is_root())
}

/// The name of the entry that is a clone of what is at `path`.
pub(crate) fn clone_name(path: &VaultPath) -> String {
    format!("/{path}")
}

impl FolderItem {
    /// The file or folder `name`, without settings.
    pub(crate) fn named(name: &str) -> Self {
        Self::Entry {
            name: name.to_owned(),
            show_as: None,
            inline: false,
        }
    }

    /// The name of a file or folder, or the path of a clone, after a slash.
    pub(crate) fn name(&self) -> Option<&str> {
        match self {
            Self::Entry { name, .. } => Some(name),
            _ => None,
        }
    }

    /// What it is a clone of, if it is one.
    pub(crate) fn clone_of(&self) -> Option<VaultPath> {
        self.name().and_then(clone_target)
    }

    /// Whether the tree shows it by another name than its own.
    pub(crate) fn is_shown_as(&self) -> bool {
        matches!(
            self,
            Self::Entry {
                show_as: Some(_),
                ..
            }
        )
    }

    /// Whether it is no more than a place in the order.
    fn is_plain(&self) -> bool {
        matches!(
            self,
            Self::Entry {
                show_as: None,
                inline: false,
                ..
            }
        )
    }

    /// What `value` says; `None` when that is nothing Rocky knows.
    fn understood(value: &Value) -> Option<Self> {
        if let Value::String(name) = value {
            return is_entry(name).then(|| Self::named(name));
        }
        let object = value.as_object()?;
        let text = |key: &str| {
            let text = object.get(key)?.as_str()?.trim();
            (!text.is_empty()).then(|| text.to_owned())
        };
        if let Some(name) = object.get("path") {
            return Some(Self::Entry {
                name: name.as_str().filter(|name| is_entry(name))?.to_owned(),
                show_as: text("showAs"),
                inline: object.get("inline") == Some(&Value::Bool(true)),
            });
        }
        if let Some(label) = object.get("separator") {
            return (label.is_string() || label.is_null()).then(|| Self::Separator {
                label: text("separator").unwrap_or_default(),
            });
        }
        let url = text("link").filter(|url| is_web(url))?;
        Some(Self::Link {
            url,
            title: text("title"),
            icon: text("icon"),
        })
    }

    fn read(raw: &RawValue) -> Self {
        serde_json::from_str(raw.get())
            .ok()
            .and_then(|value| Self::understood(&value))
            .unwrap_or_else(|| Self::Other(raw.get().to_owned()))
    }

    /// It as JSON for the file, where it is not there yet.
    fn json(&self) -> String {
        let quoted = |text: &str| Value::from(text).to_string();
        let mut fields = Vec::new();
        match self {
            Self::Other(text) => return text.clone(),
            Self::Entry { name, .. } if self.is_plain() => return quoted(name),
            Self::Entry {
                name,
                show_as,
                inline,
            } => {
                fields.push(("path", quoted(name)));
                fields.extend(show_as.iter().map(|name| ("showAs", quoted(name))));
                fields.extend(inline.then(|| ("inline", "true".to_owned())));
            }
            Self::Separator { label } => fields.push(("separator", quoted(label))),
            Self::Link { url, title, icon } => {
                fields.push(("link", quoted(url)));
                fields.extend(title.iter().map(|title| ("title", quoted(title))));
                fields.extend(icon.iter().map(|icon| ("icon", quoted(icon))));
            }
        }
        let fields: Vec<String> = fields
            .into_iter()
            .map(|(key, value)| format!("\"{key}\": {value}"))
            .collect();
        format!("{{ {} }}", fields.join(", "))
    }

    /// It in the place of `old`, which is for the same entry: what else that
    /// says stays.
    fn json_over(&self, old: &str) -> serde_json::Result<String> {
        let Self::Entry {
            name,
            show_as,
            inline,
        } = self
        else {
            return Ok(self.json());
        };
        if !old.starts_with('{') {
            return Ok(self.json());
        }
        let was: Value = serde_json::from_str(old)?;
        let mut text = old.to_owned();
        let quoted = Value::from(name.as_str());
        if was.get("path") != Some(&quoted) {
            text = with_entry(&text, "path", Some(&quoted.to_string()))?;
        }
        let was = Self::understood(&was);
        let (was_as, was_inline) = match &was {
            Some(Self::Entry {
                show_as, inline, ..
            }) => (show_as.as_ref(), *inline),
            _ => (None, false),
        };
        if was_as != show_as.as_ref() {
            let show_as = show_as.as_deref().map(|name| Value::from(name).to_string());
            text = with_entry(&text, "showAs", show_as.as_deref())?;
        }
        if was_inline != *inline {
            text = with_entry(&text, "inline", inline.then_some("true"))?;
        }
        let is_only_a_name = serde_json::from_str::<Entries>(&text)?.0.len() == 1;
        Ok(match is_only_a_name {
            true => quoted.to_string(),
            false => text,
        })
    }
}

/// As in the file, but that `other` holds the text of what is not understood.
impl Serialize for FolderItem {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_struct("FolderItem", 3)?;
        self.serialize_fields::<S>(&mut map)?;
        map.end()
    }
}

impl FolderItem {
    pub(crate) fn serialize_fields<S: Serializer>(
        &self,
        map: &mut S::SerializeStruct,
    ) -> Result<(), S::Error> {
        match self {
            Self::Entry {
                name,
                show_as,
                inline,
            } => {
                map.serialize_field("path", name)?;
                if let Some(show_as) = show_as {
                    map.serialize_field("showAs", show_as)?;
                }
                if *inline {
                    map.serialize_field("inline", inline)?;
                }
            }
            Self::Separator { label } => map.serialize_field("separator", label)?,
            Self::Link { url, title, icon } => {
                map.serialize_field("link", url)?;
                if let Some(title) = title {
                    map.serialize_field("title", title)?;
                }
                if let Some(icon) = icon {
                    map.serialize_field("icon", icon)?;
                }
            }
            Self::Other(text) => map.serialize_field("other", text)?,
        }
        Ok(())
    }
}

impl<'de> Deserialize<'de> for FolderItem {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        if let Some(Value::String(text)) = value.get("other") {
            return Ok(Self::Other(text.clone()));
        }
        Self::understood(&value)
            .ok_or_else(|| de::Error::custom(format!("{value} cannot be an item of a folder")))
    }
}

/// What to change in the `items` of a folder.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(from = "ItemsEdit")]
pub enum ItemsChange {
    /// What the user made of `from`, all that was in the folder. What changed
    /// there meanwhile stays. Without `to` there is no order any more.
    Edit {
        from: Vec<FolderItem>,
        to: Option<Vec<FolderItem>>,
    },
    /// They are these, and none when it is empty.
    #[doc(hidden)]
    All(Vec<FolderItem>),
    /// Each entry of the first name is called the second, or is not there any
    /// more.
    #[doc(hidden)]
    Entries(Vec<(String, Option<String>)>),
    /// This entry comes after the others, if it is not there yet.
    #[doc(hidden)]
    Add(String),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ItemsEdit {
    from: Vec<FolderItem>,
    to: Option<Vec<FolderItem>>,
}

impl From<ItemsEdit> for ItemsChange {
    fn from(ItemsEdit { from, to }: ItemsEdit) -> Self {
        Self::Edit { from, to }
    }
}

/// The `items` in `text`, a folder's settings.
pub(crate) fn read_items(text: &str) -> Vec<FolderItem> {
    let entries: Option<Entries> = serde_json::from_str(text).ok();
    let items = entries.and_then(|entries| entries.get(KEY));
    let items = items.and_then(|items| elements(items.get()).ok());
    let mut names = HashSet::new();
    items
        .unwrap_or_default()
        .into_iter()
        .map(FolderItem::read)
        // The first place of an entry is the one it has.
        .filter(|item| item.name().is_none_or(|name| names.insert(name.to_owned())))
        .collect()
}

const KEY: &str = "items";

impl ItemsChange {
    /// `text`, a folder's settings, with this change.
    pub(crate) fn apply(&self, text: &str) -> serde_json::Result<String> {
        let entries: Entries = serde_json::from_str(text)?;
        let known = entries.get(KEY).map(RawValue::get);
        // What is no list is as good as nothing.
        let known = known.filter(|known| elements(known).is_ok());
        let new = match self {
            Self::Edit { .. } => return Ok(text.to_owned()),
            Self::All(items) if items.is_empty() => None,
            Self::All(items) if *items == read_items(text) => return Ok(text.to_owned()),
            Self::All(items) => Some(with_all(items, known, || {
                Margins::in_object(&entries, text)
            })?),
            Self::Entries(names) => match known {
                None => return Ok(text.to_owned()),
                Some(known) => Some(
                    names
                        .iter()
                        .try_fold(known.to_owned(), |known, (name, now)| {
                            with_named(&known, name, now.as_deref())
                        })?,
                ),
            },
            Self::Add(name) => {
                let item = FolderItem::named(name);
                if read_items(text)
                    .iter()
                    .any(|known| known.name() == Some(name))
                {
                    return Ok(text.to_owned());
                }
                let margins = || Margins::in_object(&entries, text);
                Some(with_added(known, &item.json(), margins)?)
            }
        };
        let new = new.filter(|new| elements(new).is_ok_and(|items| !items.is_empty()));
        with_entry(text, KEY, new.as_deref())
    }
}

/// `items` as a JSON list, those that `known` has too as they are written there.
fn with_all(
    items: &[FolderItem],
    known: Option<&str>,
    margins: impl FnOnce() -> Margins,
) -> serde_json::Result<String> {
    let mut written: HashMap<FolderItem, VecDeque<&str>> = HashMap::new();
    let mut by_name: HashMap<String, &str> = HashMap::new();
    for raw in elements(known.unwrap_or("[]"))? {
        let item = FolderItem::read(raw);
        if let Some(name) = item.name() {
            by_name.entry(name.to_owned()).or_insert(raw.get());
        }
        written.entry(item).or_default().push_back(raw.get());
    }
    let texts = items.iter().map(|item| {
        if let Some(text) = written.get_mut(item).and_then(VecDeque::pop_front) {
            return Ok(text.to_owned());
        }
        match item.name().and_then(|name| by_name.get(name)) {
            Some(old) => item.json_over(old),
            None => Ok(item.json()),
        }
    });
    let texts = texts.collect::<serde_json::Result<Vec<_>>>()?;
    with_elements(known, &texts, margins)
}

/// `known`, a JSON list, where the entry `name` is called `now`, or is gone.
fn with_named(known: &str, name: &str, now: Option<&str>) -> serde_json::Result<String> {
    let mut known = known.to_owned();
    // From the last on, so that the places of those before stay as they are.
    let places: Vec<(usize, FolderItem)> = elements(&known)?
        .into_iter()
        .map(FolderItem::read)
        .enumerate()
        .collect();
    let first = places.iter().find(|(_, item)| item.name() == Some(name));
    let first = first.map(|(at, _)| *at);
    for (at, item) in places.into_iter().rev() {
        // One of a file that was called so and is gone would be this one too.
        if item.name() != Some(name) && (now.is_none() || item.name() != now) {
            continue;
        }
        let new = match (item, now) {
            (
                FolderItem::Entry {
                    show_as, inline, ..
                },
                Some(name),
            ) if first == Some(at) => {
                let item = FolderItem::Entry {
                    name: name.to_owned(),
                    show_as,
                    inline,
                };
                Some(item.json_over(elements(&known)?[at].get())?)
            }
            _ => None,
        };
        known = with_element(&known, at, new.as_deref())?;
    }
    Ok(known)
}

/// The names in a folder that an order can have, in the order they have without
/// one. It can have any clone besides.
pub(crate) struct Inside<'a> {
    /// Those that are listed: not the folder note, nor the folder's settings.
    pub listed: Vec<&'a str>,
    /// Those that are there without being listed.
    pub unlisted: Vec<&'a str>,
}

impl Inside<'_> {
    /// All that is in the folder, in the order that `items` give it.
    pub fn ordered(&self, items: &[FolderItem]) -> Vec<FolderItem> {
        let there: HashSet<&str> = self.listed.iter().copied().collect();
        let mut named = HashSet::new();
        let mut all: Vec<FolderItem> = items
            .iter()
            .filter(|item| {
                let can_be_there = |name| there.contains(name) || item.clone_of().is_some();
                item.name()
                    .is_none_or(|name| can_be_there(name) && named.insert(name))
            })
            .cloned()
            .collect();
        let rest = self.listed.iter().filter(|name| !named.contains(*name));
        all.extend(rest.map(|name| FolderItem::named(name)));
        all
    }

    /// What `items`, those of the folder now, are once the user made `to` of
    /// `from`. Fails when that would take away what the user has not seen.
    pub fn edited(
        &self,
        items: &[FolderItem],
        from: &[FolderItem],
        to: Option<&[FolderItem]>,
    ) -> Result<Vec<FolderItem>, &'static str> {
        let Some(to) = to else {
            let seen: HashSet<&FolderItem> = from.iter().collect();
            let there: HashSet<&str> = self.listed.iter().copied().collect();
            let unseen = |item: &&FolderItem| {
                let is_clone = item.clone_of().is_some();
                let is_there = is_clone || item.name().is_none_or(|name| there.contains(name));
                (is_clone || !item.is_plain()) && is_there && !seen.contains(item)
            };
            return match items.iter().find(unseen) {
                Some(_) => Err("the folder's items changed meanwhile; look at them again"),
                None => Ok(Vec::new()),
            };
        };
        let asked: HashSet<&str> = from.iter().chain(to).filter_map(FolderItem::name).collect();
        let known: HashSet<&str> = items.iter().filter_map(FolderItem::name).collect();
        // One that is hidden is not put in the order without being asked to.
        let is_ordered =
            |name: &&str| !name.starts_with('.') || asked.contains(name) || known.contains(name);
        let listed = self.listed.iter().copied().filter(is_ordered);
        // One that is not listed keeps the place it has.
        let unlisted = self.unlisted.iter().copied();
        let now = Inside {
            listed: listed
                .chain(unlisted.filter(|name| known.contains(name)))
                .collect(),
            unlisted: Vec::new(),
        };
        Ok(merged(from, to, &now.ordered(items)))
    }
}

/// What tells an item from the others: the name of an entry, or else all it says
/// and how many are the same before it.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Key<'a> {
    Name(&'a str),
    Same(&'a FolderItem, usize),
}

fn keyed(items: &[FolderItem]) -> Vec<(Key<'_>, &FolderItem)> {
    let mut seen: HashMap<&FolderItem, usize> = HashMap::new();
    let mut names = HashSet::new();
    let mut all = Vec::with_capacity(items.len());
    for item in items {
        let key = match item.name() {
            Some(name) if !names.insert(name) => continue,
            Some(name) => Key::Name(name),
            None => {
                let count = seen.entry(item).or_default();
                *count += 1;
                Key::Same(item, *count)
            }
        };
        all.push((key, item));
    }
    all
}

/// `now` with what the user changed from `from` to `to`.
fn merged(from: &[FolderItem], to: &[FolderItem], now: &[FolderItem]) -> Vec<FolderItem> {
    let [from, to, now] = [from, to, now].map(keyed);
    let [in_from, in_to, in_now] =
        [&from, &to, &now].map(|items| items.iter().copied().collect::<HashMap<_, _>>());
    let kept_before = from.iter().filter(|(key, _)| in_to.contains_key(key));
    let kept_after = to.iter().filter(|(key, _)| in_from.contains_key(key));
    let was_ordered = kept_before
        .map(|(key, _)| key)
        .ne(kept_after.map(|(key, _)| key));
    let (order, in_order, other) = match was_ordered {
        true => (&to, &in_to, &now),
        false => (&now, &in_now, &to),
    };
    let is_there = |key: &Key<'_>| {
        let is_new = !in_from.contains_key(key);
        // The user can only add separators, links and clones.
        let can_be_added = match key {
            Key::Same(item, _) => {
                matches!(item, FolderItem::Separator { .. } | FolderItem::Link { .. })
            }
            Key::Name(name) => clone_target(name).is_some(),
        };
        (in_now.contains_key(key) || (is_new && can_be_added))
            && (is_new || in_to.contains_key(key))
    };
    let item_of = |key: &Key<'_>| -> Option<FolderItem> {
        let changed = in_to.get(key).filter(|item| in_from.get(key) != Some(item));
        changed
            .or_else(|| in_now.get(key))
            .map(|item| (*item).clone())
    };
    // What only the other has goes after what is before it there.
    let mut after: HashMap<Option<Key<'_>>, Vec<Key<'_>>> = HashMap::new();
    let mut last = None;
    for (key, _) in other.iter().filter(|(key, _)| is_there(key)) {
        match in_order.contains_key(key) {
            true => last = Some(*key),
            false => after.entry(last).or_default().push(*key),
        }
    }
    let mut keys = after.remove(&None).unwrap_or_default();
    for (key, _) in order.iter().filter(|(key, _)| is_there(key)) {
        keys.push(*key);
        keys.extend(after.remove(&Some(*key)).unwrap_or_default());
    }
    keys.iter().filter_map(item_of).collect()
}

/// What the tree has without a name: a separator or a link, before the child
/// `at` of its folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeExtra {
    pub at: usize,
    pub item: FolderItem,
}

impl Serialize for TreeExtra {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_struct("TreeExtra", 4)?;
        map.serialize_field("at", &self.at)?;
        self.item.serialize_fields::<S>(&mut map)?;
        map.end()
    }
}

/// What the order without `items` goes by: folders first, then the name.
pub(crate) fn by_name(kind: NodeKind, name: &str) -> impl Ord + use<> {
    (
        kind != NodeKind::Folder,
        name.to_lowercase(),
        name.to_owned(),
    )
}
