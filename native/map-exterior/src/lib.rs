#![no_std]

use core::{panic::PanicInfo, ptr::addr_of_mut, slice};

// One 16 x 16 x 4096 chunk volume. All storage is fixed and instance-local;
// the server worker owns the instance and never needs an allocator or host import.
const CAPACITY: usize = 16 * 16 * 4096;
static mut OCCLUDING: [u8; CAPACITY] = [0; CAPACITY];
static mut EXTERIOR: [u8; CAPACITY] = [0; CAPACITY];
static mut QUEUE: [u32; CAPACITY] = [0; CAPACITY];

#[panic_handler]
fn panic(_: &PanicInfo) -> ! { core::arch::wasm32::unreachable() }

#[no_mangle]
pub extern "C" fn map_exterior_abi() -> u32 { 1 }

#[no_mangle]
pub extern "C" fn map_exterior_capacity() -> u32 { CAPACITY as u32 }

#[no_mangle]
pub extern "C" fn map_exterior_input_ptr() -> u32 { addr_of_mut!(OCCLUDING) as *mut u8 as u32 }

#[no_mangle]
pub extern "C" fn map_exterior_output_ptr() -> u32 { addr_of_mut!(EXTERIOR) as *mut u8 as u32 }

#[inline(always)]
fn visit(index: usize, solid: &[u8], exterior: &mut [u8], queue: &mut [u32], tail: &mut usize) {
    if exterior[index] != 0 || solid[index] != 0 { return; }
    // A cell is enqueued once, so tail cannot exceed the bounded volume.
    exterior[index] = 1;
    queue[*tail] = index as u32;
    *tail += 1;
}

/// Six-neighbor exterior reachability, exactly matching the JS mesher's flood.
/// Input is a byte per cell: zero passes air/water/partial blocks, nonzero seals.
/// The host writes all height*256 inputs before calling and copies output before
/// the next call. Invalid scalar arguments leave the prior result untouched.
#[no_mangle]
pub extern "C" fn map_exterior_run(height: u32, at_floor: u32) -> u32 {
    if height > 4096 || at_floor > 1 { return 0; }
    let height = height as usize;
    if height == 0 { return 1; }
    let count = height * 256;
    unsafe {
        let solid = slice::from_raw_parts(addr_of_mut!(OCCLUDING) as *const u8, count);
        let exterior = slice::from_raw_parts_mut(addr_of_mut!(EXTERIOR) as *mut u8, count);
        let queue = slice::from_raw_parts_mut(addr_of_mut!(QUEUE) as *mut u32, count);
        exterior.fill(0);
        let mut head = 0;
        let mut tail = 0;
        let top = (height - 1) * 256;
        for index in 0..256 {
            visit(top + index, solid, exterior, queue, &mut tail);
            if at_floor == 0 { visit(index, solid, exterior, queue, &mut tail); }
        }
        // Unknown neighbor chunks remain conservatively open on every side.
        for y in 0..height {
            let level = y * 256;
            for edge in 0..16 {
                visit(level + edge, solid, exterior, queue, &mut tail);
                visit(level + 240 + edge, solid, exterior, queue, &mut tail);
                visit(level + edge * 16, solid, exterior, queue, &mut tail);
                visit(level + edge * 16 + 15, solid, exterior, queue, &mut tail);
            }
        }
        while head < tail {
            let index = queue[head] as usize;
            head += 1;
            let x = index & 15;
            let z = (index >> 4) & 15;
            if x > 0 { visit(index - 1, solid, exterior, queue, &mut tail); }
            if x < 15 { visit(index + 1, solid, exterior, queue, &mut tail); }
            if z > 0 { visit(index - 16, solid, exterior, queue, &mut tail); }
            if z < 15 { visit(index + 16, solid, exterior, queue, &mut tail); }
            if index >= 256 { visit(index - 256, solid, exterior, queue, &mut tail); }
            if index < top { visit(index + 256, solid, exterior, queue, &mut tail); }
        }
    }
    1
}
