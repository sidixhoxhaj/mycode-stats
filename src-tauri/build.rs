/// App commands get `allow-<command>` permissions, so each window can be given only the ones it
/// uses (capabilities/): the main window all of them, the tray popover its three.
const COMMANDS: &[&str] = &[
    "app_info",
    "system_formats",
    "get_settings",
    "save_settings",
    "load_data",
    "sign_in",
    "sign_out",
    "supabase_overview",
    "supabase_project",
    "supabase_create_project",
    "supabase_wait_ready",
    "supabase_add_tables",
    "supabase_finish",
    "delete_machine_data",
    "remove_device",
    "claude_limit_hooks",
    "set_claude_limit_hooks",
    "set_tray_summary",
    "get_tray_summary",
    "tray_action",
    "tray_resize",
    "clear_history",
    "autostart",
    "set_autostart",
    "check_update",
    "install_update",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run the Tauri build script");
}
