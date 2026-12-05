import fs from "node:fs";
import path from "node:path";
import type { Bucket } from "@google-cloud/storage";
import { config } from "../config.js";

export interface MediaObject {
  data: Buffer;
  contentType: string;
}

export interface MediaStore {
  readonly kind: "gcs" | "local";
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<MediaObject | null>;
  /** gs:// or file path, for display */
  locate(key: string): string;
}

const safeKey = (key: string) => {
  if (key.includes("..") || key.startsWith("/")) throw new Error("bad media key");
  return key;
};

export class LocalMediaStore implements MediaStore {
  readonly kind = "local" as const;
  private dir: string;
  constructor(dir = path.join(config.dataDir, "media")) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }
  async put(key: string, data: Buffer, contentType: string) {
    const p = path.join(this.dir, safeKey(key));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
    fs.writeFileSync(p + ".meta", contentType);
  }
  async get(key: string) {
    const p = path.join(this.dir, safeKey(key));
    if (!fs.existsSync(p)) return null;
    const contentType = fs.existsSync(p + ".meta") ? fs.readFileSync(p + ".meta", "utf8") : "application/octet-stream";
    return { data: fs.readFileSync(p), contentType };
  }
  locate(key: string) {
    return `./data/media/${key}`;
  }
}

export class GcsMediaStore implements MediaStore {
  readonly kind = "gcs" as const;
  constructor(private bucket: Bucket) {}
  async put(key: string, data: Buffer, contentType: string) {
    await this.bucket.file(safeKey(key)).save(data, { contentType, resumable: false, metadata: { cacheControl: "private, max-age=3600" } });
  }
  async get(key: string) {
    const f = this.bucket.file(safeKey(key));
    try {
      const [[data], [meta]] = await Promise.all([f.download(), f.getMetadata()]);
      return { data, contentType: meta.contentType || "application/octet-stream" };
    } catch (e: any) {
      if (e?.code === 404) return null;
      throw e;
    }
  }
  locate(key: string) {
    return `gs://${this.bucket.name}/${key}`;
  }
}
