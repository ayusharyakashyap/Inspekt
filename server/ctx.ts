import { GoogleGenAI } from "@google/genai";
import { config } from "./config.js";
import type { Stores } from "./store/index.js";

let stores: Stores | null = null;
let ai: GoogleGenAI | null = null;

export const ctx = {
  setStores(s: Stores) {
    stores = s;
  },
  get stores(): Stores {
    if (!stores) throw new Error("stores not initialised");
    return stores;
  },
  get data() {
    return this.stores.data;
  },
  get media() {
    return this.stores.media;
  },
  /** Server-side only Gemini client. null when GEMINI_API_KEY is missing. */
  get ai(): GoogleGenAI | null {
    if (!config.geminiApiKey) return null;
    ai ??= new GoogleGenAI({ apiKey: config.geminiApiKey, httpOptions: { apiVersion: "v1beta" } });
    return ai;
  },
};

export const withTimeout = <T>(p: Promise<T>, ms: number, label = "operation") =>
  Promise.race([
    p,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
