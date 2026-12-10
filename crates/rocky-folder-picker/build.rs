// Tells the Tauri CLI where this crate's Android (Gradle) project is, so the
// app build picks it up as a plugin module. No JS-facing commands: the Rust
// side invokes the Kotlin plugin directly, so the command list is empty.
fn main() {
    tauri_plugin::Builder::new(&[])
        .android_path("android")
        .build();
}
