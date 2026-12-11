//! Declares the app's inline `companion` plugin (lib.rs) to Tauri's permission system, so the webview may
//! listen to its events: without this, `addPluginListener('companion', …)` is refused as "Plugin not found"
//! and the screens only ever learn of changes by polling.
//!
//! `registerListener` and `remove_listener` are what `@tauri-apps/api`'s `addPluginListener` invokes;
//! every other call goes through the app's own `companion_call` command, which `core:default` allows.
fn main() {
  tauri_build::try_build(
    tauri_build::Attributes::new().plugin(
      "companion",
      tauri_build::InlinedPlugin::new()
        .commands(&["registerListener", "remove_listener"])
        .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
    ),
  )
  .expect("failed to run tauri-build");
}
