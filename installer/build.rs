//! Embeds setup.manifest into every binary this crate links (the program and its test binaries alike):
//! Common Controls v6 for the task dialog, asInvoker so Windows never asks for administrator rights
//! because the file name says "setup", and DPI awareness so dialogs aren't blurry.
//! `/DEPENDENTLOADFLAG:0x800` makes Windows load this program's own DLL imports from System32 only, so a
//! DLL planted in the Downloads folder next to it is never picked up.

fn main() {
    println!("cargo:rerun-if-changed=setup.manifest");
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc") {
        return;
    }
    let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR")).join("setup.manifest");
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    println!("cargo:rustc-link-arg=/DEPENDENTLOADFLAG:0x800");
}
