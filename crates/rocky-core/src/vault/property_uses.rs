//! Which properties the vault's notes have, and what they hold.

use std::collections::HashMap;

use super::Vault;
use crate::Storage;

/// A property key that notes use ([`Vault::list_properties`]).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct PropertyUse {
    pub key: String,
    /// How many notes have it, whatever it holds.
    pub notes: usize,
    /// Its values, those that most notes have first.
    pub values: Vec<ValueUse>,
}

/// A value of a property, or an item of its lists.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ValueUse {
    /// As text, also when it is a number or `true`.
    pub value: String,
    /// How many notes have it for this key.
    pub notes: usize,
}

impl<S: Storage> Vault<S> {
    /// Each property key with its values and how many notes use them, the most
    /// used first, then by name. Hidden notes are left out as in
    /// [`list_notes`](Self::list_notes), templates too, and so are values that do not fit in
    /// a field: nested, empty, very long or of several lines. It reads no
    /// files.
    pub fn list_properties(&self) -> Vec<PropertyUse> {
        let mut keys: HashMap<&str, (usize, HashMap<&str, usize>)> = HashMap::new();
        let notes = self.index.notes().iter();
        for (_, note) in notes.filter(|(path, _)| self.offers(path) && !self.is_template(path)) {
            for property in &note.properties {
                let (uses, known) = keys.entry(&property.key).or_default();
                *uses += 1;
                for value in &property.values {
                    *known.entry(value).or_default() += 1;
                }
            }
        }
        let mut uses: Vec<_> = keys
            .into_iter()
            .map(|(key, (notes, values))| {
                let mut values: Vec<_> = values
                    .into_iter()
                    .map(|(value, notes)| ValueUse {
                        value: value.to_owned(),
                        notes,
                    })
                    .collect();
                values.sort_unstable_by(|a, b| {
                    b.notes.cmp(&a.notes).then_with(|| a.value.cmp(&b.value))
                });
                PropertyUse {
                    key: key.to_owned(),
                    notes,
                    values,
                }
            })
            .collect();
        uses.sort_unstable_by(|a, b| b.notes.cmp(&a.notes).then_with(|| a.key.cmp(&b.key)));
        uses
    }
}
