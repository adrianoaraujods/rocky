//! The words the user added to the vault's spelling (issue #163), in
//! `.rocky/dictionary.txt`. Runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Storage, SweepStep, Vault, VaultPath};
use support::async_test;

const FILE: &str = ".rocky/dictionary.txt";

fn file() -> VaultPath {
    VaultPath::new(FILE).unwrap()
}

async fn vault(text: Option<&[u8]>) -> Vault<MemoryStorage> {
    let files = text.map(|text| (FILE, text));
    Vault::open(MemoryStorage::with_files(files)).await.unwrap()
}

async fn stored(vault: &Vault<MemoryStorage>) -> Option<Vec<u8>> {
    vault.storage().read(&file()).await.unwrap()
}

/// What the watcher's next sweep tells of.
async fn swept(vault: &mut Vault<MemoryStorage>) -> Vec<String> {
    loop {
        if let SweepStep::Done(delta) = vault.sweep_step().await.unwrap() {
            let changed = delta.unwrap_or_default().changed;
            return changed.iter().map(ToString::to_string).collect();
        }
    }
}

async_test! {
    async fn words_are_added_in_order_and_removed() {
        let mut vault = vault(None).await;
        assert!(vault.read_dictionary().await.unwrap().is_empty());

        vault.add_word("typst").await.unwrap();
        vault.add_word("Rocky").await.unwrap();
        vault.add_word("typst").await.unwrap();
        vault.add_word(" ação ").await.unwrap();
        assert_eq!(vault.read_dictionary().await.unwrap(), ["Rocky", "ação", "typst"]);
        assert_eq!(stored(&vault).await.unwrap(), "Rocky\nação\ntypst\n".as_bytes());

        vault.remove_word("ação").await.unwrap();
        assert_eq!(vault.read_dictionary().await.unwrap(), ["Rocky", "typst"]);
        assert_eq!(stored(&vault).await.unwrap(), b"Rocky\ntypst\n");
    }

    async fn only_the_line_of_the_word_changes() {
        // Another program's line endings, order, blank line and last line.
        let text = "\u{feff}beta\r\n\r\nalpha\r\nzeta";
        let mut vault = vault(Some(text.as_bytes())).await;
        assert_eq!(vault.read_dictionary().await.unwrap(), ["beta", "alpha", "zeta"]);

        vault.add_word("zoo").await.unwrap();
        vault.add_word("gamma").await.unwrap();
        assert_eq!(
            stored(&vault).await.unwrap(),
            "\u{feff}beta\r\n\r\nalpha\r\ngamma\r\nzeta\r\nzoo\r\n".as_bytes()
        );
        vault.remove_word("beta").await.unwrap();
        assert_eq!(
            stored(&vault).await.unwrap(),
            "\u{feff}\r\nalpha\r\ngamma\r\nzeta\r\nzoo\r\n".as_bytes()
        );
    }

    async fn a_word_is_added_to_what_another_program_wrote_meanwhile() {
        let mut vault = vault(Some(b"one\n")).await;
        vault.read_dictionary().await.unwrap();
        vault.storage().write(&file(), b"one\ntwo\n").await.unwrap();
        vault.add_word("three").await.unwrap();
        assert_eq!(vault.read_dictionary().await.unwrap(), ["one", "three", "two"]);
    }

    async fn what_is_no_word_or_no_text_is_refused() {
        let mut empty = vault(None).await;
        for word in ["", " ", "two words", "two\nlines"] {
            assert!(empty.add_word(word).await.is_err(), "{word:?}");
        }
        assert!(stored(&empty).await.is_none());

        let latin1 = b"a\xe7\xe3o\n";
        let mut latin = vault(Some(latin1)).await;
        assert!(latin.read_dictionary().await.is_err());
        assert!(latin.add_word("word").await.is_err());
        assert_eq!(stored(&latin).await.unwrap(), latin1);
    }

    async fn the_watcher_tells_of_a_change_to_the_words_once() {
        let mut vault = vault(Some(b"one\n")).await;
        swept(&mut vault).await;
        vault.read_dictionary().await.unwrap();
        assert!(swept(&mut vault).await.is_empty());

        vault.storage().write(&file(), b"one\ntwo\n").await.unwrap();
        assert_eq!(swept(&mut vault).await, [FILE]);
        assert!(swept(&mut vault).await.is_empty());

        // Every window hears of a word that one of them added.
        vault.add_word("three").await.unwrap();
        assert_eq!(swept(&mut vault).await, [FILE]);

        vault.storage().delete(&file()).await.unwrap();
        assert_eq!(swept(&mut vault).await, [FILE]);

        // One that can't be read is told of too, for the settings to say so.
        vault.storage().write(&file(), b"\xe7\n").await.unwrap();
        assert_eq!(swept(&mut vault).await, [FILE]);
        assert!(swept(&mut vault).await.is_empty());
    }
}
