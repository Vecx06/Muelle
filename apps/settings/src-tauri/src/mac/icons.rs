//! The `icon` protocol: app icons and file thumbnails for Launchpad,
//! Spotlight and stacks, as PNG images the pages load like any picture
//! (`http://icon.localhost/<key>`), only when they come into view.
//!
//! Keys: `app/<size>/<app id>` and `file/<size>/<path>`. A few worker
//! threads, each with COM, ask the shell; results stay in memory, and app
//! icons also on disk (Muelle's icon cache), so Launchpad opens instantly
//! the second time.

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Mutex, OnceLock,
        mpsc::{Receiver, Sender, channel},
    },
    thread,
};

use muelle_shell::{icon_cache::IconCache, icons::IconImage};
use tauri::{UriSchemeResponder, http};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};

const WORKERS: usize = 3;
/// About 20 MB of PNGs at most.
const CACHE_ENTRIES: usize = 900;
const MAX_SIZE: u32 = 256;

type Job = (String, UriSchemeResponder);

struct Cache {
    images: HashMap<String, Arc<Vec<u8>>>,
    order: VecDeque<String>,
}

impl Cache {
    fn get(&self, key: &str) -> Option<Arc<Vec<u8>>> {
        self.images.get(key).cloned()
    }

    fn put(&mut self, key: String, png: Arc<Vec<u8>>) {
        if self.images.insert(key.clone(), png).is_none() {
            self.order.push_back(key);
        }
        while self.order.len() > CACHE_ENTRIES {
            if let Some(old) = self.order.pop_front() {
                self.images.remove(&old);
            }
        }
    }
}

fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(|| {
        Mutex::new(Cache {
            images: HashMap::new(),
            order: VecDeque::new(),
        })
    })
}

fn queue() -> &'static Mutex<Sender<Job>> {
    static QUEUE: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();
    QUEUE.get_or_init(|| {
        let (sender, receiver) = channel::<Job>();
        let receiver = Arc::new(Mutex::new(receiver));
        for index in 0..WORKERS {
            let receiver = Arc::clone(&receiver);
            let _ = thread::Builder::new()
                .name(format!("muelle-icons-{index}"))
                .spawn(move || work(&receiver));
        }
        Mutex::new(sender)
    })
}

fn work(receiver: &Mutex<Receiver<Job>>) {
    // SAFETY: COM for this worker thread, for its whole life.
    let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let icons = IconCache::default();
    loop {
        let job = match receiver.lock() {
            Ok(receiver) => receiver.recv(),
            Err(_) => return,
        };
        let Ok((key, responder)) = job else {
            return;
        };
        let png = cache()
            .lock()
            .ok()
            .and_then(|cache| cache.get(&key))
            .or_else(|| {
                let png = Arc::new(render(&icons, &key)?);
                if let Ok(mut cache) = cache().lock() {
                    cache.put(key.clone(), Arc::clone(&png));
                }
                Some(png)
            });
        responder.respond(response(png));
    }
}

fn response(png: Option<Arc<Vec<u8>>>) -> http::Response<Vec<u8>> {
    let builder = http::Response::builder().header("Access-Control-Allow-Origin", "*");
    match png {
        Some(png) => builder
            .status(200)
            .header("Content-Type", "image/png")
            .header("Cache-Control", "max-age=600")
            .body(png.as_ref().clone()),
        None => builder.status(404).body(Vec::new()),
    }
    .unwrap_or_default()
}

/// Answers a request of the `icon` protocol (registered in `main`).
pub fn handle(request: &http::Request<Vec<u8>>, responder: UriSchemeResponder) {
    let key = decode(request.uri().path().trim_start_matches('/'));
    if let Some(png) = cache().lock().ok().and_then(|cache| cache.get(&key)) {
        responder.respond(response(Some(png)));
        return;
    }
    let sent = queue()
        .lock()
        .ok()
        .map(|queue| queue.send((key, responder)));
    if let Some(Err(error)) = sent {
        // The workers are gone: answer here rather than leave the page waiting.
        let (_, responder) = error.0;
        responder.respond(response(None));
    }
}

/// Percent-decoding, as `convertFileSrc` encodes the whole key.
#[must_use]
pub fn decode(text: &str) -> String {
    fn hex(byte: u8) -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            b'A'..=b'F' => Some(byte - b'A' + 10),
            _ => None,
        }
    }
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let pair = (bytes[index] == b'%')
            .then(|| Some((hex(*bytes.get(index + 1)?)?, hex(*bytes.get(index + 2)?)?)))
            .flatten();
        if let Some((high, low)) = pair {
            out.push(high << 4 | low);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `(kind, size, target)` from a key like `app/128/shell:AppsFolder\…`.
#[must_use]
pub fn parse(key: &str) -> Option<(&str, u32, &str)> {
    let mut parts = key.splitn(3, '/');
    let kind = parts.next()?;
    let size = parts.next()?.parse::<u32>().ok()?.clamp(16, MAX_SIZE);
    let target = parts.next()?;
    (!target.is_empty()).then_some((kind, size, target))
}

fn render(icons: &IconCache, key: &str) -> Option<Vec<u8>> {
    let (kind, size, target) = parse(key)?;
    let image = match kind {
        "app" => {
            let icon = icons.get(target, size).ok()?.icon;
            // An old program with only small icons comes back tiny in the
            // middle of the large image, often on a grey square: its own
            // largest small icon, enlarged, looks like the others instead.
            if size > SMALL_ICON && looks_small(&icon) {
                icons
                    .get(target, SMALL_ICON)
                    .ok()
                    .map_or(icon, |small| enlarge(&small.icon, size))
            } else {
                icon
            }
        }
        "file" => muelle_shell::icons::path_thumbnail(target, size)?,
        _ => return None,
    };
    encode(&image)
}

/// The size old programs' icons go up to.
const SMALL_ICON: u32 = 48;

/// Whether the solid part of a large icon fills at most half its side: a
/// small icon set in the middle of a large image.
#[must_use]
pub fn looks_small(image: &IconImage) -> bool {
    let (width, height) = (image.width as usize, image.height as usize);
    if width == 0 || height == 0 || image.bgra.len() < width * height * 4 {
        return false;
    }
    let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
    for y in 0..height {
        for x in 0..width {
            if image.bgra[(y * width + x) * 4 + 3] >= 200 {
                left = left.min(x);
                right = right.max(x + 1);
                top = top.min(y);
                bottom = bottom.max(y + 1);
            }
        }
    }
    // Nothing solid at all (a glassy icon): leave it as it is.
    if right <= left || bottom <= top {
        return false;
    }
    (right - left).max(bottom - top) * 2 <= width.max(height)
}

/// `image` scaled to `side`×`side` pixels with bilinear filtering (correct on
/// premultiplied pixels).
#[must_use]
pub fn enlarge(image: &IconImage, side: u32) -> IconImage {
    let (width, height) = (image.width as usize, image.height as usize);
    let out_side = side as usize;
    let mut bgra = vec![0u8; out_side * out_side * 4];
    if width == 0 || height == 0 || image.bgra.len() < width * height * 4 {
        return IconImage {
            width: side,
            height: side,
            bgra,
        };
    }
    let sample =
        |x: usize, y: usize, channel: usize| f32::from(image.bgra[(y * width + x) * 4 + channel]);
    for y in 0..out_side {
        let source_y = ((y as f32 + 0.5) * height as f32 / out_side as f32 - 0.5)
            .clamp(0.0, (height - 1) as f32);
        let (y0, fy) = (source_y.floor() as usize, source_y.fract());
        let y1 = (y0 + 1).min(height - 1);
        for x in 0..out_side {
            let source_x = ((x as f32 + 0.5) * width as f32 / out_side as f32 - 0.5)
                .clamp(0.0, (width - 1) as f32);
            let (x0, fx) = (source_x.floor() as usize, source_x.fract());
            let x1 = (x0 + 1).min(width - 1);
            for channel in 0..4 {
                let top = sample(x0, y0, channel) * (1.0 - fx) + sample(x1, y0, channel) * fx;
                let bottom = sample(x0, y1, channel) * (1.0 - fx) + sample(x1, y1, channel) * fx;
                bgra[(y * out_side + x) * 4 + channel] =
                    (top * (1.0 - fy) + bottom * fy).round() as u8;
            }
        }
    }
    IconImage {
        width: side,
        height: side,
        bgra,
    }
}

/// A shell image (BGRA, premultiplied) as PNG (RGBA, straight alpha).
#[must_use]
pub fn encode(image: &IconImage) -> Option<Vec<u8>> {
    let mut rgba = image.bgra.clone();
    for pixel in rgba.as_chunks_mut::<4>().0 {
        let alpha = u32::from(pixel[3]);
        pixel.swap(0, 2);
        for value in &mut pixel[..3] {
            *value = (u32::from(*value) * 255)
                .checked_div(alpha)
                .unwrap_or(0)
                .min(255) as u8;
        }
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, image.width, image.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_decoded_like_convert_file_src_encodes_them() {
        assert_eq!(
            decode(
                "app%2F128%2Fshell%3AAppsFolder%5CMicrosoft.WindowsCalculator_8wekyb3d8bbwe!App"
            ),
            "app/128/shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"
        );
        assert_eq!(
            decode("file%2F64%2FC%3A%5CUsers%5Cv%5CM%C3%BAsica"),
            "file/64/C:\\Users\\v\\Música"
        );
        assert_eq!(decode("100%"), "100%");
    }

    #[test]
    fn keys_give_kind_size_and_target() {
        assert_eq!(
            parse("app/128/shell:AppsFolder\\X!App"),
            Some(("app", 128, "shell:AppsFolder\\X!App"))
        );
        assert_eq!(
            parse("file/9999/C:\\a.png"),
            Some(("file", MAX_SIZE, "C:\\a.png"))
        );
        assert_eq!(parse("file/64/"), None);
        assert_eq!(parse("app/big/x"), None);
    }

    fn square(side: u32, solid: std::ops::Range<u32>) -> IconImage {
        let mut bgra = vec![0u8; (side * side * 4) as usize];
        for y in solid.clone() {
            for x in solid.clone() {
                let at = ((y * side + x) * 4) as usize;
                bgra[at..at + 4].copy_from_slice(&[40, 80, 160, 255]);
            }
        }
        IconImage {
            width: side,
            height: side,
            bgra,
        }
    }

    #[test]
    fn a_small_icon_in_a_large_image_is_told_apart() {
        assert!(looks_small(&square(256, 104..152)));
        assert!(!looks_small(&square(256, 16..240)));
        assert!(!looks_small(&square(256, 0..0)));
    }

    #[test]
    fn enlarging_keeps_colours_and_fills_the_side() {
        let big = enlarge(&square(48, 0..48), 256);
        assert_eq!(
            (big.width, big.height, big.bgra.len()),
            (256, 256, 256 * 256 * 4)
        );
        assert_eq!(&big.bgra[..4], &[40, 80, 160, 255]);
        assert!(!looks_small(&big));
    }

    #[test]
    fn encoding_unpremultiplies_and_swaps_channels() -> Result<(), png::DecodingError> {
        // One half-transparent pure blue pixel, premultiplied BGRA.
        let image = IconImage {
            width: 1,
            height: 1,
            bgra: vec![128, 0, 0, 128],
        };
        let Some(bytes) = encode(&image) else {
            panic!("no se pudo codificar");
        };
        let decoder = png::Decoder::new(std::io::Cursor::new(bytes));
        let mut reader = decoder.read_info()?;
        let mut pixel = vec![0; reader.output_buffer_size().unwrap_or(4)];
        reader.next_frame(&mut pixel)?;
        assert_eq!(&pixel[..4], &[0, 0, 255, 128]);
        Ok(())
    }
}
