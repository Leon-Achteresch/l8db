use std::path::Path;
use std::sync::mpsc::{sync_channel, Receiver};

const MAX_PIXELS: u64 = 7680 * 4320;

pub struct Picture {
    pub pixels: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub scale: u32,
}

pub fn encode(key: &str, scale: u32, png: &[u8]) -> Vec<u8> {
    [format!("{key}\n{scale}\n").as_bytes(), png].concat()
}

fn decode(bytes: &[u8], key: &str) -> Option<Picture> {
    let rest = bytes.strip_prefix(key.as_bytes())?.strip_prefix(b"\n")?;
    let end = rest.iter().position(|byte| *byte == b'\n')?;
    let scale = std::str::from_utf8(&rest[..end]).ok()?.parse().ok()?;
    let mut decoder = png::Decoder::new(std::io::Cursor::new(&rest[end + 1..]));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let (width, height) = reader.info().size();
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return None;
    }
    let mut raw = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut raw).ok()?;
    let pixels = match info.color_type {
        png::ColorType::Rgb => {
            let mut pixels = vec![255; raw.len() / 3 * 4];
            let (to, from) = (pixels.as_chunks_mut::<4>().0, raw.as_chunks::<3>().0);
            for (to, [red, green, blue]) in to.iter_mut().zip(from) {
                *to = [*blue, *green, *red, 255];
            }
            pixels
        }
        png::ColorType::Rgba => {
            for pixel in raw.as_chunks_mut::<4>().0 {
                *pixel = [pixel[2], pixel[1], pixel[0], 255];
            }
            raw
        }
        _ => return None,
    };
    let first = pixels.first_chunk::<4>()?;
    if pixels.as_chunks::<4>().0.iter().all(|pixel| pixel == first) {
        return None;
    }
    Some(Picture {
        pixels,
        width: info.width,
        height: info.height,
        scale,
    })
}

pub fn load(dir: &Path, key: String) -> Receiver<Option<Picture>> {
    let (sender, receiver) = sync_channel(1);
    let path = dir.join(super::VIEW_FILE);
    std::thread::spawn(move || {
        sender.send(
            std::fs::read(path)
                .ok()
                .and_then(|bytes| decode(&bytes, &key)),
        )
    });
    receiver
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(key: &str, color: png::ColorType, pixels: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
        encoder.set_color(color);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(pixels).unwrap();
        writer.finish().unwrap();
        encode(key, 144, &bytes)
    }

    #[test]
    fn a_saved_picture_only_opens_for_the_same_view() {
        for (color, pixels) in [
            (png::ColorType::Rgb, &[1, 2, 3, 4, 5, 6][..]),
            (png::ColorType::Rgba, &[1, 2, 3, 255, 4, 5, 6, 255][..]),
        ] {
            let bytes = saved("1.2.3 view", color, pixels);
            let picture = decode(&bytes, "1.2.3 view").unwrap();
            assert_eq!(picture.pixels, [3, 2, 1, 255, 6, 5, 4, 255]);
            assert_eq!((picture.width, picture.height, picture.scale), (2, 1, 144));
            assert!(decode(&bytes, "1.2.4 view").is_none());
            assert!(decode(&bytes[..bytes.len() / 2], "1.2.3 view").is_none());
        }
    }

    #[test]
    fn a_full_screen_picture_opens_fast_and_damage_allocates_nothing() {
        const SIZE: (u32, u32) = (2560, 1440);
        let pixels: Vec<u8> = (0..SIZE.1)
            .flat_map(|y| (0..SIZE.0).flat_map(move |x| [x / 40, y / 24, (x ^ y) / 64]))
            .map(|value| value as u8)
            .collect();
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, SIZE.0, SIZE.1);
        encoder.set_color(png::ColorType::Rgb);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        let bytes = encode("view", 96, &png);
        let mut times: Vec<_> = (0..5)
            .map(|_| {
                let started = std::time::Instant::now();
                let picture = decode(&bytes, "view").unwrap();
                assert_eq!(picture.pixels.len(), 2560 * 1440 * 4);
                started.elapsed()
            })
            .collect();
        times.sort();
        println!("2560x1440: median {:?}, slowest {:?}", times[2], times[4]);
        assert!(times[2] < std::time::Duration::from_millis(400));

        let mut huge = bytes.clone();
        let header = bytes.windows(4).position(|name| name == b"IHDR").unwrap() + 4;
        huge[header..header + 8].copy_from_slice(&[0x7f; 8]);
        assert!(decode(&huge, "view").is_none());
    }

    #[test]
    fn an_empty_picture_is_never_shown() {
        let bytes = saved("view", png::ColorType::Rgb, &[9; 6]);
        assert!(decode(&bytes, "view").is_none());
    }
}
