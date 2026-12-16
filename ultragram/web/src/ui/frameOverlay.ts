/**
 * Overlays für exportierte PNG-Frames: Jahreszahl, Farblegende und
 * Welt-Verlaufsdiagramm, direkt auf eine 2D-Canvas gezeichnet (scharf
 * in jeder Auflösung). Gestaltung wie die HUD-Elemente der App;
 * Maße in Pixeln bei 1080p, skaliert mit der Bildhöhe.
 */
import type { Rgb } from "../renderers/colormap";

/** Farblegende: Kennzahl, Skalenhinweis, Endwerte der Rampe */
export interface LegendInfo {
  title: string;
  note: string;
  min: string;
  /** Wert in der Mitte der Rampe */
  mid: string;
  max: string;
  ramp?: Rgb[];
  /** Höhenlegende (2.5D/Globus mit Höhe), sonst fehlt sie */
  height?: HeightKeyInfo;
}

/** Höhenlegende: Kennzahl, Beispielblöcke (t = Anteil der größten
 *  Blockhöhe) mit Werten, Skalenhinweis */
export interface HeightKeyInfo {
  title: string;
  note: string;
  ticks: { t: number; label: string }[];
}

/** Beispielblöcke der Höhenlegende zeichnen (App-Legende und Export
 *  teilen sich die Darstellung). Neutrale Grautöne: die Farbe der
 *  Länder steht für eine andere Kennzahl. Gibt die belegte Höhe
 *  zurück. */
export function drawHeightKey(ctx: CanvasRenderingContext2D, x: number,
                              y: number, w: number, s: number,
                              font: string,
                              ticks: { t: number; label: string }[]): number {
  const barW = 34 * s, dx = 12 * s, dy = 8 * s, maxH = 46 * s;
  const labelSize = 20 * s;
  const y0 = y + dy + maxH;
  const n = ticks.length;
  ctx.save();
  ticks.forEach(({ t, label }, i) => {
    const cx = x + (i + 0.5) * (w / n);
    const l = cx - barW / 2, r = cx + barW / 2;
    const top = y0 - Math.max(0, Math.min(1, t)) * maxH;
    // Seite (rechts), Front, Deckel
    ctx.fillStyle = "#3e4a5a";
    ctx.beginPath();
    ctx.moveTo(r, top); ctx.lineTo(r + dx, top - dy);
    ctx.lineTo(r + dx, y0 - dy); ctx.lineTo(r, y0);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#5d6b7e";
    ctx.fillRect(l, top, barW, y0 - top);
    ctx.fillStyle = "#a9b4c2";
    ctx.beginPath();
    ctx.moveTo(l, top); ctx.lineTo(r, top);
    ctx.lineTo(r + dx, top - dy); ctx.lineTo(l + dx, top - dy);
    ctx.closePath(); ctx.fill();
    ctx.font = `400 ${labelSize}px ${font}`;
    ctx.fillStyle = MUTED;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(label, cx + dx / 2, y0 + 6 * s);
  });
  ctx.restore();
  return dy + maxH + 6 * s + labelSize * 1.3;
}

/** Welt-Verlaufsdiagramm: Kurven je Keyframe-Jahr + Werte am Jahr */
export interface WorldChartInfo {
  title: string;
  years: Float32Array;
  series: Float32Array[];
  names: string[];
  /** CSS-Farben (auch var(--…)) */
  colors: string[];
  values: string[];
  year: number;
}

const PANEL = "rgba(20, 26, 36, 0.92)";
const BORDER = "#2c3646";
const TEXT = "#e6edf3";
const MUTED = "#8b98a9";

export class FrameOverlay {
  private readonly s: number;
  private readonly font: string;
  private readonly margin: number;

  constructor(private readonly ctx: CanvasRenderingContext2D,
              private readonly width: number,
              private readonly height: number) {
    this.s = height / 1080;
    this.font = getComputedStyle(document.body).fontFamily ||
      "system-ui, sans-serif";
    this.margin = 28 * this.s;
  }

  /** Jahreszahl: über dem Welt-Verlaufsdiagramm (unten links), ohne
   *  Diagramm unten links am Rand */
  drawYear(label: string, aboveChart = true): void {
    const { ctx, s } = this;
    const size = 104 * s;
    const bottom = aboveChart
      ? this.chartGeometry().y - 8 * s
      : this.height - this.margin;
    ctx.save();
    ctx.font = `700 ${size}px ${this.font}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = cssColor("var(--accent-warm)");
    ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
    ctx.shadowBlur = size * 0.15;
    // Ziffern ohne Unterlängen: Grundlinie knapp über der Unterkante
    ctx.fillText(label, this.margin + 4 * s, bottom - 0.06 * size);
    ctx.restore();
  }

  /** Lage des Welt-Verlaufsdiagramms (breit, flach; Legende rechts) */
  private chartGeometry() {
    const s = this.s;
    const pad = 22 * s, titleSize = 21 * s, plotH = 150 * s;
    const legendW = 480 * s, gap = 32 * s;
    // Platz neben der Farblegende (640 px + Abstand) lassen
    const w = Math.min(1080 * s,
      this.width - 2 * this.margin - 640 * s - 24 * s);
    const h = pad + titleSize * 1.4 + 6 * s + plotH + pad;
    return { x: this.margin, y: this.height - this.margin - h, w, h,
      pad, titleSize, plotH, legendW, gap };
  }

  /** Farblegende unten rechts: Kennzahl, Rampe, Endwerte, Skalenhinweis */
  drawLegend(info: LegendInfo): void {
    const { ctx, s } = this;
    const w = 640 * s, pad = 22 * s;
    const barH = 26 * s;
    const titleSize = 28 * s, smallSize = 23 * s;
    // Höhenteil: Trennlinie, Titel, Blöcke (links) + Hinweis (rechts)
    const hk = info.height;
    const keyW = 300 * s;
    const keyH = hk ? drawHeightKeyHeight(s) : 0;
    const hPart = hk ? 18 * s + titleSize * 1.3 + 8 * s + keyH : 0;
    const h = pad + titleSize * 1.3 + 8 * s + barH + 6 * s
      + smallSize * 1.3 + 4 * s + smallSize * 1.3 + hPart + pad;
    const x = this.width - this.margin - w;
    const y = this.height - this.margin - h;
    this.panel(x, y, w, h);

    let cy = y + pad;
    ctx.save();
    ctx.textBaseline = "top";
    ctx.fillStyle = TEXT;
    ctx.font = `600 ${titleSize}px ${this.font}`;
    ctx.fillText(info.title, x + pad, cy, w - 2 * pad);
    cy += titleSize * 1.3 + 8 * s;

    const bx = x + pad, bw = w - 2 * pad;
    const grad = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    const ramp = info.ramp ?? [];
    ramp.forEach((c, i) => grad.addColorStop(
      i / (ramp.length - 1), `rgb(${c[0]},${c[1]},${c[2]})`));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(bx, cy, bw, barH, 4 * s);
    ctx.fill();
    cy += barH + 6 * s;

    ctx.font = `400 ${smallSize}px ${this.font}`;
    ctx.fillStyle = MUTED;
    ctx.fillText(info.min, bx, cy);
    ctx.textAlign = "center";
    ctx.fillText(info.mid, bx + bw / 2, cy);
    ctx.textAlign = "right";
    ctx.fillText(info.max, bx + bw, cy);
    ctx.textAlign = "left";
    cy += smallSize * 1.3 + 4 * s;
    ctx.fillText(info.note, bx, cy, bw);
    cy += smallSize * 1.3;

    if (hk) {
      cy += 8 * s;
      ctx.strokeStyle = BORDER;
      ctx.lineWidth = Math.max(1, 1.5 * s);
      ctx.beginPath();
      ctx.moveTo(bx, cy); ctx.lineTo(bx + bw, cy);
      ctx.stroke();
      cy += 10 * s;
      ctx.fillStyle = TEXT;
      ctx.font = `600 ${titleSize}px ${this.font}`;
      ctx.fillText(hk.title, bx, cy, bw);
      cy += titleSize * 1.3 + 8 * s;
      drawHeightKey(ctx, bx, cy, keyW, s, this.font, hk.ticks);
      // Hinweis rechts neben den Blöcken, vertikal mittig, umbrochen
      ctx.font = `400 ${smallSize}px ${this.font}`;
      ctx.fillStyle = MUTED;
      const lines = hk.note.split(" · ");
      const lh = smallSize * 1.3;
      let ly = cy + (keyH - lines.length * lh) / 2;
      for (const line of lines) {
        ctx.fillText(line, bx + keyW + 16 * s, ly, bw - keyW - 16 * s);
        ly += lh;
      }
    }
    ctx.restore();
  }

  /** Welt-Verlaufsdiagramm unten links: Kurven links, Legende rechts */
  drawWorldChart(info: WorldChartInfo): void {
    const { ctx, s } = this;
    const { x, y, w, h, pad, titleSize, plotH, legendW, gap } =
      this.chartGeometry();
    const rowSize = 26 * s;
    this.panel(x, y, w, h);

    ctx.save();
    ctx.textBaseline = "top";
    let cy = y + pad;
    ctx.font = `600 ${titleSize}px ${this.font}`;
    ctx.fillStyle = MUTED;
    ctx.letterSpacing = `${0.08 * titleSize}px`;
    ctx.fillText(info.title.toUpperCase(), x + pad, cy, w - 2 * pad);
    ctx.letterSpacing = "0px";
    cy += titleSize * 1.4 + 6 * s;

    // Kurven relativ zum jeweiligen Maximum (wie wcDrawSeries)
    const px = x + pad, py = cy;
    const pw = w - 2 * pad - legendW - gap;
    const years = info.years;
    const nF = years.length;
    const y0 = years[0], y1 = years[nF - 1];
    const xOf = (yr: number) => px + (yr - y0) / (y1 - y0) * pw;
    const inset = 3 * s;
    info.series.forEach((series, si) => {
      let hi = 0;
      for (let f = 0; f < nF; f++) {
        if (Number.isFinite(series[f]) && series[f] > hi) hi = series[f];
      }
      if (hi <= 0) return;
      ctx.beginPath();
      let started = false;
      for (let f = 0; f < nF; f++) {
        const v = series[f];
        if (!Number.isFinite(v) || v <= 0) continue;
        const yy = py + plotH - inset - (v / hi) * (plotH - 2 * inset);
        if (started) ctx.lineTo(xOf(years[f]), yy);
        else { ctx.moveTo(xOf(years[f]), yy); started = true; }
      }
      ctx.strokeStyle = cssColor(info.colors[si]);
      ctx.lineWidth = 3.2 * s;
      ctx.lineJoin = "round";
      ctx.stroke();
    });

    // Jahres-Marker
    const t = Math.min(1, Math.max(0, (info.year - y0) / (y1 - y0)));
    ctx.strokeStyle = "rgba(230, 237, 243, 0.85)";
    ctx.lineWidth = 1.6 * s;
    ctx.beginPath();
    ctx.moveTo(px + t * pw, py);
    ctx.lineTo(px + t * pw, py + plotH);
    ctx.stroke();

    // Legende rechts neben den Kurven, vertikal zentriert:
    // Farbstrich + Name, darunter der Wert am aktuellen Jahr
    const lx = px + pw + gap, lw = legendW;
    const rowH = rowSize * 1.55;
    let ly = py + (plotH - rowH * info.series.length + (rowH - rowSize)) / 2;
    ctx.font = `400 ${rowSize}px ${this.font}`;
    info.series.forEach((_, si) => {
      ctx.fillStyle = cssColor(info.colors[si]);
      ctx.fillRect(lx, ly + rowSize * 0.42, 30 * s, 5 * s);
      ctx.fillStyle = MUTED;
      ctx.textAlign = "left";
      ctx.fillText(info.names[si], lx + 42 * s, ly);
      ctx.fillStyle = TEXT;
      ctx.textAlign = "right";
      ctx.fillText(info.values[si], lx + lw, ly);
      ly += rowH;
    });
    ctx.restore();
  }

  private panel(x: number, y: number, w: number, h: number): void {
    const { ctx, s } = this;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 12 * s);
    ctx.fillStyle = PANEL;
    ctx.fill();
    ctx.strokeStyle = BORDER;
    ctx.lineWidth = Math.max(1, 1.5 * s);
    ctx.stroke();
    ctx.restore();
  }
}

/** CSS-Farbe auflösen (var(--x) über die :root-Variablen) */
function cssColor(c: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(c.trim());
  if (!m) return c;
  return getComputedStyle(document.documentElement)
    .getPropertyValue(m[1]).trim() || TEXT;
}

/** Höhe, die drawHeightKey belegt (ohne zu zeichnen) */
export function drawHeightKeyHeight(s: number): number {
  return 8 * s + 46 * s + 6 * s + 20 * s * 1.3;
}
