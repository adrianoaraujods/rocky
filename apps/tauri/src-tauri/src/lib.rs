//! Rocky's Tauri shell (ADR-0014): the shared React app in the system
//! webview, through the `wry` runtime. The Typst engine runs as WASM inside
//! the webview (ADR-0015); the shell answers what only native code can, such
//! as the system's fonts.

mod commands;
pub mod fonts;
mod launch_test;
#[cfg(target_os = "macos")]
mod menu;
mod open_vault;
#[cfg(target_os = "linux")]
mod page_layer;
#[cfg(target_os = "linux")]
mod pdf_links;
#[cfg(target_os = "linux")]
mod print_page;
mod properties;
mod recent;
#[cfg(desktop)]
mod selected_file;
#[cfg(desktop)]
mod system_apps;
#[cfg(desktop)]
mod terminal;
mod vault;
#[cfg(desktop)]
mod web_page;
#[cfg(desktop)]
mod window_settings;

use tauri::Manager as _;
use tauri::{WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launch_test = launch_test::LaunchTest::from_env();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // Registered first, as the plugin asks: a second launch hands its
    // arguments (and deep links) to the running instance and exits. A launch
    // test runs on its own even when Rocky is already open.
    #[cfg(desktop)]
    if !launch_test.enabled() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }

    // Terminals (issue #99) run on desktop only.
    #[cfg(desktop)]
    let terminals = terminal::Terminals::default();
    #[cfg(desktop)]
    {
        builder = builder.manage(terminals.clone());
    }

    // Web pages (issue #101) show in child webviews, on desktop only.
    #[cfg(desktop)]
    {
        builder = builder.manage(web_page::WebPages::default());
        builder = builder.manage(selected_file::SelectedFiles::default());
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(menu::app_menu);
    }

    #[allow(unused_mut)]
    let mut app = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(rocky_folder_picker::init())
        .manage(commands::FontIndex::default())
        .manage(launch_test.clone())
        .manage(open_vault::OpenVault::default())
        .invoke_handler(tauri::generate_handler![
            commands::system_font_family,
            launch_test::launch_test_report,
            vault::open_vault,
            vault::vault_tree,
            vault::read_note,
            vault::write_note,
            vault::write_file,
            vault::write_file_bytes,
            vault::create_note,
            vault::create_file,
            vault::copy_file,
            vault::create_from_template,
            vault::insert_template,
            vault::create_folder,
            vault::resolve_link,
            vault::link_target,
            vault::note_headings,
            vault::list_notes,
            vault::list_properties,
            vault::property_types,
            vault::set_property_type,
            vault::set_property_hidden,
            vault::read_dictionary,
            vault::add_word,
            vault::remove_word,
            vault::search,
            vault::pending_text,
            vault::content_hash,
            vault::set_text,
            vault::clear_text,
            vault::backlinks,
            vault::sheet_backlinks,
            vault::unread_links,
            vault::unreadable,
            vault::used_by,
            vault::dependents,
            vault::read_file,
            vault::open_file,
            #[cfg(desktop)]
            vault::show_in_explorer,
            #[cfg(desktop)]
            selected_file::pick_file,
            #[cfg(desktop)]
            selected_file::save_file_as,
            #[cfg(desktop)]
            selected_file::read_selected_file,
            #[cfg(desktop)]
            selected_file::write_selected_file,
            #[cfg(desktop)]
            selected_file::open_selected_file,
            vault::rename_rewrites,
            vault::move_rewrites,
            vault::apply_link_rewrites,
            vault::rename,
            vault::move_to,
            vault::trash,
            vault::add_clone,
            vault::remove_clone,
            vault::trashed,
            vault::restore,
            vault::create_child_note,
            vault::new_note_template,
            vault::folder_settings,
            vault::change_folder_settings,
            vault::drawing_conversion,
            vault::convert_drawing,
            vault::read_settings,
            vault::has_settings,
            vault::write_settings,
            vault::list_snippets,
            vault::list_plugins,
            vault::read_plugin_file,
            vault::read_layout,
            vault::write_layout,
            #[cfg(desktop)]
            terminal::terminal_open,
            #[cfg(desktop)]
            terminal::terminal_write,
            #[cfg(desktop)]
            terminal::terminal_resize,
            #[cfg(desktop)]
            terminal::terminal_close,
            #[cfg(desktop)]
            web_page::web_page_open,
            #[cfg(desktop)]
            web_page::web_page_set_bounds,
            #[cfg(desktop)]
            web_page::web_page_set_visible,
            #[cfg(desktop)]
            web_page::web_page_navigate,
            #[cfg(desktop)]
            web_page::web_page_back,
            #[cfg(desktop)]
            web_page::web_page_forward,
            #[cfg(desktop)]
            web_page::web_page_reload,
            #[cfg(desktop)]
            web_page::web_page_close,
            #[cfg(target_os = "linux")]
            print_page::print_page,
            properties::read_properties,
            properties::write_properties,
            vault::recent_vaults,
            vault::remove_recent_vault,
            vault::last_vault,
            vault::pick_vault_folder,
            #[cfg(desktop)]
            window_settings::window_state,
            #[cfg(desktop)]
            window_settings::choose_window_frame,
            #[cfg(desktop)]
            window_settings::set_zoom,
        ])
        .setup(move |app| {
            // A launch test leaves the user's recent vaults and window alone.
            let data_dir = if launch_test.enabled() {
                None
            } else {
                app.path().app_data_dir().ok()
            };
            let recent = recent::RecentVaults::new(data_dir.clone());
            // The webview will ask for it.
            if let Some(last) = recent.last() {
                app.state::<open_vault::OpenVault>()
                    .start(last, vault::teller(app.handle().clone()));
            }
            app.manage(recent);

            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default());
            #[cfg(desktop)]
            {
                let settings = window_settings::WindowSettings::new(
                    data_dir.map(|dir| dir.join("window.json")),
                );
                window = window
                    .title("Rocky")
                    .decorations(settings.decorated())
                    .inner_size(1000.0, 760.0)
                    .min_inner_size(
                        window_settings::SMALLEST.width,
                        window_settings::SMALLEST.height,
                    );
                app.manage(settings);
            }
            if launch_test.enabled() {
                window = window.initialization_script(launch_test.init_script());
            }
            let window = window.build()?;
            #[cfg(target_os = "linux")]
            page_layer::prepare(window.as_ref())?;
            // Before the page draws anything, so that nothing jumps.
            #[cfg(desktop)]
            {
                let zoom = app.state::<window_settings::WindowSettings>().zoom();
                window.set_zoom(zoom)?;
                window_settings::fit_window(&window.as_ref().window(), zoom)?;
            }
            #[cfg(not(desktop))]
            let _ = window;

            // AppImages and dev builds are not installed, so `rocky:` links
            // are registered with the desktop at startup. A launch test
            // leaves the desktop's settings alone.
            #[cfg(target_os = "linux")]
            if !launch_test.enabled() {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(error) = app.deep_link().register_all() {
                    eprintln!("rocky: could not register rocky: links: {error}");
                }
            }
            Ok(())
        })
        .runtime(tauri_runtime_wry::Wry::default())
        .build(tauri::generate_context!())
        .expect("error while building the Rocky shell");
    app.run(move |_app, event| {
        // Quitting ends every shell, rather than leaving them to notice
        // their terminal went away.
        #[cfg(desktop)]
        if matches!(event, tauri::RunEvent::Exit) {
            terminals.close_all();
        }
        #[cfg(not(desktop))]
        let _ = event;
    });
}
