/** Legende: Farbskala mit Beschriftung in echten Einheiten (Plan §8). */
import { ValueScale, currentRamp } from "../renderers/colormap";
import { drawHeightKey, drawHeightKeyHeight } from "./frameOverlay";
import type { HeightKeyInfo, LegendInfo } from "./frameOverlay";
import { shareLabel } from "../data/region";

/** Höhenskala des aktuellen Bildes (aus App.updateFrame) */
export interface HeightKey {
  /** Kennzahl-Komponente (0 Bevölkerung, 1 Anteil, 2 Energie, 3 pro Kopf) */
  component: number;
  /** Wert, der flach (Höhe 0) bzw. als höchster Block erscheint */
  lo: number;
  hi: number;
  transform: string;
  perYear: boolean;
  /** Land mit dem höchsten Block */
  topName: string;
}

const METRIC_NAMES = (): Record<number, string> => ({
  0: "Bevölkerung (Einwohner)",
  1: `${shareLabel()} (%)`,
  2: "Gesamtenergieverbrauch (Mtoe)",
  3: "Energieverbrauch pro Kopf (kWh)",
});
const TRANSFORM_NAMES: Record<string, string> = {
  linear: "lineare Skala",
  sqrt: "Wurzel-Skala",
  square: "quadratische Skala",
  log: "logarithmische Skala",
};

export class Legend {
  private bar: HTMLCanvasElement;
  private minEl: HTMLElement;
  private midEl: HTMLElement;
  private maxEl: HTMLElement;
  private captionEl: HTMLElement;
  /** Zuletzt angezeigte Beschriftung (für den PNG-Export) */
  info: LegendInfo = { title: "", note: "", min: "", mid: "", max: "" };

  constructor() {
    this.bar = document.getElementById("legendBar") as HTMLCanvasElement;
    this.minEl = document.getElementById("legendMin")!;
    this.midEl = document.getElementById("legendMid")!;
    this.maxEl = document.getElementById("legendMax")!;
    this.captionEl = document.getElementById("legendCaption")!;
    this.drawRamp();
  }

  private drawRamp(): void {
    const w = 220, h = 14;
    this.bar.width = w;
    this.bar.height = h;
    const ctx = this.bar.getContext("2d")!;
    const ramp = currentRamp();
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    ramp.forEach((c, i) => {
      grad.addColorStop(i / (ramp.length - 1),
        `rgb(${c[0]},${c[1]},${c[2]})`);
    });
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  update(scale: ValueScale, component: number, transform: string,
         perYear = false): void {
    this.drawRamp();
    // Ganze Zahlen, ohne Einheit – die Einheit steht im Titel
    const fmt = (v: number) => {
      if (!Number.isFinite(v)) return "–";
      return (component === 1 ? v * 100 : v).toLocaleString("de-DE",
        { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    };
    const min = (scale.openMin ? "≤ " : "") + fmt(scale.min);
    // Wert in der Mitte der Rampe: zeigt die Wirkung der Transformation
    const mid = fmt(scale.denormalize(0.5));
    const max = (scale.openMax ? "≥ " : "") + fmt(scale.max);
    this.minEl.textContent = min;
    this.midEl.textContent = mid;
    this.maxEl.textContent = max;
    const names = METRIC_NAMES();
    const tNames = TRANSFORM_NAMES;
    const title = names[component] ?? "Wert";
    const note = `${tNames[transform] ?? transform}` +
      `${perYear ? " pro Jahr" : ""} · Grau = keine Daten`;
    this.captionEl.textContent = `${title} · ${note}`;
    this.info = { title, note, min, mid, max, ramp: currentRamp(),
      height: this.info.height };
  }

  private heightSig = "";

  /** Höhenlegende setzen (null: keine Höhe sichtbar) */
  updateHeight(key: HeightKey | null): void {
    let info: HeightKeyInfo | undefined;
    if (key) {
      const fmt = (v: number) => key.component === 1
        ? (v * 100).toLocaleString("de-DE",
          { minimumFractionDigits: 1, maximumFractionDigits: 1 })
        : key.component === 0
          ? `${(v / 1e6).toLocaleString("de-DE",
            { maximumFractionDigits: v >= 1e7 ? 0 : 1 })} Mio.`
          : v.toLocaleString("de-DE", { maximumFractionDigits: 0 });
      // Blockhöhe t -> Wert (Umkehrung der Höhentransformation)
      const value = (t: number) => {
        const x = key.transform === "sqrt" ? t * t
          : key.transform === "square" ? Math.sqrt(t) : t;
        return key.lo + x * (key.hi - key.lo);
      };
      info = {
        title: `Höhe = ${METRIC_NAMES()[key.component] ?? "Wert"}`,
        note: `${TRANSFORM_NAMES[key.transform] ?? key.transform}` +
          `${key.perYear ? " pro Jahr" : " (global)"}` +
          ` · höchster Block: ${key.topName}`,
        ticks: [0, 0.5, 1].map((t) => ({ t, label: fmt(value(t)) })),
      };
    }
    this.info = { ...this.info, height: info };
    const sig = JSON.stringify(info ?? null);
    if (sig === this.heightSig) return;
    this.heightSig = sig;
    const box = document.getElementById("heightLegend");
    if (!box) return;
    box.style.display = info ? "" : "none";
    if (!info) return;
    document.getElementById("heightTitle")!.textContent = info.title;
    document.getElementById("heightNote")!.textContent = info.note;
    const cv = document.getElementById("heightKey") as HTMLCanvasElement;
    const dpr = window.devicePixelRatio || 1;
    const s = 0.62;
    const cssW = cv.clientWidth || 200;
    const cssH = Math.ceil(drawHeightKeyHeight(s)) + 2;
    cv.style.height = `${cssH}px`;
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const font = getComputedStyle(document.body).fontFamily;
    drawHeightKey(ctx, 0, 1, cssW * 0.85, s, font, info.ticks);
  }
}
