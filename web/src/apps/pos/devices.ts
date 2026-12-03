import type { Receipt } from "./receipt";

/** The till's own devices over USB/serial (Chrome/Edge Web Serial): a
 * receipt printer that shows up as a COM port (prints with no dialog, cuts,
 * kicks the drawer) and a weighing scale. A browser may only use a device
 * someone allowed once; Chrome remembers it, so after that one "Allow" the
 * till finds it by itself whenever it's plugged in. Keyboard-wedge barcode
 * scanners and Windows Hello fingerprint readers need none of this. */

export type DeviceRole = "printer" | "scale";

interface PortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}
interface SerialPortLike extends EventTarget {
  open(o: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  getInfo(): PortInfo;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}
interface SerialLike extends EventTarget {
  getPorts(): Promise<SerialPortLike[]>;
  requestPort(): Promise<SerialPortLike>;
}

const ROLES_KEY = "friday.pos.devices";
const PAPER_KEY = "friday.pos.paper_cols";

function serial(): SerialLike | null {
  return (navigator as unknown as { serial?: SerialLike }).serial ?? null;
}

export const devicesSupported = () => serial() !== null;

function keyOf(p: SerialPortLike): string {
  const i = p.getInfo();
  return `${i.usbVendorId ?? 0}:${i.usbProductId ?? 0}`;
}

function roles(): Record<string, DeviceRole> {
  try {
    return JSON.parse(localStorage.getItem(ROLES_KEY) ?? "{}") as Record<string, DeviceRole>;
  } catch {
    return {};
  }
}

function saveRole(key: string, role: DeviceRole) {
  const all = roles();
  for (const k of Object.keys(all)) if (all[k] === role) delete all[k]; // one of each
  all[key] = role;
  try {
    localStorage.setItem(ROLES_KEY, JSON.stringify(all));
  } catch {
    // private mode: lasts this visit
  }
}

/** Receipt width in characters: 32 for 58 mm paper, 48 for 80 mm. */
export function paperCols(): 32 | 48 {
  try {
    return localStorage.getItem(PAPER_KEY) === "48" ? 48 : 32;
  } catch {
    return 32;
  }
}
export function setPaperCols(cols: 32 | 48) {
  try {
    localStorage.setItem(PAPER_KEY, String(cols));
  } catch {
    // ignore
  }
}

/** The allowed, plugged-in port with that role, if any. */
export async function portFor(role: DeviceRole): Promise<SerialPortLike | null> {
  const s = serial();
  if (!s) return null;
  const r = roles();
  return (await s.getPorts()).find((p) => r[keyOf(p)] === role) ?? null;
}

/** Which roles have a device plugged in right now. */
export async function connectedRoles(): Promise<Record<DeviceRole, boolean>> {
  return { printer: !!(await portFor("printer")), scale: !!(await portFor("scale")) };
}

/** The one-time "Allow" for a device (needs a click). */
export async function addDevice(role: DeviceRole): Promise<void> {
  const s = serial();
  if (!s) throw new Error("This browser can't reach USB or serial devices. Use Chrome or Edge.");
  saveRole(keyOf(await s.requestPort()), role);
}

/** Calls back when a device is plugged in or out (to refresh the menu). */
export function onDevicesChange(cb: () => void): () => void {
  const s = serial();
  if (!s) return () => {};
  s.addEventListener("connect", cb);
  s.addEventListener("disconnect", cb);
  return () => {
    s.removeEventListener("connect", cb);
    s.removeEventListener("disconnect", cb);
  };
}

async function openPort(p: SerialPortLike, baudRate = 9600) {
  await p.open({ baudRate }).catch((e: unknown) => {
    if (!(e instanceof DOMException && e.name === "InvalidStateError")) throw e; // already open is fine
  });
}

const enc = new TextEncoder();
const ESC = 0x1b;
const GS = 0x1d;

function money(cents: number, currency: string): string {
  return `${currency} ${(cents / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Left text and right text on one line of `cols`, the left cut to fit. */
export function row(left: string, right: string, cols: number): string {
  const room = Math.max(1, cols - right.length - 1);
  const l = left.length > room ? left.slice(0, room - 1) + "…" : left;
  return l + " ".repeat(Math.max(1, cols - l.length - right.length)) + right;
}

/** The receipt as ESC/POS bytes: plain text a thermal printer prints as is,
 * then a cut (and the drawer pulse when the sale took cash). Pure; tested. */
export function escposReceipt(r: Receipt, cols: number, kickDrawer: boolean): Uint8Array {
  const out: number[] = [ESC, 0x40]; // initialise
  const text = (s: string) => out.push(...enc.encode(s.replace(/[^\x20-\x7e\n]/g, "?") + "\n"));
  const center = (on: boolean) => out.push(ESC, 0x61, on ? 1 : 0);
  const bold = (on: boolean) => out.push(ESC, 0x45, on ? 1 : 0);
  const rule = () => text("-".repeat(cols));
  center(true);
  bold(true);
  text(r.businessName);
  bold(false);
  for (const s of [r.store, r.address, r.phone, r.taxPin ? `PIN ${r.taxPin}` : ""]) if (s) text(s);
  if (r.reprint) text("COPY");
  center(false);
  rule();
  text(row(`No. ${r.number}`, r.at.toLocaleDateString("en-KE"), cols));
  text(row(r.registerName, r.at.toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" }), cols));
  text(`Served by ${r.cashier}`);
  rule();
  for (const l of r.lines) {
    text(row(`${l.quantity} x ${l.description}`, money(l.totalCents, r.currency), cols));
  }
  rule();
  bold(true);
  text(row("TOTAL", money(r.totalCents, r.currency), cols));
  bold(false);
  if (r.taxCents) text(row(r.taxLabel, money(r.taxCents, r.currency), cols));
  for (const p of r.payments) text(row(p.method, money(p.cents, r.currency), cols));
  if (r.changeCents) text(row("Change", money(r.changeCents, r.currency), cols));
  if (r.etims) {
    rule();
    text(`eTIMS ${r.etims.invoice_no}`);
    text(r.etims.internal_data);
    text(r.etims.receipt_sign);
  }
  if (r.footer) {
    rule();
    center(true);
    text(r.footer);
    center(false);
  }
  text("\n\n");
  out.push(GS, 0x56, 0x42, 0x00); // feed and cut
  if (kickDrawer) out.push(ESC, 0x70, 0x00, 0x19, 0xfa);
  return new Uint8Array(out);
}

async function sendToPrinter(bytes: Uint8Array): Promise<boolean> {
  const p = await portFor("printer");
  if (!p) return false;
  await openPort(p);
  const w = p.writable?.getWriter();
  if (!w) throw new Error("The receipt printer isn't ready.");
  try {
    await w.write(bytes);
  } finally {
    w.releaseLock();
  }
  return true;
}

/** A plain note on the receipt printer (a job from Guss), then a cut. */
export function escposText(text: string): Uint8Array {
  const body = enc.encode(text.replace(/[^\x20-\x7e\n]/g, "?") + "\n\n\n");
  return new Uint8Array([ESC, 0x40, ...body, GS, 0x56, 0x42, 0x00]);
}
export const printTextDirect = (text: string) => sendToPrinter(escposText(text));
/** The drawer pulse through the receipt printer, printing nothing. */
export const kickViaPrinter = () => sendToPrinter(new Uint8Array([ESC, 0x70, 0x00, 0x19, 0xfa]));

/** Prints on the till's own receipt printer with no dialog. False when no
 * printer device is set up (the caller prints the usual way). */
export async function printDirect(r: Receipt, kickDrawer: boolean): Promise<boolean> {
  return sendToPrinter(escposReceipt(r, paperCols(), kickDrawer));
}

/** Reads a weight in kg from a line like "ST,GS,+  1.250kg" or "0.850 kg". */
export function parseWeight(line: string): number | null {
  const m = /([-+]?\s*\d+(?:[.,]\d+)?)\s*(kg|g)\b/i.exec(line);
  if (!m) return null;
  const n = Number.parseFloat(m[1]!.replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(n)) return null;
  return m[2]!.toLowerCase() === "g" ? n / 1000 : n;
}

/** The scale's current weight in kg (most scales stream it continuously);
 * null when there's no scale or it says nothing within 2 seconds. */
export async function readWeight(): Promise<number | null> {
  const p = await portFor("scale");
  if (!p) return null;
  await openPort(p);
  const reader = p.readable?.getReader();
  if (!reader) return null;
  const dec = new TextDecoder();
  let buf = "";
  let last: number | null = null;
  const stop = setTimeout(() => void reader.cancel(), 2000);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const l of lines) {
        const w = parseWeight(l);
        if (w !== null) last = w;
      }
      if (last !== null) break;
    }
  } catch {
    // cancelled by the timeout
  } finally {
    clearTimeout(stop);
    reader.releaseLock();
  }
  return last;
}
