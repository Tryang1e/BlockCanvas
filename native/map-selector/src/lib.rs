#![no_std]

use core::{cmp::Ordering, panic::PanicInfo, ptr::addr_of_mut, slice};

const CAPACITY: usize = 131_072;
const INVALID: u32 = u32::MAX;
static mut COORDINATES: [i32; CAPACITY * 2] = [0; CAPACITY * 2];
static mut HEIGHTS: [f64; CAPACITY * 2] = [0.0; CAPACITY * 2];
static mut PARAMETERS: [f64; 12] = [0.0; 12];
static mut DISTANCES: [f64; CAPACITY] = [0.0; CAPACITY];
static mut ORDER: [u32; CAPACITY] = [0; CAPACITY];
static mut OUTPUT: [f64; CAPACITY * 3] = [0.0; CAPACITY * 3];

#[panic_handler]
fn panic(_: &PanicInfo) -> ! { core::arch::wasm32::unreachable() }

#[no_mangle]
pub extern "C" fn map_selector_abi() -> u32 { 1 }

#[no_mangle]
pub extern "C" fn map_selector_capacity() -> u32 { CAPACITY as u32 }

/// The host owns input writes; all memory is fixed-size and remains worker-local.
#[no_mangle]
pub extern "C" fn map_selector_ptr(kind: u32) -> u32 {
    match kind {
        0 => addr_of_mut!(COORDINATES) as *mut i32 as u32,
        1 => addr_of_mut!(HEIGHTS) as *mut f64 as u32,
        2 => addr_of_mut!(PARAMETERS) as *mut f64 as u32,
        3 => addr_of_mut!(OUTPUT) as *mut f64 as u32,
        _ => INVALID,
    }
}

/// Called only after a complete coordinate manifest is written.
#[no_mangle]
pub extern "C" fn map_selector_reset(count: u32) -> u32 {
    let count = count as usize;
    if count > CAPACITY { return 0; }
    unsafe {
        let coordinates = slice::from_raw_parts(addr_of_mut!(COORDINATES) as *const i32, count * 2);
        if coordinates.iter().any(|&v| !(-1_875_000..=1_875_000).contains(&v)) { return 0; }
        let heights = slice::from_raw_parts_mut(addr_of_mut!(HEIGHTS) as *mut f64, count * 2);
        for pair in heights.chunks_exact_mut(2) { pair[0] = -2050.0; pair[1] = 2050.0; }
    }
    1
}

/// Exact scalar f64 equivalent of visibleSavedChunks. Trigonometry stays in JS.
/// No fused operations, quantization, geometry changes, imports, or allocation.
#[no_mangle]
pub extern "C" fn map_selector_select(count: u32) -> u32 {
    let count = count as usize;
    if count > CAPACITY { return INVALID; }
    unsafe {
        let p = slice::from_raw_parts(addr_of_mut!(PARAMETERS) as *const f64, 12);
        if p.iter().enumerate().any(|(i, &v)| {
            if i == 5 || i == 6 { v.is_nan() || v < 0.0 } else { !v.is_finite() }
        }) { return INVALID; }
        let coordinates = slice::from_raw_parts(addr_of_mut!(COORDINATES) as *const i32, count * 2);
        let heights = slice::from_raw_parts(addr_of_mut!(HEIGHTS) as *const f64, count * 2);
        let distances = slice::from_raw_parts_mut(addr_of_mut!(DISTANCES) as *mut f64, count);
        let order = slice::from_raw_parts_mut(addr_of_mut!(ORDER) as *mut u32, count);
        let mut visible = 0;
        for i in 0..count {
            let x = coordinates[i * 2]; let z = coordinates[i * 2 + 1];
            let min_y = heights[i * 2]; let max_y = heights[i * 2 + 1];
            if !(-1_875_000..=1_875_000).contains(&x) || !(-1_875_000..=1_875_000).contains(&z) ||
                !min_y.is_finite() || !max_y.is_finite() || min_y < -4096.0 || max_y > 4096.0 || min_y > max_y { return INVALID; }
            let a = p[3] * (min_y - p[10]); let b = p[3] * (max_y - p[10]);
            let min_height = a.min(b); let max_height = a.max(b);
            let dx = x as f64 * 16.0 + 8.0 - p[9];
            let dz = z as f64 * 16.0 + 8.0 - p[11];
            let sx = p[0] * dx + p[1] * dz;
            let sy = p[2] * dx + p[4] * dz;
            if sx + p[7] < -p[5] || sx - p[7] > p[5] || sy + max_height + p[8] < -p[6] || sy + min_height - p[8] > p[6] { continue; }
            distances[i] = dx * dx + dz * dz;
            order[visible] = i as u32; visible += 1;
        }
        // Original manifest index reproduces JS stable sorting, including ties at +Infinity.
        order[..visible].sort_unstable_by(|&a, &b| {
            distances[a as usize].partial_cmp(&distances[b as usize]).unwrap_or(Ordering::Equal).then(a.cmp(&b))
        });
        let output = slice::from_raw_parts_mut(addr_of_mut!(OUTPUT) as *mut f64, visible * 3);
        for (target, &index) in order[..visible].iter().enumerate() {
            let index = index as usize;
            output[target * 3] = coordinates[index * 2] as f64;
            output[target * 3 + 1] = coordinates[index * 2 + 1] as f64;
            output[target * 3 + 2] = distances[index];
        }
        visible as u32
    }
}
