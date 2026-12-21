// Small Windows helpers through koffi (already a dependency of Opensky).
// Coordinates are physical pixels on the primary display.
import * as opensky from "./opensky.mjs";

let api = null;

function load() {
  if (api) return api;
  const ffi = opensky.koffi();
  const user32 = ffi.load("user32.dll");
  const kernel32 = ffi.load("kernel32.dll");
  const dwmapi = ffi.load("dwmapi.dll");
  const gdi32 = ffi.load("gdi32.dll");
  ffi.struct("TellPCPOINT", { x: "int32_t", y: "int32_t" });
  ffi.struct("TellPCRECT", { left: "int32_t", top: "int32_t", right: "int32_t", bottom: "int32_t" });
  api = {
    metric: user32.func("int GetSystemMetrics(int)"),
    cursorPos: user32.func("int GetCursorPos(_Out_ TellPCPOINT *)"),
    foreground: user32.func("intptr_t GetForegroundWindow()"),
    windowRect: user32.func("int GetWindowRect(intptr_t, _Out_ TellPCRECT *)"),
    topWindow: user32.func("intptr_t GetTopWindow(intptr_t)"),
    nextWindow: user32.func("intptr_t GetWindow(intptr_t, uint32_t)"),
    visible: user32.func("int IsWindowVisible(intptr_t)"),
    iconic: user32.func("int IsIconic(intptr_t)"),
    owner: user32.func("intptr_t GetWindow(intptr_t, uint32_t)"),
    titleLength: user32.func("int GetWindowTextLengthW(intptr_t)"),
    title: user32.func("int GetWindowTextW(intptr_t, _Out_ uint8_t *, int)"),
    threadOf: user32.func("uint32_t GetWindowThreadProcessId(intptr_t, void *)"),
    attach: user32.func("int AttachThreadInput(uint32_t, uint32_t, int)"),
    show: user32.func("int ShowWindow(intptr_t, int)"),
    toTop: user32.func("int BringWindowToTop(intptr_t)"),
    setForeground: user32.func("int SetForegroundWindow(intptr_t)"),
    thisThread: kernel32.func("uint32_t GetCurrentThreadId()"),
    dwmAttribute: dwmapi.func("int32_t DwmGetWindowAttribute(intptr_t, uint32_t, _Out_ uint8_t *, uint32_t)"),
    processOf: user32.func("uint32_t GetWindowThreadProcessId(intptr_t, _Out_ uint32_t *)"),
    openProcess: kernel32.func("intptr_t OpenProcess(uint32_t, int, uint32_t)"),
    imageName: kernel32.func("int QueryFullProcessImageNameW(intptr_t, uint32_t, _Out_ uint8_t *, _Inout_ uint32_t *)"),
    closeHandle: kernel32.func("int CloseHandle(intptr_t)"),
    // Screen capture with GDI: a direct copy of the screen's pixels.
    getDC: user32.func("intptr_t GetDC(intptr_t)"),
    releaseDC: user32.func("int ReleaseDC(intptr_t, intptr_t)"),
    memoryDC: gdi32.func("intptr_t CreateCompatibleDC(intptr_t)"),
    bitmap: gdi32.func("intptr_t CreateCompatibleBitmap(intptr_t, int, int)"),
    select: gdi32.func("intptr_t SelectObject(intptr_t, intptr_t)"),
    blit: gdi32.func("int BitBlt(intptr_t, int, int, int, int, intptr_t, int, int, uint32_t)"),
    bits: gdi32.func("int GetDIBits(intptr_t, intptr_t, uint32_t, uint32_t, _Out_ uint8_t *, _Inout_ uint8_t *, uint32_t)"),
    deleteObject: gdi32.func("int DeleteObject(intptr_t)"),
    deleteDC: gdi32.func("int DeleteDC(intptr_t)"),
    // Hiding the system pointer while TellPC draws its own.
    createCursor: user32.func("intptr_t CreateCursor(intptr_t, int, int, int, int, uint8_t *, uint8_t *)"),
    copyIcon: user32.func("intptr_t CopyIcon(intptr_t)"),
    destroyCursor: user32.func("int DestroyCursor(intptr_t)"),
    setSystemCursor: user32.func("int SetSystemCursor(intptr_t, uint32_t)"),
    systemParameters: user32.func("int SystemParametersInfoW(uint32_t, uint32_t, void *, uint32_t)"),
  };
  return api;
}

const SRCCOPY = 0x00cc0020;
const CAPTUREBLT = 0x40000000;

// Copies part of the screen and returns its pixels as BGRA, top row first,
// fully opaque. A region of the 1920x1080 primary display takes a few ms.
export function capturePixels({ x, y, width, height }) {
  const w = load();
  const screenDC = w.getDC(0);
  if (!screenDC) throw Error("Windows didn't give access to the screen.");
  const memory = w.memoryDC(screenDC);
  const bmp = w.bitmap(screenDC, width, height);
  const previous = w.select(memory, bmp);
  try {
    if (!w.blit(memory, 0, 0, width, height, screenDC, x, y, SRCCOPY | CAPTUREBLT))
      throw Error("Windows couldn't copy the screen.");
    w.select(memory, previous); // GetDIBits needs the bitmap unselected
    const info = Buffer.alloc(44);
    info.writeUInt32LE(40, 0); // biSize
    info.writeInt32LE(width, 4);
    info.writeInt32LE(-height, 8); // negative: top row first
    info.writeUInt16LE(1, 12); // planes
    info.writeUInt16LE(32, 14); // bits per pixel
    const pixels = Buffer.alloc(width * height * 4);
    if (w.bits(memory, bmp, 0, height, pixels, info, 0) !== height)
      throw Error("Windows couldn't read the screen pixels.");
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    return pixels;
  } finally {
    w.select(memory, previous);
    w.deleteObject(bmp);
    w.deleteDC(memory);
    w.releaseDC(0, screenDC);
  }
}

// The focused app as Opensky's rules name it, for example { id: "notepad.exe" }.
export function focusedApp() {
  const w = load();
  const h = w.foreground();
  if (!h) return null;
  const pid = [0];
  w.processOf(h, pid);
  if (!pid[0]) return null;
  const process = w.openProcess(0x1000, 0, pid[0]); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!process) return null;
  try {
    const buffer = Buffer.alloc(1024);
    const size = [512];
    if (!w.imageName(process, 0, buffer, size)) return null;
    const full = buffer.toString("utf16le", 0, size[0] * 2);
    return { id: full.split("\\").pop().toLowerCase() };
  } finally {
    w.closeHandle(process);
  }
}

const GW_HWNDNEXT = 2;
const GW_OWNER = 4;
const DWMWA_CLOAKED = 14;
const SW_RESTORE = 9;

export function bounds() {
  const w = load();
  return { x: 0, y: 0, width: w.metric(0), height: w.metric(1) };
}

export function cursor() {
  const p = {};
  if (!load().cursorPos(p)) throw Error("Windows could not read the pointer.");
  return { x: p.x, y: p.y };
}

export function focused() {
  const handle = load().foreground();
  return handle ? String(handle) : null;
}

export function windowTitle(handle) {
  const w = load();
  const h = Number(handle);
  if (!h) return "";
  const length = Math.min(w.titleLength(h), 300);
  if (length <= 0) return "";
  const buffer = Buffer.alloc((length + 1) * 2);
  const copied = w.title(h, buffer, length + 1);
  return buffer.toString("utf16le", 0, copied * 2);
}

function cloaked(h) {
  const out = Buffer.alloc(4);
  return load().dwmAttribute(h, DWMWA_CLOAKED, out, 4) === 0 && out.readUInt32LE(0) !== 0;
}

// Visible, titled, unowned top-level windows: the ones a person would call "windows".
export function appWindows() {
  const w = load();
  const found = [];
  for (let h = w.topWindow(0), n = 0; h && n < 2000; h = w.nextWindow(h, GW_HWNDNEXT), n++) {
    if (!w.visible(h) || w.owner(h, GW_OWNER) || w.titleLength(h) <= 0 || cloaked(h)) continue;
    found.push(Number(h));
  }
  return found;
}

// Windows only lets the foreground app hand over focus. Joining its input
// queue for a moment makes the switch allowed, without sending any input.
export function bringToFront(handle) {
  const w = load();
  const h = Number(handle);
  const current = w.foreground();
  const me = w.thisThread();
  const theirs = current ? w.threadOf(current, null) : 0;
  const joined = theirs && theirs !== me ? w.attach(me, theirs, 1) : 0;
  try {
    if (w.iconic(h)) w.show(h, SW_RESTORE);
    w.toTop(h);
    w.setForeground(h);
  } finally {
    if (joined) w.attach(me, theirs, 0);
  }
  return Number(w.foreground()) === h;
}

// After launching an app, wait for its new window and bring it forward.
export async function focusNewWindow(before, { timeout = 4000, interval = 150, signal } = {}) {
  const known = new Set(before);
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (signal?.aborted) return null;
    const fresh = appWindows().find((h) => !known.has(h));
    if (fresh) {
      // Give the window a moment to finish appearing before focusing it.
      await new Promise((r) => setTimeout(r, 250));
      bringToFront(fresh);
      return fresh;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  return null;
}

// The arrow, text, hand, busy and link-select pointers.
const SYSTEM_CURSORS = [32512, 32513, 32649, 32514, 32650, 32515];
const SPI_SETCURSORS = 0x57;

// Swaps the system pointers for an invisible one, so only TellPC's animated
// pointer shows while the agent works. restoreSystemCursors() puts back the
// user's own scheme; TellPC also calls it at start, in case it ever exited
// without doing so.
export function hideSystemCursors() {
  const w = load();
  const and = Buffer.alloc(32 * 4, 0xff); // fully transparent 32×32
  const xor = Buffer.alloc(32 * 4, 0);
  const blank = w.createCursor(0, 0, 0, 32, 32, and, xor);
  if (!blank) return false;
  try {
    for (const id of SYSTEM_CURSORS) w.setSystemCursor(w.copyIcon(blank), id);
  } finally {
    w.destroyCursor(blank);
  }
  return true;
}

export function restoreSystemCursors() {
  load().systemParameters(SPI_SETCURSORS, 0, null, 0);
}

// The middle of the focused window, where typing lands. Physical pixels.
export function focusedCenter() {
  const w = load();
  const h = w.foreground();
  const r = {};
  if (!h || !w.windowRect(h, r)) return null;
  return { x: Math.round((r.left + r.right) / 2), y: Math.round((r.top + r.bottom) / 2) };
}
