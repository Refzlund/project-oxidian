//! Embeds setup.manifest into every binary this crate links (the program and its test binaries alike):
//! Common Controls v6 for the window's controls, asInvoker so Windows never asks for administrator rights
//! because the file name says "setup", and per-monitor DPI awareness so the window is never blurry.
//! `/DEPENDENTLOADFLAG:0x800` makes Windows load this program's own DLL imports from System32 only, so a
//! DLL planted in the Downloads folder next to it is never picked up.
//!
//! Also embeds Oxidian's icon (the companion app's, `app/src-tauri/icons/icon.ico`) as icon resource 1: the
//! file's icon in Explorer, and the window's logo (window.rs). The resource file is written here byte by
//! byte, so building needs no resource compiler (rc.exe) beside the linker.

use std::path::Path;

/// The icon every size of which goes into the program (PNG images, 16–256 px).
const ICON: &str = "../app/src-tauri/icons/icon.ico";

fn main() {
    println!("cargo:rerun-if-changed=setup.manifest");
    println!("cargo:rerun-if-changed={ICON}");
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc") {
        return;
    }
    let dir = std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR");
    let manifest = Path::new(&dir).join("setup.manifest");
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    println!("cargo:rustc-link-arg=/DEPENDENTLOADFLAG:0x800");

    let ico = std::fs::read(Path::new(&dir).join(ICON)).expect("the companion app's icon.ico is in the repository");
    let res = Path::new(&std::env::var("OUT_DIR").expect("cargo sets OUT_DIR")).join("icon.res");
    std::fs::write(&res, icon_resources(&ico)).expect("OUT_DIR is writable");
    // link.exe takes a compiled resource file as an input like any object file.
    println!("cargo:rustc-link-arg={}", res.display());
}

/// A .res file holding `ico`'s images as RT_ICON resources 1…n and their directory as RT_GROUP_ICON 1.
fn icon_resources(ico: &[u8]) -> Vec<u8> {
    const RT_ICON: u16 = 3;
    const RT_GROUP_ICON: u16 = 14;
    let u16_at = |at: usize| u16::from_le_bytes([ico[at], ico[at + 1]]);
    let u32_at = |at: usize| u32::from_le_bytes(ico[at..at + 4].try_into().expect("4 bytes"));
    assert_eq!((u16_at(0), u16_at(2)), (0, 1), "{ICON} is an .ico file");
    let count = u16_at(4);

    // Every .res file starts with an empty entry.
    let mut res = Vec::new();
    push_resource(&mut res, 0, 0, 0, &[]);
    let mut group = Vec::new();
    group.extend_from_slice(&[0, 0, 1, 0]);
    group.extend_from_slice(&count.to_le_bytes());
    for index in 0..count as usize {
        let entry = 6 + 16 * index;
        let (size, offset) = (u32_at(entry + 8) as usize, u32_at(entry + 12) as usize);
        let id = index as u16 + 1;
        // MOVEABLE | DISCARDABLE, as rc.exe marks icon images.
        push_resource(&mut res, RT_ICON, id, 0x1010, &ico[offset..offset + size]);
        // The group's entry is the file's entry with the image's resource id in place of its file offset.
        group.extend_from_slice(&ico[entry..entry + 12]);
        group.extend_from_slice(&id.to_le_bytes());
    }
    // MOVEABLE | PURE | DISCARDABLE, as rc.exe marks icon groups.
    push_resource(&mut res, RT_GROUP_ICON, 1, 0x1030, &group);
    res
}

/// Appends one resource (numeric type and name, language neutral) in the .res format, padded to 4 bytes.
fn push_resource(res: &mut Vec<u8>, kind: u16, name: u16, flags: u16, data: &[u8]) {
    let header_size: u32 = 32;
    res.extend_from_slice(&(data.len() as u32).to_le_bytes());
    res.extend_from_slice(&header_size.to_le_bytes());
    res.extend_from_slice(&[0xFF, 0xFF]);
    res.extend_from_slice(&kind.to_le_bytes());
    res.extend_from_slice(&[0xFF, 0xFF]);
    res.extend_from_slice(&name.to_le_bytes());
    // Data version, memory flags, language (neutral), version, characteristics.
    res.extend_from_slice(&0u32.to_le_bytes());
    res.extend_from_slice(&flags.to_le_bytes());
    res.extend_from_slice(&0u16.to_le_bytes());
    res.extend_from_slice(&0u32.to_le_bytes());
    res.extend_from_slice(&0u32.to_le_bytes());
    res.extend_from_slice(data);
    while !res.len().is_multiple_of(4) {
        res.push(0);
    }
}
