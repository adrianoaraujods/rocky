//! Checks spelling with Hunspell dictionaries (ADR-0044). It runs as wasm in a
//! Web Worker of `@rocky/spelling`, on every platform.

use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::wasm_bindgen;

/// One language's dictionary, ready to check words.
#[wasm_bindgen]
pub struct Speller(spellbook::Dictionary);

#[wasm_bindgen]
impl Speller {
    /// Reads the text of a dictionary's `.aff` and `.dic` files.
    #[wasm_bindgen(constructor)]
    pub fn new(aff: &str, dic: &str) -> Result<Speller, String> {
        spellbook::Dictionary::new(aff, dic)
            .map(Self)
            .map_err(|error| error.to_string())
    }

    /// Whether the dictionary has `word`, in any of its forms.
    pub fn has(&self, word: &str) -> bool {
        // Not every dictionary knows the apostrophe that phones type.
        self.0.check(&word.replace('\u{2019}', "'"))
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
