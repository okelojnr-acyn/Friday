const tg = window.Telegram && window.Telegram.WebApp;
// Opened from a chat keyboard button, Telegram gives no initData, but
// sendData works there (and only there): platform tells us we're inside.
const inTelegram = !!(tg && tg.platform && tg.platform !== "unknown");
const mode = ["sell", "stock", "parcel", "check"].includes(new URLSearchParams(location.search).get("mode"))
  ? new URLSearchParams(location.search).get("mode") : "check";
const TITLES = { sell: "Scan what you sold", stock: "Scan what came in", parcel: "Scan parcels", check: "Scan to check an item" };
// Parcels: what happens to the whole batch (in, out for delivery, delivered, returned).
let action = "in";
if (mode === "parcel") {
  const bar = document.getElementById("actions");
  bar.hidden = false;
  bar.querySelectorAll("button").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.a === action));
    b.onclick = () => {
      action = b.dataset.a;
      bar.querySelectorAll("button").forEach((x) => {
        x.className = x === b ? "" : "secondary";
        x.setAttribute("aria-pressed", String(x === b));
      });
    };
  });
}
document.getElementById("title").textContent = TITLES[mode];
const note = document.getElementById("note");
const listEl = document.getElementById("list");
const items = new Map(); // code -> count, in scan order
let lastCode = "", lastAt = 0, stopCamera = null, sent = false;

tg && tg.ready();
tg && tg.expand();
if (!inTelegram) note.textContent = "Open this from Guss's scan buttons in Telegram.";

function buzz() {
  try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred("success"); } catch (e) {}
  try { navigator.vibrate && navigator.vibrate(60); } catch (e) {}
}

function send() {
  if (sent || items.size === 0) return;
  sent = true;
  if (stopCamera) stopCamera();
  const data = JSON.stringify({ m: mode, a: mode === "parcel" ? action : undefined, c: [...items].map(([c, n]) => [c, n]) });
  if (inTelegram) tg.sendData(data.slice(0, 4096)); // closes the page; Guss replies in the chat
  else { note.textContent = "Would send: " + data; sent = false; }
}

function render() {
  listEl.innerHTML = "";
  for (const [code, n] of items) {
    const li = document.createElement("li");
    const c = document.createElement("code"); c.textContent = code;
    const minus = document.createElement("button"); minus.type = "button"; minus.className = "secondary"; minus.textContent = "−";
    minus.setAttribute("aria-label", "One less " + code);
    minus.onclick = () => { n > 1 ? items.set(code, n - 1) : items.delete(code); render(); };
    const count = document.createElement("b"); count.textContent = "× " + n;
    const plus = document.createElement("button"); plus.type = "button"; plus.className = "secondary"; plus.textContent = "+";
    plus.setAttribute("aria-label", "One more " + code);
    plus.onclick = () => { items.set(code, n + 1); render(); };
    li.append(c, minus, count, plus);
    listEl.append(li);
  }
  const total = [...items.values()].reduce((a, b) => a + b, 0);
  const label = total ? `Send ${total} item${total === 1 ? "" : "s"} to Guss` : "";
  const pageBtn = document.getElementById("send");
  if (inTelegram && tg.MainButton) {
    if (total) { tg.MainButton.setText(label); tg.MainButton.show(); } else tg.MainButton.hide();
  } else { pageBtn.hidden = !total; pageBtn.textContent = label; }
}

// One code read (camera, QR popup or typed). The same code again within
// 1.5 s is the camera seeing it twice, not a second item.
function add(code) {
  code = String(code || "").trim().slice(0, 128);
  if (!code || sent) return;
  const now = Date.now();
  if (code === lastCode && now - lastAt < 1500) return;
  lastCode = code; lastAt = now;
  items.set(code, (items.get(code) || 0) + 1);
  buzz();
  render();
  if (mode === "check") send();
}

if (inTelegram && tg.MainButton) tg.MainButton.onClick(send);
document.getElementById("send").onclick = send;
document.getElementById("typed").onsubmit = (e) => {
  e.preventDefault();
  const input = document.getElementById("code");
  lastCode = ""; add(input.value); input.value = "";
};

// Telegram's own scanner: QR codes; stays open for a batch (returning
// false keeps it up) until the person closes it.
function openQr() {
  if (!tg || !tg.showScanQrPopup) { note.textContent = "This Telegram can't scan QR codes; type the code."; return; }
  if (stopCamera) stopCamera();
  tg.showScanQrPopup({ text: mode === "check" ? "Point at the code" : "Keep scanning; close when done" }, (text) => {
    add(text);
    return mode === "check";
  });
}
document.getElementById("qr").onclick = openQr;

// The barcode reader (EAN/UPC and QR): the browser's own (Android), or
// the ZXing one below (iPhone). Starts at once and keeps reading.
async function startCamera() {
  const video = document.getElementById("video");
  try {
    const formats = await BarcodeDetector.getSupportedFormats();
    const detector = new BarcodeDetector({ formats });
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    video.srcObject = stream; video.style.display = "block"; await video.play();
    let running = true;
    stopCamera = () => { running = false; stream.getTracks().forEach((t) => t.stop()); video.style.display = "none"; stopCamera = null; };
    const look = async () => {
      if (!running) return;
      const found = await detector.detect(video).catch(() => []);
      if (found.length) add(found[0].rawValue);
      setTimeout(look, 150);
    };
    look();
    note.textContent = mode === "check" ? "Point at the barcode." : "Keep scanning. Tap Send when done.";
  } catch (e) {
    note.textContent = "Couldn't open the camera; use Scan QR or type the code.";
  }
}
// iPhones (and other browsers without a barcode reader) get one built on
// ZXing, pinned, loaded only when needed; if it can't load, Telegram's
// QR scanner still works.
async function readerReady() {
  if ("BarcodeDetector" in window) return true;
  try {
    await import("https://cdn.jsdelivr.net/npm/barcode-detector@3.2.3/polyfill/+esm");
    return "BarcodeDetector" in window;
  } catch (e) {
    return false;
  }
}
(async () => {
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (await readerReady())) {
    const cam = document.getElementById("cam");
    cam.hidden = false;
    cam.onclick = () => { if (!stopCamera) startCamera(); };
    startCamera();
  } else if (inTelegram) {
    openQr();
  }
})();
