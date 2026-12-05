/** 16kHz mono PCM16 mic capture via AudioWorklet, and a gapless 24kHz PCM player for Gemini Live audio. */

const WORKLET = `
class Pcm16Capture extends AudioWorkletProcessor {
  constructor(){ super(); this.buf = []; this.len = 0; }
  process(inputs){
    const ch = inputs[0] && inputs[0][0];
    if (ch) { this.buf.push(new Float32Array(ch)); this.len += ch.length;
      if (this.len >= sampleRate / 10) { // ~100ms chunks
        const out = new Float32Array(this.len); let o = 0;
        for (const b of this.buf) { out.set(b, o); o += b.length; }
        this.port.postMessage(out, [out.buffer]); this.buf = []; this.len = 0;
      } }
    return true;
  }
}
registerProcessor('pcm16-capture', Pcm16Capture);`;

const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

function downsample(input: Float32Array, from: number, to = 16000) {
  if (from === to) return input;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) out[i] = input[Math.floor(i * ratio)];
  return out;
}

export class MicStreamer {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  muted = false;
  level = 0;

  constructor(private onChunk: (base64Pcm16: string) => void) {}

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    try {
      this.ctx = new AudioContext({ sampleRate: 16000 });
    } catch {
      this.ctx = new AudioContext();
    }
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    await this.ctx.audioWorklet.addModule(url);
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "pcm16-capture");
    this.node.port.onmessage = (e) => {
      const f32 = downsample(e.data as Float32Array, this.ctx!.sampleRate);
      let peak = 0;
      const pcm = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) {
        const v = Math.max(-1, Math.min(1, f32[i]));
        peak = Math.max(peak, Math.abs(v));
        pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      this.level = this.level * 0.6 + peak * 0.4;
      if (!this.muted) this.onChunk(b64(new Uint8Array(pcm.buffer)));
    };
    src.connect(this.node);
  }

  stop() {
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
    this.ctx = null;
    this.stream = null;
  }
}

export class PcmPlayer {
  private ctx: AudioContext;
  private at = 0;
  private sources = new Set<AudioBufferSourceNode>();
  constructor(rate = 24000) {
    this.ctx = new AudioContext({ sampleRate: rate });
  }
  async unlock() {
    await this.ctx.resume();
  }
  get playing() {
    return this.sources.size > 0;
  }
  play(base64: string, mimeType = "audio/pcm;rate=24000") {
    const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1] ?? 24000);
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
    const buf = this.ctx.createBuffer(1, pcm.length, rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    this.at = Math.max(this.at, this.ctx.currentTime + 0.02);
    src.start(this.at);
    this.at += buf.duration;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
  }
  interrupt() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {}
    }
    this.sources.clear();
    this.at = 0;
  }
}

/** Web Speech TTS fallback — so the inspector always hears Ops decisions. Resolves when spoken. */
export function speak(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) return resolve(false);
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    u.lang = "en-SG";
    const voice = speechSynthesis.getVoices().find((v) => /en-(SG|GB|AU)/.test(v.lang)) ?? speechSynthesis.getVoices().find((v) => v.lang.startsWith("en"));
    if (voice) u.voice = voice;
    u.onstart = () => resolve(true);
    u.onerror = () => resolve(false);
    speechSynthesis.speak(u);
    setTimeout(() => resolve(false), 4000);
  });
}

/** Continuous browser speech recognition, used only in local-intent mode (no Gemini key). */
export function startRecognition(onFinal: (text: string) => void, onInterim?: (t: string) => void) {
  const SR: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
  if (!SR) return null;
  const r = new SR();
  r.continuous = true;
  r.interimResults = true;
  r.lang = "en-SG";
  let alive = true;
  r.onresult = (e: any) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) onFinal(res[0].transcript.trim());
      else onInterim?.(res[0].transcript);
    }
  };
  r.onend = () => alive && setTimeout(() => { try { r.start(); } catch {} }, 250);
  try {
    r.start();
  } catch {}
  return { stop: () => { alive = false; try { r.stop(); } catch {} } };
}
