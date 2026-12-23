import { useEffect, useRef, useState } from "react";

type Detector = { detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
const FORMATS = ["qr_code", "code_128", "code_39", "ean_13", "ean_8", "upc_a", "upc_e", "itf", "data_matrix"];

/** The phone's own barcode reader (Android Chrome), or the bundled one
 * (barcode-detector 3.2.3, ZXing) where there's none: iPhones. Loaded only
 * when a camera scan starts. */
async function makeDetector(): Promise<Detector> {
  const native = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  if (native) return new native({ formats: FORMATS });
  const { BarcodeDetector } = await import("barcode-detector/ponyfill");
  return new BarcodeDetector({ formats: FORMATS as never }) as unknown as Detector;
}

/** A live camera view that reads the first barcode or QR code it sees,
 * then stops the camera and calls onCode. Typing the code stays the
 * fallback wherever this is used. */
export function CameraScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [note, setNote] = useState("Point the camera at the code.");

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let live = true;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (!live || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const detector = await makeDetector();
        const tick = async () => {
          if (!live || !video.current) return;
          try {
            const [hit] = await detector.detect(video.current);
            if (hit?.rawValue) {
              navigator.vibrate?.(60);
              live = false;
              onCode(hit.rawValue.trim());
              return;
            }
          } catch {
            // a frame that couldn't be read: try the next
          }
          timer = window.setTimeout(tick, 250);
        };
        void tick();
      } catch {
        setNote("Couldn't open the camera. Allow it in the browser, or type the code instead.");
      }
    })();
    return () => {
      live = false;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // Starts once; onCode is read when a code is found.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="camera-scanner">
      <video ref={video} playsInline muted aria-label="Camera" />
      <p className="field-label" role="status">
        {note}
      </p>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
        Stop the camera
      </button>
    </div>
  );
}
