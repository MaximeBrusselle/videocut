use crate::ffmpeg::command;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter};

/// Official FFmpeg download page (it lists the Windows builds).
const DOWNLOAD_PAGE: &str = "https://ffmpeg.org/download.html#build-windows";
/// "Essentials" Windows build linked from ffmpeg.org (includes libx264/libx265/libvpx/libsvtav1).
const BUILD_URL: &str = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";

/// Where the in-app install keeps `ffmpeg.exe` and `ffprobe.exe`.
pub fn install_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("videocut").join("ffmpeg")
}

fn windows_root() -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:/Windows".into()))
}

/// A Windows system tool by full path, so a same-named tool earlier on PATH cannot shadow it.
fn system_tool(name: &str) -> PathBuf {
    let root = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:/Windows".into()));
    root.join("System32").join(name)
}

fn hidden(mut cmd: Command) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.stdin(Stdio::null());
    cmd
}

/// True when both `ffmpeg` and `ffprobe` start (from the install dir or PATH).
pub fn available() -> bool {
    ["ffmpeg", "ffprobe"].iter().all(|tool| {
        command(tool)
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    })
}

fn run(mut cmd: Command, what: &str) -> Result<(), String> {
    let out = cmd.output().map_err(|e| format!("{what}: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Err(format!("{what} failed: {}", err.trim()))
    }
}

/// Finds `name` anywhere below `dir`.
fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file(&path, name) {
                return Some(found);
            }
        } else if path.file_name().is_some_and(|n| n.eq_ignore_ascii_case(name)) {
            return Some(path);
        }
    }
    None
}

/// Downloads FFmpeg with Windows' own curl/tar and installs it to `install_dir()`.
pub fn install(app: &AppHandle) -> Result<(), String> {
    let work = std::env::temp_dir().join(format!("videocut-ffmpeg-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let result = install_in(app, &work);
    let _ = std::fs::remove_dir_all(&work);
    result
}

fn install_in(app: &AppHandle, work: &Path) -> Result<(), String> {
    let zip = work.join("ffmpeg.zip");
    let mut curl = hidden(Command::new(system_tool("curl.exe")));
    curl.args(["-L", "--fail", "--silent", "--show-error", "-o"]).arg(&zip).arg(BUILD_URL);
    run(curl, "Downloading FFmpeg")?;

    let _ = app.emit("ffmpeg-install", "extracting");
    let unpacked = work.join("unpacked");
    std::fs::create_dir_all(&unpacked).map_err(|e| e.to_string())?;
    let mut tar = hidden(Command::new(system_tool("tar.exe")));
    tar.arg("-xf").arg(&zip).arg("-C").arg(&unpacked);
    run(tar, "Unpacking FFmpeg")?;

    let dir = install_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for tool in ["ffmpeg.exe", "ffprobe.exe"] {
        let src = find_file(&unpacked, tool).ok_or_else(|| format!("{tool} is missing from the download"))?;
        let tmp = dir.join(format!("{tool}.tmp"));
        std::fs::copy(&src, &tmp).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, dir.join(tool)).map_err(|e| e.to_string())?;
    }
    if available() {
        Ok(())
    } else {
        Err("FFmpeg was installed but does not start".into())
    }
}

/// Opens the official FFmpeg download page in the default browser.
pub fn open_download_page() -> Result<(), String> {
    hidden(Command::new(windows_root().join("explorer.exe")))
        .arg(DOWNLOAD_PAGE)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_nested_file() {
        let dir = std::env::temp_dir().join(format!("videocut-find-{}", std::process::id()));
        let nested = dir.join("a").join("bin");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("ffmpeg.exe"), b"x").unwrap();
        assert_eq!(find_file(&dir, "FFMPEG.EXE"), Some(nested.join("ffmpeg.exe")));
        assert_eq!(find_file(&dir, "ffprobe.exe"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
