//! BlockCanvas map tile extractor core (ABI 1).
//!
//! Turns a 6x6-chunk window (one 64x64-block tile plus a one-chunk apron) of dense block-state
//! ids into the compact "visible blocks" tile body: for every block of the tile that has at least
//! one face touching exterior space, one 8-byte record (y, palette, face mask, light, biome, flags).
//!
//! The host (Node) reads region files, inflates and parses NBT, maps palettes to global state ids
//! and writes the window into the static buffers below; this module never allocates, has no
//! imports and touches only its own linear memory.
#![no_std]

use core::panic::PanicInfo;
use core::ptr::{addr_of, addr_of_mut};

#[panic_handler]
fn panic(_: &PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const ABI: u32 = 2;
const CW: usize = 6; // window size in chunks
const W: usize = CW * 16; // window size in blocks (96)
const APRON: usize = 16;
const TILE: usize = 64;
const MAX_SECTIONS: usize = 32; // up to 512 blocks of height
const SLOT_MAX: usize = 256 * 16 * MAX_SECTIONS;
const CELLS_MAX: usize = CW * CW * SLOT_MAX;
const OUT_CAP: usize = 18 * 1024 * 1024;
/// Face-light list of one tile (ABI 2): records whose open faces are not all lit like the record.
/// A tile whose list would not fit gets none (its faces then all take the record light).
const FACE_CAP: usize = 2 * 1024 * 1024;

// Registry flag bits (must match scripts/map-extract-registry.mts).
const OCCLUDING: u8 = 1;
const EMPTY: u8 = 2;
const WATERLOGGED: u8 = 8;
const UNKNOWN: u8 = 128;

// Options for mx_build.
const OPT_NO_GROUPS: u32 = 1;
/// By default blocks whose only visible face points down are dropped: a map camera never looks
/// up, so undersides of floating terrain and ceilings would only cost bytes.
const OPT_KEEP_DOWN_ONLY: u32 = 2;

static mut STATES: [u16; CELLS_MAX] = [0; CELLS_MAX];
static mut EXT: [u8; CELLS_MAX] = [0; CELLS_MAX];
static mut QUEUE: [u32; CELLS_MAX] = [0; CELLS_MAX];
static mut PRESENT: [u8; CW * CW] = [0; CW * CW];
static mut SECTION_AIR: [u8; CW * CW * MAX_SECTIONS] = [0; CW * CW * MAX_SECTIONS];
static mut LIGHT_PRESENT: [u8; CW * CW * MAX_SECTIONS] = [0; CW * CW * MAX_SECTIONS];
static mut SKY: [u8; CW * CW * MAX_SECTIONS * 2048] = [0; CW * CW * MAX_SECTIONS * 2048];
static mut BLOCK: [u8; CW * CW * MAX_SECTIONS * 2048] = [0; CW * CW * MAX_SECTIONS * 2048];
static mut BIOME: [u8; CW * CW * MAX_SECTIONS * 64] = [0; CW * CW * MAX_SECTIONS * 64];
static mut FLAGS: [u8; 65536] = [0; 65536];
static mut GROUPS: [u16; 65536] = [0; 65536];
static mut TOP: [i16; W * W] = [0; W * W];
static mut LOW: [i16; W * W] = [0; W * W];
static mut OUT: [u8; OUT_CAP] = [0; OUT_CAP];
static mut FACE_OUT: [u8; FACE_CAP] = [0; FACE_CAP];
static mut COLUMN: [u8; 16 * MAX_SECTIONS * 8] = [0; 16 * MAX_SECTIONS * 8];
static mut LOCAL_OF: [u16; 65536] = [0; 65536];
static mut LOCAL_LIST: [u16; 65536] = [0; 65536];
static mut BIOME_OF: [u16; 256] = [0; 256];
static mut BIOME_LIST: [u8; 256] = [0; 256];
static mut STATS: [u32; 16] = [0; 16];

/// Working view over the static buffers for one build; keeps the hot loops free of `unsafe`.
struct Window<'a> {
    states: &'a [u16],
    ext: &'a mut [u8],
    queue: &'a mut [u32],
    present: &'a [u8],
    section_air: &'a [u8],
    light_present: &'a [u8],
    sky: &'a [u8],
    block: &'a [u8],
    biome: &'a [u8],
    flags: &'a [u8],
    groups: &'a [u16],
    top: &'a mut [i16],
    low: &'a mut [i16],
    h: usize,
    stride: usize,
}

#[inline(always)]
fn slot_of(wx: usize, wz: usize) -> usize {
    (wz >> 4) * CW + (wx >> 4)
}

impl<'a> Window<'a> {
    #[inline(always)]
    fn cell(&self, wx: usize, y: usize, wz: usize) -> usize {
        slot_of(wx, wz) * self.stride + (wx & 15) + ((wz & 15) << 4) + (y << 8)
    }

    #[inline(always)]
    fn passable(&self, state: u16) -> bool {
        self.flags[state as usize] & OCCLUDING == 0
    }

    fn compute_tops(&mut self) {
        let sections = self.h >> 4;
        for wz in 0..W {
            for wx in 0..W {
                let slot = slot_of(wx, wz);
                let mut top: i32 = -1;
                if self.present[slot] != 0 {
                    let mut sec = sections as i32 - 1;
                    'scan: while sec >= 0 {
                        if self.section_air[slot * MAX_SECTIONS + sec as usize] == 0 {
                            let base = sec as usize * 16;
                            let mut yl = 16;
                            while yl > 0 {
                                yl -= 1;
                                let y = base + yl;
                                let s = self.states[self.cell(wx, y, wz)];
                                if s != 0 && self.flags[s as usize] & EMPTY == 0 {
                                    top = y as i32;
                                    break 'scan;
                                }
                            }
                        }
                        sec -= 1;
                    }
                }
                self.top[wz * W + wx] = top as i16;
                self.low[wz * W + wx] = i16::MAX;
            }
        }
    }

    #[inline(always)]
    fn mark(&mut self, wx: usize, y: usize, wz: usize, tail: &mut usize) {
        let i = self.cell(wx, y, wz);
        if self.ext[i] != 0 || !self.passable(self.states[i]) {
            return;
        }
        self.ext[i] = 1;
        self.queue[*tail] = (wx as u32) | ((wz as u32) << 7) | ((y as u32) << 14);
        *tail += 1;
        let c = wz * W + wx;
        if (y as i16) < self.low[c] {
            self.low[c] = y as i16;
        }
    }

    #[inline(always)]
    fn visit(&mut self, wx: usize, y: usize, wz: usize, tail: &mut usize) {
        // Cells above the column top are open sky and implicitly exterior.
        if y as i32 > self.top[wz * W + wx] as i32 {
            return;
        }
        self.mark(wx, y, wz, tail);
    }

    /// Exterior = open cells connected to the sky or to the window border (unknown space).
    fn flood(&mut self) -> (u32, u32) {
        let mut tail = 0usize;
        for wz in 0..W {
            for wx in 0..W {
                let c = wz * W + wx;
                let t = self.top[c] as i32;
                if t < 0 {
                    continue;
                }
                let border = wx == 0 || wz == 0 || wx == W - 1 || wz == W - 1;
                let lo = if border {
                    0
                } else {
                    let m = (self.top[c - 1] as i32)
                        .min(self.top[c + 1] as i32)
                        .min(self.top[c - W] as i32)
                        .min(self.top[c + W] as i32);
                    (m + 1).min(t).max(0)
                };
                let mut y = lo;
                while y <= t {
                    self.mark(wx, y as usize, wz, &mut tail);
                    y += 1;
                }
            }
        }
        let seeds = tail as u32;
        let mut head = 0usize;
        let h = self.h;
        while head < tail {
            let p = self.queue[head];
            head += 1;
            let wx = (p & 127) as usize;
            let wz = ((p >> 7) & 127) as usize;
            let y = (p >> 14) as usize;
            if wx > 0 { self.visit(wx - 1, y, wz, &mut tail); }
            if wx + 1 < W { self.visit(wx + 1, y, wz, &mut tail); }
            if wz > 0 { self.visit(wx, y, wz - 1, &mut tail); }
            if wz + 1 < W { self.visit(wx, y, wz + 1, &mut tail); }
            if y > 0 { self.visit(wx, y - 1, wz, &mut tail); }
            if y + 1 < h { self.visit(wx, y + 1, wz, &mut tail); }
        }
        (seeds, tail as u32)
    }

    #[inline(always)]
    fn exterior(&self, wx: usize, y: usize, wz: usize) -> bool {
        y as i32 > self.top[wz * W + wx] as i32 || self.ext[self.cell(wx, y, wz)] != 0
    }

    /// A face is drawn when the neighbouring cell is exterior and not of the same cull group.
    #[inline(always)]
    fn open(&self, wx: usize, y: usize, wz: usize, group: u16) -> bool {
        if !self.exterior(wx, y, wz) {
            return false;
        }
        group == 0 || self.groups[self.states[self.cell(wx, y, wz)] as usize] != group
    }

    fn light_at(&self, wx: usize, y: usize, wz: usize) -> u8 {
        if y >= self.h {
            return 0xF0;
        }
        let slot = slot_of(wx, wz);
        let sec = y >> 4;
        let present = self.light_present[slot * MAX_SECTIONS + sec];
        let local = (wx & 15) | ((wz & 15) << 4) | ((y & 15) << 8);
        let base = (slot * MAX_SECTIONS + sec) * 2048 + (local >> 1);
        let shift = (local & 1) * 4;
        // Only exterior cells are sampled; without saved light data assume open-sky brightness.
        let sky = if present & 1 != 0 { (self.sky[base] >> shift) & 15 } else { 15 };
        let blk = if present & 2 != 0 { (self.block[base] >> shift) & 15 } else { 0 };
        (sky << 4) | blk
    }

    fn biome_at(&self, wx: usize, y: usize, wz: usize) -> u8 {
        let slot = slot_of(wx, wz);
        let sec = y >> 4;
        let index = (((y & 15) >> 2) << 4) | (((wz & 15) >> 2) << 2) | ((wx & 15) >> 2);
        self.biome[(slot * MAX_SECTIONS + sec) * 64 + index]
    }
}

fn write_varint(out: &mut [u8], mut at: usize, mut value: u32) -> usize {
    loop {
        let byte = (value & 0x7F) as u8;
        value >>= 7;
        if value == 0 {
            out[at] = byte;
            return at + 1;
        }
        out[at] = byte | 0x80;
        at += 1;
    }
}

#[no_mangle]
pub extern "C" fn mx_abi() -> u32 {
    ABI
}

/// Pointers into linear memory for the host. Kinds are part of the ABI.
#[no_mangle]
pub extern "C" fn mx_ptr(kind: u32) -> u32 {
    unsafe {
        (match kind {
            0 => addr_of!(STATES) as usize,
            1 => addr_of!(PRESENT) as usize,
            2 => addr_of!(FLAGS) as usize,
            3 => addr_of!(GROUPS) as usize,
            4 => addr_of!(SKY) as usize,
            5 => addr_of!(BLOCK) as usize,
            6 => addr_of!(LIGHT_PRESENT) as usize,
            7 => addr_of!(BIOME) as usize,
            8 => addr_of!(SECTION_AIR) as usize,
            9 => addr_of!(OUT) as usize,
            10 => addr_of!(LOCAL_LIST) as usize,
            11 => addr_of!(BIOME_LIST) as usize,
            12 => addr_of!(STATS) as usize,
            13 => addr_of!(FACE_OUT) as usize,
            _ => 0,
        }) as u32
    }
}

#[no_mangle]
pub extern "C" fn mx_limits(kind: u32) -> u32 {
    match kind {
        0 => MAX_SECTIONS as u32,
        1 => OUT_CAP as u32,
        2 => CW as u32,
        3 => TILE as u32,
        4 => FACE_CAP as u32,
        _ => 0,
    }
}

/// Builds one tile from the window currently in memory.
/// Returns the byte length of the column data in OUT, or u32::MAX on invalid input/overflow.
/// ABI 2 also writes the tile's face-light list to FACE_OUT: STATS[8] entries, STATS[9] bytes; STATS[10] is 1
/// when the list did not fit (then no list: 0 entries).
#[no_mangle]
pub extern "C" fn mx_build(sections: u32, min_y: i32, options: u32) -> u32 {
    let sections = sections as usize;
    if sections == 0 || sections > MAX_SECTIONS || min_y < -4096 || min_y > 4096 {
        return u32::MAX;
    }
    let h = sections * 16;
    let stride = 256 * h;
    let use_groups = options & OPT_NO_GROUPS == 0;
    let keep_down_only = options & OPT_KEEP_DOWN_ONLY != 0;
    // SAFETY: single-threaded instance; the host does not touch memory during the call.
    let (mut win, out, face_out, column, local_of, local_list, biome_of, biome_list, stats) = unsafe {
        let used = CW * CW * stride;
        let ext_all: &mut [u8; CELLS_MAX] = &mut *addr_of_mut!(EXT);
        let states_all: &[u16; CELLS_MAX] = &*addr_of!(STATES);
        let queue_all: &mut [u32; CELLS_MAX] = &mut *addr_of_mut!(QUEUE);
        let ext = &mut ext_all[..used];
        ext.fill(0);
        (
            Window {
                states: &states_all[..used],
                ext,
                queue: &mut queue_all[..used],
                present: &*addr_of!(PRESENT),
                section_air: &*addr_of!(SECTION_AIR),
                light_present: &*addr_of!(LIGHT_PRESENT),
                sky: &*addr_of!(SKY),
                block: &*addr_of!(BLOCK),
                biome: &*addr_of!(BIOME),
                flags: &*addr_of!(FLAGS),
                groups: &*addr_of!(GROUPS),
                top: &mut *addr_of_mut!(TOP),
                low: &mut *addr_of_mut!(LOW),
                h,
                stride,
            },
            &mut *addr_of_mut!(OUT),
            &mut *addr_of_mut!(FACE_OUT),
            &mut *addr_of_mut!(COLUMN),
            &mut *addr_of_mut!(LOCAL_OF),
            &mut *addr_of_mut!(LOCAL_LIST),
            &mut *addr_of_mut!(BIOME_OF),
            &mut *addr_of_mut!(BIOME_LIST),
            &mut *addr_of_mut!(STATS),
        )
    };

    win.compute_tops();
    let (seeds, marked) = win.flood();

    let mut out_len = 0usize;
    let mut local_count = 0usize;
    let mut biome_count = 0usize;
    let mut records = 0u32;
    let mut faces = 0u32;
    let mut columns = 0u32;
    let mut overflow = false;
    // Face lights (ABI 2): per listed record, a varint gap from the previous listed record (index - previous - 1,
    // the first counts from -1), then the light of each open face in face-mask bit order.
    let mut face_len = 0usize;
    let mut face_entries = 0u32;
    let mut face_overflow = false;
    let mut face_last: i64 = -1;

    'columns: for tz in 0..TILE {
        for tx in 0..TILE {
            let wx = tx + APRON;
            let wz = tz + APRON;
            let c = wz * W + wx;
            let t = win.top[c] as i32;
            let mut count = 0usize;
            if t >= 0 {
                let mut lo = t;
                let neighbours = [c - 1, c + 1, c - W, c + W];
                for &n in neighbours.iter() {
                    lo = lo.min(win.top[n] as i32 + 1);
                    let nl = win.low[n] as i32;
                    if nl != i16::MAX as i32 {
                        lo = lo.min(nl);
                    }
                }
                let own = win.low[c] as i32;
                if own != i16::MAX as i32 {
                    lo = lo.min(own - 1);
                }
                let lo = lo.max(0);
                let mut y = t;
                while y >= lo {
                    let yu = y as usize;
                    let state = win.states[win.cell(wx, yu, wz)];
                    let flag = win.flags[state as usize];
                    if state != 0 && flag & EMPTY == 0 {
                        let group = if use_groups { win.groups[state as usize] } else { 0 };
                        let mut mask = 0u8;
                        if yu + 1 >= h || win.open(wx, yu + 1, wz, group) { mask |= 1; }
                        if yu > 0 && win.open(wx, yu - 1, wz, group) { mask |= 2; }
                        if win.open(wx, yu, wz - 1, group) { mask |= 4; }
                        if win.open(wx, yu, wz + 1, group) { mask |= 8; }
                        if win.open(wx - 1, yu, wz, group) { mask |= 16; }
                        if win.open(wx + 1, yu, wz, group) { mask |= 32; }
                        if mask != 0 && (mask != 2 || keep_down_only) {
                            // Each face is lit by the exterior cell it is seen through; the record keeps the light of
                            // the first open face of up, north, south, west, east, down (format 1 has only that one).
                            let mut face_light = [0u8; 6];
                            if mask & 1 != 0 { face_light[0] = win.light_at(wx, yu + 1, wz); }
                            if mask & 2 != 0 { face_light[1] = win.light_at(wx, yu - 1, wz); }
                            if mask & 4 != 0 { face_light[2] = win.light_at(wx, yu, wz - 1); }
                            if mask & 8 != 0 { face_light[3] = win.light_at(wx, yu, wz + 1); }
                            if mask & 16 != 0 { face_light[4] = win.light_at(wx - 1, yu, wz); }
                            if mask & 32 != 0 { face_light[5] = win.light_at(wx + 1, yu, wz); }
                            let light = if mask & 1 != 0 {
                                face_light[0]
                            } else if mask & 4 != 0 {
                                face_light[2]
                            } else if mask & 8 != 0 {
                                face_light[3]
                            } else if mask & 16 != 0 {
                                face_light[4]
                            } else if mask & 32 != 0 {
                                face_light[5]
                            } else {
                                face_light[1]
                            };
                            let mut differs = false;
                            for bit in 0..6 {
                                if mask & (1 << bit) != 0 && face_light[bit] != light { differs = true; }
                            }
                            if differs && !face_overflow {
                                if face_len + 5 + 6 > FACE_CAP {
                                    face_overflow = true;
                                } else {
                                    let index = (records as usize + count) as i64;
                                    face_len = write_varint(face_out, face_len, (index - face_last - 1) as u32);
                                    for bit in 0..6 {
                                        if mask & (1 << bit) != 0 { face_out[face_len] = face_light[bit]; face_len += 1; }
                                    }
                                    face_entries += 1;
                                    face_last = index;
                                }
                            }
                            let mut local = local_of[state as usize];
                            if local == 0 {
                                local_list[local_count] = state;
                                local_count += 1;
                                local = local_count as u16;
                                local_of[state as usize] = local;
                            }
                            let world_biome = win.biome_at(wx, yu, wz);
                            let mut biome = biome_of[world_biome as usize];
                            if biome == 0 {
                                biome_list[biome_count] = world_biome;
                                biome_count += 1;
                                biome = biome_count as u16;
                                biome_of[world_biome as usize] = biome;
                            }
                            let mut rflags = 0u8;
                            if y == t { rflags |= 1; }
                            if flag & WATERLOGGED != 0 { rflags |= 2; }
                            if flag & UNKNOWN != 0 { rflags |= 4; }
                            let wy = (y + min_y) as i16;
                            let at = count * 8;
                            column[at..at + 2].copy_from_slice(&wy.to_le_bytes());
                            column[at + 2..at + 4].copy_from_slice(&(local - 1).to_le_bytes());
                            column[at + 4] = mask;
                            column[at + 5] = light;
                            column[at + 6] = (biome - 1) as u8;
                            column[at + 7] = rflags;
                            count += 1;
                            faces += mask.count_ones();
                        }
                    }
                    y -= 1;
                }
            }
            if out_len + 5 + count * 8 > OUT_CAP {
                overflow = true;
                break 'columns;
            }
            out_len = write_varint(out, out_len, count as u32);
            out[out_len..out_len + count * 8].copy_from_slice(&column[..count * 8]);
            out_len += count * 8;
            records += count as u32;
            if count > 0 {
                columns += 1;
            }
        }
    }

    // Reset the per-build lookup tables (O(used entries)).
    for i in 0..local_count {
        local_of[local_list[i] as usize] = 0;
    }
    for i in 0..biome_count {
        biome_of[biome_list[i] as usize] = 0;
    }
    stats[0] = records;
    stats[1] = faces;
    stats[2] = local_count as u32;
    stats[3] = biome_count as u32;
    stats[4] = out_len as u32;
    stats[5] = marked;
    stats[6] = seeds;
    stats[7] = columns;
    stats[8] = if face_overflow { 0 } else { face_entries };
    stats[9] = if face_overflow { 0 } else { face_len as u32 };
    stats[10] = face_overflow as u32;
    if overflow { u32::MAX } else { out_len as u32 }
}
