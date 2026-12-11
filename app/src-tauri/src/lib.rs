//! The Project Oxidian Companion App's Rust core. It is deliberately thin: the screens are
//! SvelteKit, and everything that must run while the app is closed (sync, reminders, widgets,
//! push) is Kotlin in `gen/android/.../companion`. This crate only forwards the webview's calls.

use tauri::{
  plugin::{Builder as PluginBuilder, PluginHandle, TauriPlugin},
  Manager, Runtime,
};

/// The Kotlin `CompanionPlugin`, kept so `companion_call` can reach it.
struct Companion<R: Runtime>(PluginHandle<R>);

/// Registers the Kotlin plugin on Android; elsewhere the plugin exists but has no native side.
fn companion<R: Runtime>() -> TauriPlugin<R> {
  PluginBuilder::new("companion")
    .setup(|app, api| {
      #[cfg(target_os = "android")]
      {
        let handle = api.register_android_plugin("com.uidini.oxidian.companion", "CompanionPlugin")?;
        app.manage(Companion(handle));
      }
      #[cfg(not(target_os = "android"))]
      let _ = (app, api);
      Ok(())
    })
    .build()
}

/// Forwards one call from the webview to the Kotlin plugin: `method` is a `@Command` name there,
/// `args` its JSON arguments. See `src/lib/native/contract.ts` for every method.
#[tauri::command]
async fn companion_call<R: Runtime>(
  app: tauri::AppHandle<R>,
  method: String,
  args: serde_json::Value,
) -> Result<serde_json::Value, String> {
  let Some(native) = app.try_state::<Companion<R>>() else {
    return Err("unsupported: the companion app's native side runs only on Android".into());
  };
  native
    .0
    .run_mobile_plugin::<serde_json::Value>(&method, args)
    .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default()
    .plugin(companion())
    .plugin(tauri_plugin_opener::init());
  // QR pairing uses the camera scanner, which exists only on phones.
  #[cfg(mobile)]
  let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
  builder
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![companion_call])
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
