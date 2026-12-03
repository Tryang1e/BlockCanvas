// HEX ↔ HSB 변환 공용 유틸 (ThemeColorEditor의 HSB 피커와 동일한 수식)
export function hexToHsb(hex: string): { h: number; s: number; b: number } {
  let c = hex.replace('#', '')
  if (c.length === 3) {
    c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2]
  }
  const r = parseInt(c.substring(0, 2), 16) / 255
  const g = parseInt(c.substring(2, 4), 16) / 255
  const b = parseInt(c.substring(4, 6), 16) / 255

  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  let h = 0
  let s = 0
  const v = max

  const d = max - min
  s = max === 0 ? 0 : d / max

  if (max !== min) {
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    b: Math.round(v * 100)
  }
}

export function hsbToHex(h: number, s: number, b: number): string {
  s /= 100
  b /= 100
  const c = b * s
  const x = c * (1 - Math.abs((h / 60) % 2 - 1))
  const m = b - c
  let r = 0, g = 0, bl = 0

  if (h >= 0 && h < 60) {
    r = c; g = x; bl = 0
  } else if (h >= 60 && h < 120) {
    r = x; g = c; bl = 0
  } else if (h >= 120 && h < 180) {
    r = 0; g = c; bl = x
  } else if (h >= 180 && h < 240) {
    r = 0; g = x; bl = c
  } else if (h >= 240 && h < 300) {
    r = x; g = 0; bl = c
  } else if (h >= 300 && h <= 360) {
    r = c; g = 0; bl = x
  }

  const red = Math.round((r + m) * 255)
  const green = Math.round((g + m) * 255)
  const blue = Math.round((bl + m) * 255)

  const f = (val: number) => Math.max(0, Math.min(255, val)).toString(16).padStart(2, '0')
  return `#${f(red)}${f(green)}${f(blue)}`
}

// rgb(...) / #rgb / #rrggbb 문자열을 #rrggbb 정규형으로 (실패 시 null)
export function normalizeToHex(color: string): string | null {
  if (!color) return null
  const v = color.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(v)) return v
  if (/^#[0-9a-f]{3}$/.test(v)) {
    return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`
  }
  const m = v.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/)
  if (m) {
    const f = (n: string) => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, '0')
    return `#${f(m[1])}${f(m[2])}${f(m[3])}`
  }
  return null
}
