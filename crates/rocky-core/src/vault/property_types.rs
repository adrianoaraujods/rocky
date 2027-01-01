//! The type of each property key in the whole vault (issue #155), and
//! which keys are hidden (issue #156). What the user chose is in
//! `.rocky/properties.json`, a file of its own as it changes often; Obsidian's
//! types are read, and never written.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use super::Vault;
use crate::{Error, PropertyHiding, PropertyType, Result, Storage, VaultPath, is_reserved};

/// What the vault's properties have, but for the notes'.
const PROPERTIES_PATH: &str = ".rocky/properties.json";
const OBSIDIAN_PATH: &str = ".obsidian/types.json";
const TYPES: &str = "types";
const HIDDEN: &str = "hidden";

/// What is known of a property key: its type and when it is hidden ([`Vault::property_types`]).
/// The first there is of `chosen`, `obsidian` and `used` is the key's.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct PropertyTypes {
    pub key: String,
    /// How many notes have the key, whatever it holds.
    pub notes: usize,
    /// The one the user chose.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chosen: Option<PropertyType>,
    /// The one it has in Obsidian.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub obsidian: Option<PropertyType>,
    /// The one most notes use. None when all that they hold is empty or nested.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used: Option<PropertyType>,
    /// When the user hides it. None when it always shows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden: Option<PropertyHiding>,
}

impl<S: Storage> Vault<S> {
    /// The type of each property key that a note uses or that has one, and when
    /// each is hidden, by key. Reserved keys have no type and are there only when
    /// hidden. Hidden notes and templates do not count, as in
    /// [`list_properties`](Self::list_properties). It reads no notes.
    pub async fn property_types(&self) -> Result<Vec<PropertyTypes>> {
        // A file that cannot be understood chooses nothing. Writing to it says so.
        let ours = self.storage.read(&VaultPath::new(PROPERTIES_PATH)?).await?;
        let ours = ours.unwrap_or_default();
        let chosen = types_in(&ours, PropertyType::from_name);
        let hidden = named_in(&ours, HIDDEN, PropertyHiding::from_name);
        // Another app's file: without it, the types are as in any vault.
        let obsidian = match self.storage.read(&VaultPath::new(OBSIDIAN_PATH)?).await {
            Ok(Some(bytes)) => types_in(&bytes, |name| match name {
                "multitext" => Some(PropertyType::List),
                "list" => None,
                name => PropertyType::from_name(name),
            }),
            _ => Vec::new(),
        };

        let mut keys: BTreeMap<&str, (PropertyTypes, [usize; PropertyType::ALL.len()])> =
            BTreeMap::new();
        for (path, note) in self.index.notes() {
            if !self.offers(path) || self.is_template(path) {
                continue;
            }
            for property in &note.properties {
                if is_reserved(&property.key) {
                    continue;
                }
                let (types, counts) = keys.entry(&property.key).or_default();
                types.notes += 1;
                if let Some(holds) = property.holds {
                    counts[holds as usize] += 1;
                }
            }
        }
        for (types, counts) in keys.values_mut() {
            let mut most = 0;
            for one in PropertyType::ALL {
                if counts[one as usize] > most {
                    most = counts[one as usize];
                    types.used = Some(one);
                }
            }
        }
        for (key, one) in &chosen {
            keys.entry(key).or_default().0.chosen = Some(*one);
        }
        for (key, one) in &obsidian {
            keys.entry(key).or_default().0.obsidian = Some(*one);
        }
        for (key, one) in &hidden {
            keys.entry(key).or_default().0.hidden = Some(*one);
        }
        let named = |(key, (types, _)): (&str, (PropertyTypes, _))| PropertyTypes {
            key: key.to_owned(),
            ..types
        };
        Ok(keys.into_iter().map(named).collect())
    }

    /// Chooses the type of the property `key` for every note, or with `None`
    /// leaves it to what the notes use. No note is written. Fails, and changes
    /// nothing, for a reserved key or when the file of the types is not one
    /// Rocky can read.
    pub async fn set_property_type(
        &mut self,
        key: &str,
        chosen: Option<PropertyType>,
    ) -> Result<()> {
        if is_reserved(key) {
            return Err(Error::InvalidProperties(format!(
                "the type of \"{key}\" cannot be changed"
            )));
        }
        self.choose_property(TYPES, key, chosen.map(PropertyType::name))
            .await
    }

    /// Hides the property `key` in every note, or with `None` shows it. A
    /// reserved one can be hidden too. No note is written. Fails as
    /// [`set_property_type`](Self::set_property_type) does.
    pub async fn set_property_hidden(
        &mut self,
        key: &str,
        hidden: Option<PropertyHiding>,
    ) -> Result<()> {
        self.choose_property(HIDDEN, key, hidden.map(PropertyHiding::name))
            .await
    }

    /// Puts `chosen` for `key` in the list `list` of the file of the properties.
    async fn choose_property(&mut self, list: &str, key: &str, chosen: Option<&str>) -> Result<()> {
        let path = VaultPath::new(PROPERTIES_PATH)?;
        let unreadable = |why: &str| Error::Storage(format!("\"{path}\" cannot be read: {why}"));
        let before = self.storage.read(&path).await?;
        let mut file = match &before {
            Some(bytes) => serde_json::from_slice::<Map<String, Value>>(bytes)
                .map_err(|error| unreadable(&error.to_string()))?,
            None => Map::new(),
        };
        let choices = file
            .entry(list)
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .ok_or_else(|| unreadable(&format!("its \"{list}\" is not a list of keys")))?;
        let old = match chosen {
            Some(chosen) => choices.insert(key.to_owned(), chosen.into()),
            None => choices.remove(key),
        };
        if old.as_ref().and_then(Value::as_str) == chosen {
            return Ok(());
        }
        let mut bytes =
            serde_json::to_vec_pretty(&file).map_err(|error| Error::Storage(error.to_string()))?;
        bytes.push(b'\n');
        self.storage.write(&path, &bytes).await
    }
}

/// The types by key in a file of them, but for those of reserved keys and those
/// that `named` does not know.
fn types_in(
    bytes: &[u8],
    named: impl Fn(&str) -> Option<PropertyType>,
) -> Vec<(String, PropertyType)> {
    let mut types = named_in(bytes, TYPES, named);
    types.retain(|(key, _)| !is_reserved(key));
    types
}

/// What the list `list` of a file has by key, but for what `named` does not know.
fn named_in<T>(bytes: &[u8], list: &str, named: impl Fn(&str) -> Option<T>) -> Vec<(String, T)> {
    let Ok(Value::Object(mut file)) = serde_json::from_slice(bytes) else {
        return Vec::new();
    };
    let Some(Value::Object(choices)) = file.remove(list) else {
        return Vec::new();
    };
    choices
        .into_iter()
        .filter_map(|(key, name)| Some((key, named(name.as_str()?)?)))
        .collect()
}
