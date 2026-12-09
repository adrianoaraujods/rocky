//! Runs one async test natively (pollster) and on wasm32 (wasm-bindgen-test).
//! The in-memory backend never waits, so blocking on it natively is safe.

macro_rules! async_test {
    ($(async fn $name:ident() $body:block)*) => {
        $(
            #[cfg(not(target_arch = "wasm32"))]
            #[test]
            fn $name() {
                pollster::block_on(async $body)
            }

            #[cfg(target_arch = "wasm32")]
            #[wasm_bindgen_test::wasm_bindgen_test]
            async fn $name() $body
        )*
    };
}

pub(crate) use async_test;
