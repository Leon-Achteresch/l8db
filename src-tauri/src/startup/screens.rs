use tauri::Monitor;

use super::Place;

pub fn unit(scale: f64) -> f64 {
    if cfg!(windows) {
        1.0
    } else {
        scale
    }
}

pub fn place_of(monitor: &Monitor) -> Place {
    let unit = unit(monitor.scale_factor());
    let position = monitor.position().to_logical::<f64>(unit);
    let size = monitor.size().to_logical::<f64>(unit);
    Place {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    }
}
