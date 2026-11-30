//! Build script.
//!
//! If `DECKLINK_SDK_DIR` points at an unpacked Blackmagic Desktop Video SDK,
//! the C++ DeckLink shim is compiled and the app gets real capture support
//! (`cfg(has_decklink)`). Without it the app still builds, with only the
//! built-in test signal, which is what CI does.

use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    println!("cargo::rerun-if-env-changed=DECKLINK_SDK_DIR");
    println!("cargo::rerun-if-env-changed=MIDL");
    println!("cargo::rerun-if-changed=cpp/decklink_shim.cpp");
    println!("cargo::rerun-if-changed=cpp/decklink_shim.h");
    println!("cargo::rustc-check-cfg=cfg(has_decklink)");

    match env::var_os("DECKLINK_SDK_DIR") {
        Some(dir) if !dir.is_empty() => {
            build_decklink(Path::new(&dir));
            println!("cargo::rustc-cfg=has_decklink");
        }
        _ => println!(
            "cargo::warning=DECKLINK_SDK_DIR is not set: building without DeckLink support (test signal only)"
        ),
    }

    tauri_build::build();
}

fn build_decklink(sdk: &Path) {
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap();
    let platform_dir = match target_os.as_str() {
        "windows" => "Win",
        "macos" => "Mac",
        "linux" => "Linux",
        other => panic!("DeckLink is not supported on {other}"),
    };

    // Accept either the SDK root or the platform include directory itself.
    let include = [sdk.join(platform_dir).join("include"), sdk.to_path_buf()]
        .into_iter()
        .find(|p| p.join("DeckLinkAPI.h").exists() || p.join("DeckLinkAPI.idl").exists())
        .unwrap_or_else(|| {
            panic!(
                "DECKLINK_SDK_DIR={} does not look like the DeckLink SDK: expected {}/include/DeckLinkAPI.{}",
                sdk.display(),
                platform_dir,
                if target_os == "windows" { "idl" } else { "h" }
            )
        });
    println!("cargo::rerun-if-changed={}", include.display());

    // SDK 14.3+ moved frame buffer access to IDeckLinkVideoBuffer.
    let has_video_buffer = std::fs::read_dir(&include)
        .map(|entries| {
            entries.filter_map(|e| e.ok()).any(|e| {
                let p = e.path();
                matches!(p.extension().and_then(|x| x.to_str()), Some("h" | "idl"))
                    && std::fs::read_to_string(&p).map(|t| t.contains("IDeckLinkVideoBuffer")).unwrap_or(false)
            })
        })
        .unwrap_or(false);

    let mut build = cc::Build::new();
    build
        .cpp(true)
        .std("c++17")
        .file("cpp/decklink_shim.cpp")
        .include("cpp")
        .include(&include)
        .define("DL_HAS_VIDEO_BUFFER", if has_video_buffer { "1" } else { "0" });

    match target_os.as_str() {
        "windows" => {
            let out = PathBuf::from(env::var("OUT_DIR").unwrap());
            run_midl(&include, &out);
            build.include(&out);
            cc::Build::new().file(out.join("DeckLinkAPI_i.c")).include(&out).compile("decklink_iid");
            println!("cargo::rustc-link-lib=ole32");
            println!("cargo::rustc-link-lib=oleaut32");
        }
        "macos" => {
            build.file(include.join("DeckLinkAPIDispatch.cpp"));
            println!("cargo::rustc-link-lib=framework=CoreFoundation");
        }
        _ => {
            build.file(include.join("DeckLinkAPIDispatch.cpp"));
            println!("cargo::rustc-link-lib=dl");
            println!("cargo::rustc-link-lib=pthread");
        }
    }
    build.compile("decklink_shim");
}

/// On Windows the SDK ships only an IDL file; MIDL turns it into a C++
/// header (DeckLinkAPI_h.h) and the interface IDs (DeckLinkAPI_i.c).
fn run_midl(include: &Path, out: &Path) {
    let target = env::var("TARGET").unwrap();
    let midl = find_midl().unwrap_or_else(|| {
        panic!(
            "midl.exe not found. Install the Windows SDK (Visual Studio Installer → 'Desktop development with C++'), \
             set MIDL=<path to midl.exe>, or build from the 'x64 Native Tools Command Prompt for VS'."
        )
    });

    let mut cmd = Command::new(&midl);
    // MIDL needs cl.exe (preprocessor) and the Windows SDK IDL includes.
    if let Some(cl) = cc::windows_registry::find_tool(&target, "cl.exe") {
        let mut path_var = env::var_os("PATH").unwrap_or_default();
        for (k, v) in cl.env() {
            if k.eq_ignore_ascii_case("PATH") {
                path_var = v.clone();
            } else {
                cmd.env(k, v);
            }
        }
        let mut paths: Vec<PathBuf> = cl.path().parent().map(|p| vec![p.to_path_buf()]).unwrap_or_default();
        paths.extend(env::split_paths(&path_var));
        cmd.env("PATH", env::join_paths(paths).unwrap());
    }

    let arch = if target.starts_with("aarch64") { "arm64" } else { "x64" };
    cmd.args(["/nologo", "/env", arch, "/h", "DeckLinkAPI_h.h", "/iid", "DeckLinkAPI_i.c", "/tlb", "DeckLinkAPI.tlb", "/out"])
        .arg(out)
        .arg("/I")
        .arg(include)
        .arg(include.join("DeckLinkAPI.idl"));

    let status = cmd.status().unwrap_or_else(|e| panic!("failed to run {}: {e}", midl.display()));
    if !status.success() {
        panic!("midl.exe failed on DeckLinkAPI.idl (exit {status}). Try building from the 'x64 Native Tools Command Prompt for VS'.");
    }
}

fn find_midl() -> Option<PathBuf> {
    if let Some(p) = env::var_os("MIDL") {
        return Some(PathBuf::from(p));
    }
    if let Some(path) = env::var_os("PATH") {
        if let Some(p) = env::split_paths(&path).map(|d| d.join("midl.exe")).find(|p| p.exists()) {
            return Some(p);
        }
    }
    let kits = PathBuf::from(r"C:\Program Files (x86)\Windows Kits\10\bin");
    let mut versions: Vec<PathBuf> = std::fs::read_dir(&kits)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.join("x64").join("midl.exe").exists())
        .collect();
    versions.sort();
    versions.pop().map(|v| v.join("x64").join("midl.exe"))
}
