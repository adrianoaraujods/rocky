//! Checks spelling with Hunspell dictionaries (ADR-0044). It runs as wasm in a
//! Web Worker of `@rocky/spelling`, on every platform.

use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::wasm_bindgen;

/// One language's dictionary, ready to check words.
#[wasm_bindgen]
pub struct Speller {
    dictionary: spellbook::Dictionary,
    /// Letters that are easily taken for each other, such as `aáãâ`.
    similar: Vec<Vec<char>>,
}

#[wasm_bindgen]
impl Speller {
    /// Reads the text of a dictionary's `.aff` and `.dic` files.
    #[wasm_bindgen(constructor)]
    pub fn new(aff: &str, dic: &str) -> Result<Speller, String> {
        // `spellbook` tries every combination of these letters for a
        // suggestion, which can take it 25 seconds (ADR-0044).
        let (maps, aff): (Vec<&str>, Vec<&str>) = aff
            .split_inclusive('\n')
            .partition(|line| line.starts_with("MAP "));
        let dictionary =
            spellbook::Dictionary::new(&aff.concat(), dic).map_err(|error| error.to_string())?;
        let similar = maps
            .iter()
            .map(|line| line[4..].trim())
            // The first line has how many there are; some have several letters
            // for one, in brackets.
            .filter(|letters| letters.chars().all(char::is_alphabetic))
            .map(|letters| letters.chars().collect())
            .collect();
        Ok(Self {
            dictionary,
            similar,
        })
    }

    /// Whether the dictionary has `word`, in any of its forms.
    pub fn has(&self, word: &str) -> bool {
        // Not every dictionary knows the apostrophe that phones type.
        self.dictionary.check(&word.replace('\u{2019}', "'"))
    }

    /// What may have been meant by `word`, which the dictionary does not have,
    /// the most likely not always first. None when nothing is like it.
    pub fn suggest(&self, word: &str) -> Vec<String> {
        let word = word.replace('\u{2019}', "'");
        let mut found = self.with_similar_letters(&word);
        let mut others = Vec::new();
        self.dictionary.suggest(&word, &mut others);
        for other in others {
            // It also takes a word apart where only one side is a word.
            let is_whole = other.split(' ').all(|part| self.dictionary.check(part));
            if is_whole && !found.contains(&other) {
                found.push(other);
            }
        }
        found
    }
}

/// How many letters may be wrong for [`Speller::with_similar_letters`], as in
/// `abreviacao`, and how many words it may look up: about 0.1 s in all.
const MOST_SIMILAR: usize = 3;
const MOST_LOOKUPS: usize = 4_000;

impl Speller {
    /// The words of the dictionary that `word` is with a few letters replaced
    /// by similar ones, those with the fewest first: accents left out, mostly.
    fn with_similar_letters(&self, word: &str) -> Vec<String> {
        let mut letters: Vec<char> = word.chars().collect();
        let mut found = Vec::new();
        let mut left = MOST_LOOKUPS;
        for changes in 1..=MOST_SIMILAR {
            self.replace_from(0, changes, &mut letters, &mut left, &mut found);
        }
        found
    }

    /// Tries `letters` with `changes` of them, from `start` on, replaced.
    fn replace_from(
        &self,
        start: usize,
        changes: usize,
        letters: &mut [char],
        left: &mut usize,
        found: &mut Vec<String>,
    ) {
        if changes == 0 {
            let word: String = letters.iter().collect();
            *left -= 1;
            if self.dictionary.check(&word) {
                found.push(word);
            }
            return;
        }
        for at in start..letters.len() {
            let letter = letters[at];
            let others = self.similar.iter().filter(|group| group.contains(&letter));
            for &other in others.flatten() {
                if other == letter || other.is_uppercase() != letter.is_uppercase() {
                    continue;
                }
                if *left == 0 {
                    break;
                }
                letters[at] = other;
                self.replace_from(at + 1, changes - 1, letters, left, found);
            }
            letters[at] = letter;
        }
    }
}

/// The SHA-256 of `bytes`, in hexadecimal. The browser's own is not there on a
/// page served over plain HTTP, as a server on a home network is.
#[wasm_bindgen]
pub fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const AFF: &str = "SET UTF-8\nSFX S Y 1\nSFX S 0 s .\n";

    #[test]
    fn a_dictionary_has_its_words_and_their_forms() {
        let speller = Speller::new(AFF, "4\nnote/S\nação\nd'água\nguarda-chuva\n").unwrap();
        for word in [
            "note",
            "notes",
            "Notes",
            "ação",
            "d'água",
            "d’água",
            "guarda-chuva",
        ] {
            assert!(speller.has(word), "{word}");
        }
        for word in ["noets", "acao", "dágua", "guarda-chuvra"] {
            assert!(!speller.has(word), "{word}");
        }
    }

    #[test]
    fn suggests_what_a_word_without_its_accents_may_be() {
        let aff = "SET UTF-8\nTRY aoe\nMAP 3\nMAP aáãâAÁÃÂ\nMAP cçCÇ\nMAP s(ss)\n";
        let speller = Speller::new(aff, "3\nabreviação\ncaça\nd'água\n").unwrap();
        assert_eq!(speller.suggest("abreviacao")[0], "abreviação");
        assert_eq!(speller.suggest("Abreviacao")[0], "Abreviação");
        assert_eq!(speller.suggest("d’agua")[0], "d'água");
        assert!(speller.suggest("caçq").contains(&"caça".into()));
        assert!(speller.suggest("xyzwkjh").is_empty());
    }

    #[test]
    fn a_long_word_of_similar_letters_is_given_up_in_time() {
        let aff = "SET UTF-8\nMAP 1\nMAP aáàâãä\n";
        let speller = Speller::new(aff, "1\nword\n").unwrap();
        assert!(speller.suggest(&"a".repeat(60)).is_empty());
    }

    #[test]
    fn a_file_that_is_no_dictionary_is_refused() {
        assert!(Speller::new("SFX S Y many\n", "1\nnote\n").is_err());
    }

    #[test]
    fn hashes_as_the_standard_says() {
        assert_eq!(
            sha256(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
