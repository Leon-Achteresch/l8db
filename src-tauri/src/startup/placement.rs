use tauri::utils::config::WindowConfig;
use tauri::{PhysicalPosition, Runtime, WebviewWindow};

use super::{Geometry, Place};

const FRAME: f64 = 8.0;

fn opened_on(x: f64, y: f64, screens: &[(Place, f64)]) -> Option<usize> {
    screens
        .iter()
        .enumerate()
        .filter_map(|(index, (screen, scale))| {
            let (x, y) = (x * scale, y * scale);
            let inside = screen.x <= x + FRAME
                && x <= screen.x + screen.width
                && screen.y <= y
                && y <= screen.y + screen.height;
            inside.then(|| (index, (x - screen.x).hypot(y - screen.y)))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(index, _)| index)
}

pub fn apply(config: &mut WindowConfig, place: Place, screens: &[(Place, f64)]) {
    let target = screens
        .iter()
        .enumerate()
        .max_by(|(_, a), (_, b)| place.shared_with(&a.0).total_cmp(&place.shared_with(&b.0)));
    let Some((index, (_, scale))) = target else {
        return;
    };
    let (x, y) = (place.x / scale, place.y / scale);
    config.center = false;
    config.x = Some(x);
    config.y = Some(y);
    config.width = place.width / scale;
    config.height = place.height / scale;
    if opened_on(x, y, screens) != Some(index) {
        config.visible = false;
        config.maximized = false;
    }
}

pub fn settle<R: Runtime>(window: &WebviewWindow<R>, geometry: Geometry) -> tauri::Result<()> {
    if let Some(place) = geometry.place {
        window.set_position(PhysicalPosition::new(place.x, place.y))?;
    }
    if geometry.maximized {
        window.maximize()?;
    }
    window.show()?;
    window.set_focus()
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIRST: Place = Place {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1080.0,
    };
    const SECOND: Place = Place {
        x: 1920.0,
        y: 0.0,
        width: 3840.0,
        height: 2160.0,
    };
    const SCREENS: [(Place, f64); 2] = [(FIRST, 1.0), (SECOND, 1.5)];

    fn at(x: f64, y: f64) -> Place {
        Place {
            x,
            y,
            width: 1200.0,
            height: 900.0,
        }
    }

    fn opened(place: Place) -> WindowConfig {
        let mut config = WindowConfig {
            maximized: true,
            ..WindowConfig::default()
        };
        apply(&mut config, place, &SCREENS);
        config
    }

    #[test]
    fn a_window_opens_on_its_own_screen_with_different_scales() {
        let second = opened(at(2100.0, 150.0));
        assert_eq!((second.x, second.y), (Some(1400.0), Some(100.0)));
        assert_eq!((second.width, second.height), (800.0, 600.0));
        assert!(second.visible && second.maximized);
        let first = opened(at(100.0, 60.0));
        assert_eq!((first.x, first.width), (Some(100.0), 1200.0));
        assert!(first.visible);
    }

    #[test]
    fn a_window_stays_hidden_until_it_is_moved_when_the_screen_is_ambiguous() {
        let config = opened(at(1400.0, 100.0));
        assert!(!config.visible && !config.maximized);
    }
}
