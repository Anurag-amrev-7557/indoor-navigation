import jsQR from 'jsqr';

const SCAN_INTERVAL_MS = 125; // ~8 fps
const MAX_SCAN_WIDTH_PX = 480;

/**
 * Camera QR scanner using `jsQR` exclusively at ~8 fps on downscaled frames.
 * Stops the camera immediately after a successful scan and never stores camera frames.
 */
export class QrCameraScanner {
  private stream: MediaStream | null = null;
  private timerId: number | null = null;
  private readonly offscreen = document.createElement('canvas');

  async start(
    video: HTMLVideoElement,
    onDecoded: (payload: string) => void,
    onError: (message: string) => void,
  ): Promise<void> {
    this.stop();
    const mediaDevices = navigator.mediaDevices as MediaDevices | undefined;
    if (mediaDevices === undefined || typeof mediaDevices.getUserMedia !== 'function') {
      onError('Camera API unavailable (requires HTTPS secure context).');
      return;
    }

    try {
      this.stream = await mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
    } catch (err) {
      onError(
        `Camera permission denied or unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    video.srcObject = this.stream;
    await video.play();

    const ctx = this.offscreen.getContext('2d', { willReadFrequently: true });
    if (ctx === null) {
      this.stop();
      onError('Unable to initialize 2D canvas for QR decoding.');
      return;
    }

    this.timerId = window.setInterval(() => {
      if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }
      const scale = Math.min(1, MAX_SCAN_WIDTH_PX / video.videoWidth);
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      this.offscreen.width = w;
      this.offscreen.height = h;
      ctx.drawImage(video, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const decoded = jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
      if (decoded !== null && decoded.data.length > 0) {
        this.stop();
        onDecoded(decoded.data);
      }
    }, SCAN_INTERVAL_MS);
  }

  stop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.stream !== null) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
  }
}
