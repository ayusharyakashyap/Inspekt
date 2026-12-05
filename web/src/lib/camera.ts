/**
 * Live Eyes: rear camera, 1 FPS compressed JPEG frames for gemini-4-live, HD stills on demand,
 * and a rolling ~5s evidence clip using two staggered MediaRecorders (WebM chunks can't be spliced,
 * so we keep two overlapping 6s segments and hand over whichever is closest to 5s on capture).
 */

const pickMime = () =>
  ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"].find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) ?? "";

interface Slot {
  rec: MediaRecorder | null;
  started: number;
  chunks: Blob[];
  grab: ((b: Blob | null) => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export class ClipRing {
  private slots: Slot[] = [0, 1].map(() => ({ rec: null, started: 0, chunks: [], grab: null, timer: null }));
  private stopped = false;
  readonly mime = pickMime();
  private kick: ReturnType<typeof setTimeout> | null = null;
  constructor(private stream: MediaStream, private segmentMs = 6000) {}

  start() {
    if (!this.mime) return false;
    this.begin(this.slots[0]);
    this.kick = setTimeout(() => this.begin(this.slots[1]), this.segmentMs / 2);
    return true;
  }

  private begin(slot: Slot) {
    if (this.stopped) return;
    const rec = new MediaRecorder(this.stream, { mimeType: this.mime, videoBitsPerSecond: 1_200_000 });
    slot.rec = rec;
    slot.chunks = [];
    slot.started = performance.now();
    rec.ondataavailable = (e) => e.data.size && slot.chunks.push(e.data);
    rec.onstop = () => {
      if (slot.grab) {
        slot.grab(slot.chunks.length ? new Blob(slot.chunks, { type: this.mime.split(";")[0] }) : null);
        slot.grab = null;
      }
      this.begin(slot);
    };
    rec.start();
    slot.timer = setTimeout(() => rec.state === "recording" && rec.stop(), this.segmentMs);
  }

  /** Returns the last ~3–6s of video. */
  grab(): Promise<Blob | null> {
    const t = performance.now();
    const live = this.slots.filter((s) => s.rec?.state === "recording");
    if (!live.length) return Promise.resolve(null);
    // Prefer the segment closest to 5s long.
    const pick = live.sort((a, b) => Math.abs(t - a.started - 5000) - Math.abs(t - b.started - 5000))[0];
    return new Promise((resolve) => {
      pick.grab = resolve;
      if (pick.timer) clearTimeout(pick.timer);
      pick.rec!.stop();
      setTimeout(() => resolve(null), 2500);
    });
  }

  stop() {
    this.stopped = true;
    if (this.kick) clearTimeout(this.kick);
    for (const s of this.slots) {
      if (s.timer) clearTimeout(s.timer);
      if (s.rec?.state === "recording") s.rec.stop();
    }
  }
}

export class LiveEyes {
  stream: MediaStream | null = null;
  ring: ClipRing | null = null;
  private frameTimer: ReturnType<typeof setInterval> | null = null;
  private small = document.createElement("canvas");

  async start(video: HTMLVideoElement) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    video.srcObject = this.stream;
    video.muted = true;
    video.playsInline = true;
    await video.play().catch(() => undefined);
    this.ring = new ClipRing(this.stream);
    this.ring.start();
  }

  /** Stream 1 FPS compressed JPEG frames (base64) to the callback. */
  streamFrames(video: HTMLVideoElement, onFrame: (b64: string) => void, fps = 1) {
    this.stopFrames();
    this.frameTimer = setInterval(() => {
      if (!video.videoWidth) return;
      const w = 768;
      const h = Math.round((video.videoHeight / video.videoWidth) * w);
      this.small.width = w;
      this.small.height = h;
      this.small.getContext("2d")!.drawImage(video, 0, 0, w, h);
      onFrame(this.small.toDataURL("image/jpeg", 0.6).split(",")[1]);
    }, 1000 / fps);
  }
  stopFrames() {
    if (this.frameTimer) clearInterval(this.frameTimer);
    this.frameTimer = null;
  }

  async hdStill(video: HTMLVideoElement): Promise<Blob | null> {
    if (!video.videoWidth) return null;
    const c = document.createElement("canvas");
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext("2d")!.drawImage(video, 0, 0);
    return new Promise((r) => c.toBlob((b) => r(b), "image/jpeg", 0.92));
  }

  stop() {
    this.stopFrames();
    this.ring?.stop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.ring = null;
  }
}
