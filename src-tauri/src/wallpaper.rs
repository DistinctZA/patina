//! Use the original file for the desktop picture on the display showing Patina.

use std::{fs, io, path::Path};

use objc2::{AnyThread, MainThreadMarker, rc::Retained};
use objc2_app_kit::{NSImage, NSWindow, NSWorkspace};
use objc2_foundation::{NSString, NSURL};

/// Check the actual file before changing the desktop. An image extension
/// alone doesn't guarantee that macOS can read it.
pub fn image_url(path: &str) -> io::Result<Retained<NSURL>> {
    if !Path::new(path).is_absolute() || !fs::metadata(path)?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Choose an image file"));
    }
    objc2::rc::autoreleasepool(|_| {
        let url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(path), false);
        if !NSImage::initWithContentsOfURL(NSImage::alloc(), &url).is_some_and(|image| image.isValid()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "macOS couldn't read this image",
            ));
        }
        Ok(url)
    })
}

/// NSWorkspace's desktop image methods must run on the main thread.
pub fn set(window: &tauri::Window, url: &NSURL) -> Result<(), String> {
    MainThreadMarker::new().ok_or("Desktop pictures must be set on the main thread")?;
    let raw_window = window.ns_window().map_err(|e| e.to_string())?;
    // Tauri owns this NSWindow for the duration of the main-thread call.
    let window = unsafe { &*raw_window.cast::<NSWindow>() };
    let screen = window.screen().ok_or("Couldn't find Patina's display")?;
    let workspace = NSWorkspace::sharedWorkspace();
    // Keep this display's scaling and positioning. The dictionary comes
    // directly from AppKit and contains only desktop image options.
    let options = workspace.desktopImageOptionsForScreen(&screen).unwrap_or_default();
    unsafe { workspace.setDesktopImageURL_forScreen_options_error(url, &screen, &options) }
        .map_err(|e| format!("Couldn't set the desktop picture. {}", e.localizedDescription()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_ops::StagingDir;

    #[test]
    fn validates_image_contents_and_preserves_the_original_path() {
        let dir = StagingDir::new(&std::env::temp_dir()).unwrap();
        let photo = dir.path.join("海 #1.PNG");
        let path = photo.to_str().unwrap();
        fs::write(&photo, include_bytes!("../icons/32x32.png")).unwrap();
        let url = image_url(path).unwrap();
        assert!(url.isFileURL());
        assert_eq!(url.path().unwrap().to_string(), path);

        fs::write(&photo, b"not a picture").unwrap();
        assert_eq!(image_url(path).unwrap_err().kind(), io::ErrorKind::InvalidData);
        fs::remove_file(&photo).unwrap();
        assert_eq!(image_url(path).unwrap_err().kind(), io::ErrorKind::NotFound);
        assert_eq!(
            image_url(dir.path.to_str().unwrap()).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
    }
}
