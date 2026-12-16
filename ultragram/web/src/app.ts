/**
 * App-Orchestrierung: Timeline, Ansichten (Flat/2.5D/Globus),
 * Kennzahlen, Interpolation, Interaktion (Plan §7).
 */
import * as THREE from "three";
import { Artifacts, VALUE } from "./data/types";
import {
  LoadedApp, VariantId, VARIANT_LABELS, fetchVariantPositions,
} from "./data/artifacts";
import { Timeline } from "./timeline/timeline";
import { FlatCartogram } from "./renderers/FlatCartogram";
import { ExtrudedCartogram } from "./renderers/ExtrudedCartogram";
import { ReferenceGlobe } from "./renderers/ReferenceGlobe";
import { FrameUpdate, PickResult, lerpPositions }
  from "./renderers/shared";
import { COLORMAPS, DEFAULT_COLORMAP, NO_DATA_COLOR, ValueScale,
  currentColormapName, formatValue, formatYear, rampColor, setColormap }
  from "./renderers/colormap";
import type { ColorTransform } from "./renderers/colormap";
import { Legend } from "./ui/legend";
import { setRegion, shareShort, totalLabel } from "./data/region";
import { FrameOverlay } from "./ui/frameOverlay";
import { DetailPanel } from "./ui/panel";

type ViewMode = "flat" | "extruded" | "globe";

interface View {
  scene: THREE.Scene;
  camera: THREE.Camera;
  updateFrame(update: FrameUpdate): void;
  applyCamera(): void;
  resize(w: number, h: number): void;
  resetCamera(): void;
  pick(x: number, y: number, w: number, h: number): PickResult | null;
}

export class App {
  private art: Artifacts;
  private run: LoadedApp["run"];
  private timeline: Timeline;
  private renderer: THREE.WebGLRenderer;
  private views: Record<ViewMode, View>;
  private mode: ViewMode = "extruded";
  private metric: number = VALUE.per_capita_energy_consumption;
  /** Transformation der Farbskala (alle Kennzahlen gemeinsam) */
  private colorTransform: ColorTransform = "linear";
  /** Farbskala pro Jahr (Minimum..Maximum des angezeigten Jahres,
   *  Standard) oder global (gleiche Skala über alle Jahre) */
  private colorNormalization: "perYear" | "global" = "perYear";
  /** Skala des angezeigten Jahres (pro-Jahr-Modus), je Frame gesetzt */
  private yearScale = new ValueScale(0, 1, "linear");
  /** min|max der zuletzt in die Legende geschriebenen Jahres-Skala */
  private yearScaleKey = "";
  private heightEnabled = true;
  private heightNormalization: "perYear" | "global" = "perYear";
  private ghostVisible = true;
  /** Standard: unverzerrte Original-Geografie (keine Kartogramm-Verzerrung) */
  private geoMode = true;
  /** 0 = Kartogramm .. 1 = unverzerrte Original-Geografie (linearer Faktor) */
  private geoBlend = 1;
  private geoBlendTarget = 1;

  // ---- Flächen-Varianten (Kartogramm-Grundlage) -------------------
  private variant: VariantId;
  private variantsAvailable: VariantId[];
  /** geladene Positions-Sätze je Variante (current-Lauf) */
  private variantPositions = new Map<VariantId, Float32Array>();
  /** Positionssatz der Variante, von der gerade weggemorpht wird */
  private morphFrom: Float32Array | null = null;
  /** 0 = Ausgangsvariante .. 1 = Zielvariante (linearer Faktor) */
  private variantBlend = 1;
  private variantBlendTarget = 1;

  // ---- Positions-Puffer (kanonisch, nV × 2) ------------------------
  private interpXY: Float32Array;
  private morphXY: Float32Array;
  private vertexXY: Float32Array;
  private hovered: number | null = null;
  private selected: number | null = null;
  private selectedTriangle: number | null = null;

  private interpValues: Float32Array;
  private entityColors: Float32Array;
  private heights: Float32Array;
  private scales: Record<number, ValueScale>;
  private heightMetric: number;
  /** Höhen-Transformation: Wurzel (kleine Werte betont, Standard),
   *  linear (proportional) oder Quadrat (Spitzenwerte differenzieren) */
  private heightTransform: "sqrt" | "linear" | "square" = "linear";
  private worldWidth: number;
  private lastFrameKey = "";
  private legend: Legend;
  private panel: DetailPanel;
  private tooltip: HTMLElement;

  // ---- Welt-Verlaufsdiagramm (links unten) ------------------------
  /** [Bevölkerung, Gesamtenergie, Pro Kopf] je Keyframe-Jahr */
  private wcSeries: Float32Array[] = [];
  /** Jahr je Keyframe (x-Achse) */
  private wcYears!: Float32Array;
  /** Jahres-Marker im Diagramm */
  private wcMarker!: SVGLineElement;
  /** Legenden-Elemente für die aktuellen Absolutwerte */
  private wcPop!: HTMLElement;
  private wcEnergy!: HTMLElement;
  private wcPerCap!: HTMLElement;
  /** Zuletzt geschriebenes Diagramm-Jahr (DOM-Schonung) */
  private wcLastYear = NaN;
  /** Kurven-Elemente des Diagramms */
  private wcPolysRel: SVGPolylineElement[] = [];

  /** Seitenverhältnis der Bildausschnitt-Vorschau (null = Fenster) */
  private previewAspect: number | null = null;
  /** Während des Frame-Exports pausiert die Rendering-Schleife */
  private exporting = false;

  private playBtn: HTMLButtonElement;
  private yearSlider: HTMLInputElement;
  private yearDisplay: HTMLElement;

  constructor(loaded: LoadedApp, dom: HTMLElement) {
    this.art = loaded.art;
    this.run = loaded.run;
    this.variant = loaded.variant;
    this.variantsAvailable = loaded.variantsAvailable;
    this.variantPositions.set(this.variant, this.art.positions);
    const nE = this.art.manifest.dimensions.num_entities;
    const nV = this.art.manifest.dimensions.num_vertices;
    this.interpXY = new Float32Array(nV * 2);
    this.morphXY = new Float32Array(nV * 2);
    this.vertexXY = new Float32Array(nV * 2);
    this.interpValues = new Float32Array(nE * 4);
    this.entityColors = new Float32Array(nE * 3);
    this.heights = new Float32Array(nE);

    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)").matches;
    this.timeline = new Timeline(this.art.manifest.years.frames,
      !reduced, 5);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      // Erlaubt Pixel-Readback (QA) und Bildexport (Plan Phase 7)
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    dom.appendChild(this.renderer.domElement);

    this.views = {
      flat: new FlatCartogram(this.art),
      extruded: new ExtrudedCartogram(this.art, this.renderer.domElement),
      globe: new ReferenceGlobe(this.art, this.renderer.domElement),
    };
    (this.views.flat as FlatCartogram).attachControls(this.renderer.domElement);
    // Ghost-Referenz initial auf beide flächenbasierten Ansichten
    (this.views.flat as FlatCartogram)
      .setGhostVisible(this.ghostVisible);
    (this.views.extruded as ExtrudedCartogram)
      .setGhostVisible(this.ghostVisible);

    // Farbskalen: Maxima aus dem Manifest, Untergrenze = kleines
    // tatsächlich vorkommendes Datenminimum (nicht 0 – sonst ver-
    // schwendet die Rampe einen Bereich, den kein Wert je erreicht,
    // und die Hälfte der Länder klebt auf den untersten Farbstufen).
    // Standard-Transformation Wurzel: beim Pro-Kopf-Median (~5,7k
    // kWh von max ~104k) läge die lineare Skala bei ~5 % Rampe;
    // Wurzel spreizt den unteren Bereich, Linear/Log umschaltbar.
    const ranges = this.art.manifest.scales.color.value_ranges;
    const vals = this.art.values;
    const dataMin = (comp: number, fallback: number): number => {
      let m = Infinity;
      for (let i = comp; i < vals.length; i += 4) {
        const v = vals[i];
        if (Number.isFinite(v) && v > 0 && v < m) m = v;
      }
      return Number.isFinite(m) ? m : fallback;
    };
    this.scales = {
      [VALUE.per_capita_energy_consumption]: new ValueScale(
        dataMin(VALUE.per_capita_energy_consumption,
          ranges.per_capita_energy_consumption.min ?? 0),
        ranges.per_capita_energy_consumption.max ?? 1,
        this.colorTransform),
      [VALUE.energy_consumption]: new ValueScale(
        dataMin(VALUE.energy_consumption,
          ranges.energy_consumption.min ?? 0),
        ranges.energy_consumption.max ?? 1, this.colorTransform),
      [VALUE.population]: new ValueScale(
        dataMin(VALUE.population, ranges.population.min ?? 0),
        ranges.population.max ?? 1, this.colorTransform),
      [VALUE.world_share]: new ValueScale(
        dataMin(VALUE.world_share, ranges.world_share.min ?? 0),
        ranges.world_share.max ?? 1, this.colorTransform),
    };
    // Pro-Kopf-Ausreißer (OWID-Lauf: Katar, Island bis ~320k kWh,
    // 99. Perzentil ~160k) würden die Rampe stauchen: liegt das
    // Maximum über 1,5 × 99. Perzentil, endet die Skala dort, darüber
    // Endfarbe (Legende „≥"). Aktueller Lauf: 104k vs. 85k – unverändert.
    {
      const pc = VALUE.per_capita_energy_consumption;
      const xs: number[] = [];
      for (let i = pc; i < vals.length; i += 4) {
        if (Number.isFinite(vals[i]) && vals[i] > 0) xs.push(vals[i]);
      }
      xs.sort((a, b) => a - b);
      const p99 = xs.length ? xs[Math.floor(0.99 * (xs.length - 1))] : 0;
      const scale = this.scales[pc];
      if (p99 > 0 && scale.max > 1.5 * p99) {
        scale.max = p99;
        scale.openMax = true;
      }
      // Obergrenze höchstens wie im Pro-Jahr-Fahrplan (Welt 100 000 kWh)
      const cap = this.perCapitaScale().max1;
      if (scale.max > cap) {
        scale.max = cap;
        scale.openMax = true;
      }
    }
    this.heightMetric = VALUE.world_share;

    let minX = Infinity, maxX = -Infinity;
    for (let i = 0; i < nV; i++) {
      const x = this.art.positionsOriginal[i * 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    this.worldWidth = maxX - minX;
    this.updateFitHeights();

    // Bezugsgebiet der Anteile/Summen (Regions-Lauf, z. B. Europa):
    // vor Legende und Diagramm setzen, die Beschriftungen nutzen es
    const regionLabel = this.art.manifest.region?.label ?? null;
    setRegion(regionLabel);
    for (const id of ["metricSelect", "heightSelect"]) {
      const opt = document.getElementById(id)
        ?.querySelector('option[value="1"]');
      if (opt) opt.textContent = shareShort();
    }
    document.getElementById("heightLabel")!.textContent = shareShort();
    document.getElementById("wcTitle")!.textContent =
      `${totalLabel()} · relativ zum Maximum`;

    this.legend = new Legend();
    this.panel = new DetailPanel(this.art);
    this.panel.onClose = () => { this.selected = null; this.markDirty(); };

    this.tooltip = document.getElementById("tooltip")!;
    this.playBtn = document.getElementById("playBtn") as HTMLButtonElement;
    this.yearSlider = document.getElementById("yearSlider") as HTMLInputElement;
    // Jahresbereich je Lauf (z. B. OWID 1965–2025)
    const [yearMin, yearMax] = this.art.manifest.years.data_range;
    this.yearSlider.min = String(yearMin);
    this.yearSlider.max = String(yearMax);
    const span = `${regionLabel ? regionLabel + " " : ""}${yearMin}–${yearMax}`;
    document.getElementById("yearRange")!.textContent = span;
    document.title = `Animated Energy Cartogram · ${span}`;
    this.yearDisplay = document.getElementById("yearDisplay")!;

    this.buildWorldChart();

    this.wireControls();
    this.setMode(this.mode);   // Optionsgruppen an den Startmodus anpassen
    this.updateLegend();
    this.updateAreaLabel();
    this.resize();
    window.addEventListener("resize", () => this.resize());

    // Erst-Frame und Rendering-Loop
    this.markDirty();
    let last = performance.now();
    const loop = (now: number) => {
      // rAF-Zeitstempel = Beginn des Bildes, kann vor dem ersten
      // performance.now() liegen -> nie negativ (sonst Jahr < Start)
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
      last = now;
      if (this.exporting) {
        requestAnimationFrame(loop);
        return;
      }
      this.timeline.tick(dt);
      // Sanfter Übergang Kartogramm <-> Original-Geografie (600 ms)
      if (this.geoBlend !== this.geoBlendTarget) {
        const step = dt / 0.6;
        this.geoBlend = this.geoBlendTarget > this.geoBlend
          ? Math.min(this.geoBlend + step, this.geoBlendTarget)
          : Math.max(this.geoBlend - step, this.geoBlendTarget);
        this.markDirty();
      }
      // Sanfter Übergang zwischen Flächen-Varianten (600 ms)
      if (this.variantBlend !== this.variantBlendTarget) {
        const step = dt / 0.6;
        this.variantBlend = this.variantBlendTarget > this.variantBlend
          ? Math.min(this.variantBlend + step, this.variantBlendTarget)
          : Math.max(this.variantBlend - step, this.variantBlendTarget);
        this.markDirty();
      }
      this.syncUI();
      this.updateFrameIfNeeded();
      const view = this.views[this.mode];
      view.applyCamera();
      this.renderer.render(view.scene, view.camera);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------- Frames

  private markDirty(): void {
    this.lastFrameKey = "";
  }

  private updateFrameIfNeeded(): void {
    const s = this.timeline.state;
    const key = `${s.frameA}|${s.frameB}|${s.t.toFixed(5)}|${this.metric}` +
      `|${this.hovered}|${this.selected}|${this.heightEnabled}` +
      `|${this.heightMetric}|${this.heightTransform}|${this.heightNormalization}|${this.mode}` +
      `|${this.colorNormalization}` +
      `|${this.geoBlend.toFixed(3)}|${this.variant}` +
      `|${this.variantBlend.toFixed(3)}`;
    if (key === this.lastFrameKey) return;
    this.lastFrameKey = key;
    this.updateFrame();
    // Debug-Kanal (DOM, aus jeder JS-Welt lesbar)
    document.documentElement.dataset.frameKey = key;
    // Detailpanel live nachziehen (max. ~2× pro Jahresviertel)
    if (this.selected !== null &&
        Math.abs(this.timeline.displayYear - this.lastPanelYear) >= 0.25) {
      this.lastPanelYear = this.timeline.displayYear;
      this.panel.show(this.selected, this.timeline.displayYear,
        this.interpValues,
        this.countryNameFor({
          entity: this.selected,
          triangle: this.selectedTriangle ?? -1,
        }));
    }
  }

  private lastPanelYear = -1e9;

  private updateFrame(): void {
    const art = this.art;
    const nE = art.manifest.dimensions.num_entities;
    const s = this.timeline.state;
    const fa = s.frameA, fb = s.frameB, t = s.t;

    // Positionen: Jahres-Interpolation der aktiven Flächen-Variante
    // (Plan §7.1), ggf. weich überblendet von der Ausgangs-Variante
    if (this.variantBlend >= 1) this.morphFrom = null;
    lerpPositions(art, fa, fb, t, this.interpXY);
    if (this.morphFrom !== null) {
      lerpPositions(art, fa, fb, t, this.morphXY, this.morphFrom);
      // Smoothstep-Ease auf dem linearen Blend-Faktor
      const q = this.variantBlend * this.variantBlend
        * (3 - 2 * this.variantBlend);
      const inv = 1 - q;
      const n = this.vertexXY.length;
      for (let i = 0; i < n; i++) {
        this.vertexXY[i] = this.morphXY[i] * inv + this.interpXY[i] * q;
      }
    } else {
      this.vertexXY.set(this.interpXY);
    }

    // Werte interpolieren (Plan §7.1)
    for (let i = 0; i < nE * 4; i++) {
      const a = art.values[fa * nE * 4 + i];
      const b = art.values[fb * nE * 4 + i];
      // Datenlücke auf einer Seite (Reihenbeginn/-ende): Wert des
      // näheren Frames statt NaN (NaN · 0 bliebe NaN, z. B. 1980
      // als Frame 1979 mit t = 1)
      this.interpValues[i] = Number.isFinite(a) && Number.isFinite(b)
        ? a * (1 - t) + b * t
        : (t < 0.5 ? a : b);
    }

    // Farben: Kennzahl-Skala, keine Daten -> Grau, Hervorhebungen
    const scale = this.colorNormalization === "perYear"
      ? this.updateYearScale(nE) : this.scales[this.metric];
    const rgb: [number, number, number] = [0, 0, 0];
    for (let e = 0; e < nE; e++) {
      const v = this.interpValues[e * 4 + this.metric];
      if (!Number.isFinite(v)) {
        rgb[0] = NO_DATA_COLOR[0];
        rgb[1] = NO_DATA_COLOR[1];
        rgb[2] = NO_DATA_COLOR[2];
      } else {
        rampColor(scale.normalize(v), rgb);
      }
      // Hervorhebung
      if (e === this.selected) {
        rgb[0] = rgb[0] * 0.55 + 0.45;
        rgb[1] = rgb[1] * 0.55 + 0.45;
        rgb[2] = rgb[2] * 0.55 + 0.45;
      } else if (e === this.hovered) {
        rgb[0] = rgb[0] * 0.75 + 0.25;
        rgb[1] = rgb[1] * 0.75 + 0.25;
        rgb[2] = rgb[2] * 0.75 + 0.25;
      }
      this.entityColors[e * 3] = rgb[0];
      this.entityColors[e * 3 + 1] = rgb[1];
      this.entityColors[e * 3 + 2] = rgb[2];
    }

    // Höhen: empfindliche Skala – linear gegen das MAXIMUM DES JAHRES
    // (nicht das globale Maximum 1820–2020: frühe Jahre hatten sonst
    // fast keine sichtbaren Unterschiede), optional Wurzel-Transfor-
    // mation für stärkere Sichtbarkeit kleinerer Werte.
    // Alternativ: globale Normalisierung (absolute Werte, höhere
    // max_fraction für bessere Sichtbarkeit).
    const baseMaxFrac = art.manifest.scales.height.max_fraction ?? 0.09;
    const maxFrac = this.heightNormalization === "global" ? 0.2 : baseMaxFrac;
    
    // Get global min/max for the current height metric from value_ranges
    const metricNames = ["population", "world_share", "energy_consumption", "per_capita_energy_consumption"];
    const heightMetricName = metricNames[this.heightMetric];
    const valueRanges = art.manifest.scales.color.value_ranges;
    // For heights, use actual non-zero min (exclude NaN/0) as baseline
    const range = valueRanges[heightMetricName];
    const globalMin = range?.min ?? 0;
    const globalMax = range?.max ?? 1;
    // If min is 0, use a small epsilon to avoid division by zero
    const effectiveGlobalMin = globalMin > 0 ? globalMin : 0.001;
    const globalRange = globalMax - effectiveGlobalMin;
    
    // Per-year mode: normalize against year max/min (excluding missing/zero values)
    let yearMax = 0;
    let yearMin = Infinity;
    let topEntity = -1;
    for (let e = 0; e < nE; e++) {
      const v = this.interpValues[e * 4 + this.heightMetric];
      if (Number.isFinite(v) && v > 0) {
        if (v > yearMax) { yearMax = v; topEntity = e; }
        if (v < yearMin) yearMin = v;
      }
    }
    if (yearMax <= 0) yearMax = 1;
    if (yearMin === Infinity) yearMin = 0;
    // Use non-zero min for per-year normalization
    const effectiveYearMin = yearMin > 0 ? yearMin : 0.001;
    
    for (let e = 0; e < nE; e++) {
      const v = this.interpValues[e * 4 + this.heightMetric];
      if (!this.heightEnabled || !Number.isFinite(v) || v <= 0) {
        this.heights[e] = 0;
        continue;
      }
      
      let x: number;
      if (this.heightNormalization === "global") {
        // Global mode: normalize against global min/max (excluding missing/zero)
        x = (v - effectiveGlobalMin) / globalRange;
      } else {
        // Per-year mode: normalize against year min/max (excluding missing/zero)
        const yearRange = yearMax - effectiveYearMin;
        x = yearRange > 0 ? (v - effectiveYearMin) / yearRange : 0;
      }
      
      const t = this.heightTransform === "sqrt"
        ? Math.sqrt(x)
        : this.heightTransform === "square" ? x * x : x;
      this.heights[e] = t * maxFrac * this.worldWidth;
    }

    // Höhenlegende: Wert für flach (lo) und für den höchsten Block (hi)
    const global = this.heightNormalization === "global";
    this.legend.updateHeight(
      this.heightEnabled && this.mode !== "flat" && topEntity >= 0
        ? {
          component: this.heightMetric,
          lo: global ? effectiveGlobalMin : effectiveYearMin,
          hi: global ? globalMax : yearMax,
          transform: this.heightTransform,
          perYear: !global,
          topName: art.entities[topEntity].display_name,
        }
        : null);

    const update: FrameUpdate = {
      vertexXY: this.vertexXY,
      entityColors: this.entityColors,
      // Höhen: 2.5D UND Globus (Extrusion auf der Kugel); nur Flach nicht
      heights: this.mode !== "flat" ? this.heights : null,
      // Smoothstep-Ease auf dem linearen Blend-Faktor
      geoBlend: this.geoBlend * this.geoBlend * (3 - 2 * this.geoBlend),
    };
    this.views[this.mode].updateFrame(update);
    // Debug-Kanal: Stichproben der Entitätsfarben (DOM-lesbar);
    // Regions-Läufe haben weniger Entitäten (Europa: 37/38)
    const probe = [0, 30, 72].filter((e) => e < nE).map((e) =>
      `${e}:${this.entityColors[e * 3].toFixed(2)},` +
      `${this.entityColors[e * 3 + 1].toFixed(2)}`).join(" ");
    document.documentElement.dataset.colorProbe = probe;
  }

  // ---------------------------------------------------------- UI

  private syncUI(): void {
    const year = this.timeline.displayYear;
    this.yearDisplay.textContent = formatYear(year);
    if (!this.yearSliderDragged) {
      this.yearSlider.value = String(Math.round(year));
    }
    this.updateWorldChart(year);
    const playing = this.timeline.state.playing;
    this.playBtn.textContent = playing ? "⏸" : "▶";
  }

  private yearSliderDragged = false;

  // ------------------------------------- Welt-Verlaufsdiagramm

  /** Diagramm einmalig aufbauen: Weltsummen je Keyframe-Jahr aus
   *  values.f32 (Komponenten s. VALUE), drei normierte Kurven, Jahres-
   *  Marker + Legende. Klick ins Diagramm setzt das Jahr. */
  private buildWorldChart(): void {
    const svg = document.getElementById("wcSvg") as SVGSVGElement | null;
    this.wcPop = document.getElementById("wcPop")!;
    this.wcEnergy = document.getElementById("wcEnergy")!;
    this.wcPerCap = document.getElementById("wcPerCap")!;
    if (!svg) return;

    const art = this.art;
    const nF = art.manifest.dimensions.num_frames;
    const nE = art.manifest.dimensions.num_entities;
    const frameInfos = art.manifest.years.frames;
    const frames = frameInfos.map((fi) => fi.year);
    const H = 92;   // viewBox-Höhe (Breite 250 siehe wcDrawSeries)

    // Weltsummen je Frame (NaN = keine Daten -> 0/überspringen)
    const pop = new Float32Array(nF);
    const energy = new Float32Array(nF);
    for (let f = 0; f < nF; f++) {
      let p = 0, en = 0;
      for (let e = 0; e < nE; e++) {
        const pv = art.values[(f * nE + e) * 4 + VALUE.population];
        const ev = art.values[(f * nE + e) * 4
          + VALUE.energy_consumption];
        if (Number.isFinite(pv)) p += pv;
        if (Number.isFinite(ev)) en += ev;
      }
      pop[f] = p;
      energy[f] = en;
    }
    const perCap = new Float32Array(nF);
    for (let f = 0; f < nF; f++) {
      // Mtoe -> kWh: 1 Mtoe = 10^6 toe, 1 toe = 11 630 kWh
      // (=> 1 Mtoe = 1,163e10 kWh). Gegen die gespeicherte Pro-Kopf-
      // Komponente validiert (USA 2020: exakt 93 427 kWh).
      perCap[f] = pop[f] > 0
        ? energy[f] * 11630 * 1e6 / pop[f] : NaN;
    }
    this.wcSeries = [pop, energy, perCap];
    this.wcYears = new Float32Array(frames);

    const y0 = frames[0], y1 = frames[frames.length - 1];
    const NS = "http://www.w3.org/2000/svg";

    // Ein Diagramm: relativ zum Maximum (linear). Die absoluten
    // Werte stehen in der Legende – ein separates Log-Diagramm
    // brachte keinen Mehrwert (Benutzerentscheid).
    this.wcDrawSeries(svg);

    // Jahres-Marker (vertikal, über allem)
    const marker = document.createElementNS(NS, "line");
    marker.setAttribute("x1", "0"); marker.setAttribute("x2", "0");
    marker.setAttribute("y1", "0"); marker.setAttribute("y2", String(H));
    marker.setAttribute("stroke", "#e6edf3");
    marker.setAttribute("stroke-width", "1");
    marker.setAttribute("opacity", "0.85");
    svg.appendChild(marker);
    this.wcMarker = marker;

    // Klick/ziehen im Diagramm = Jahr scrubben
    const seekFromEvent = (ev: PointerEvent) => {
      const r = svg.getBoundingClientRect();
      const t = Math.min(1,
        Math.max(0, (ev.clientX - r.left) / r.width));
      this.seekYear(y0 + t * (y1 - y0));
    };
    svg.addEventListener("pointerdown", (ev) => {
      seekFromEvent(ev);
      const mv = (e: PointerEvent) => seekFromEvent(e);
      const up = () => {
        window.removeEventListener("pointermove", mv);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", mv);
      window.addEventListener("pointerup", up);
    });
  }

  /** Kurven (neu) zeichnen: linear gegen das jeweilige Maximum.
   *  Die absoluten Werte nennt die Legende. */
  private wcDrawSeries(svg: SVGSVGElement): void {
    for (const p of this.wcPolysRel) p.remove();
    this.wcPolysRel = [];

    const W = 250, H = 92, PAD = 3;
    const nF = this.wcYears.length;
    if (nF === 0) return;
    const frames = this.wcYears;
    const y0 = frames[0], y1 = frames[nF - 1];
    const xOf = (year: number): number => (year - y0) / (y1 - y0) * W;
    const NS = "http://www.w3.org/2000/svg";
    const colors = App.WC_COLORS;

    this.wcSeries.forEach((series, si) => {
      let lo = Infinity, hi = -Infinity;
      for (let f = 0; f < nF; f++) {
        const v = series[f];
        if (!Number.isFinite(v) || v <= 0) continue;
        if (v > hi) hi = v;
        if (v < lo) lo = v;
      }
      if (!Number.isFinite(lo) || hi <= lo) return;
      const denom = hi;
      if (denom <= 0) return;
      const mapT = (v: number): number => v / denom;
      const pts: string[] = [];
      for (let f = 0; f < nF; f++) {
        const v = series[f];
        if (!Number.isFinite(v) || v <= 0) continue;
        const t = mapT(v);
        const y = H - PAD - t * (H - 2 * PAD);
        pts.push(`${xOf(frames[f]).toFixed(1)},${y.toFixed(1)}`);
      }
      if (pts.length < 2) return;
      const poly = document.createElementNS(NS, "polyline");
      poly.setAttribute("points", pts.join(" "));
      poly.setAttribute("fill", "none");
      poly.setAttribute("stroke", colors[si]);
      poly.setAttribute("stroke-width", "1.6");
      poly.setAttribute("stroke-linejoin", "round");
      svg.appendChild(poly);
      this.wcPolysRel.push(poly);
    });
  }

  /** Marker + Legende auf das aktuelle Jahr stellen (gedrosselt). */
  private updateWorldChart(year: number): void {
    if (this.wcSeries.length === 0) return;
    if (Number.isFinite(this.wcLastYear)
        && Math.abs(year - this.wcLastYear) < 0.2) return;
    this.wcLastYear = year;

    const nF = this.wcYears.length;
    const y0 = this.wcYears[0], y1 = this.wcYears[nF - 1];
    const t = Math.min(1, Math.max(0, (year - y0) / (y1 - y0)));
    const mx = String(t * 250);
    this.wcMarker.setAttribute("x1", mx);
    this.wcMarker.setAttribute("x2", mx);

    const [pop, energy, perCap] = this.worldTotalsText(year);
    this.wcPop.textContent = pop;
    this.wcEnergy.textContent = energy;
    this.wcPerCap.textContent = perCap;
  }

  /** Weltsummen [Bevölkerung, Gesamtenergie, Pro Kopf] am Jahr,
   *  zwischen den Keyframes interpoliert und formatiert. */
  private worldTotalsText(year: number): [string, string, string] {
    const nF = this.wcYears.length;
    const y0 = this.wcYears[0], y1 = this.wcYears[nF - 1];
    const t = Math.min(1, Math.max(0, (year - y0) / (y1 - y0)));
    const at = (series: Float32Array): number => {
      const fy = t * (nF - 1);
      const i0 = Math.min(nF - 1, Math.max(0, Math.floor(fy)));
      const i1 = Math.min(nF - 1, i0 + 1);
      const q = fy - i0;
      const a = series[i0], b = series[i1];
      if (!Number.isFinite(a)) return b;
      if (!Number.isFinite(b)) return a;
      return a * (1 - q) + b * q;
    };
    const pop = at(this.wcSeries[0]);
    const energy = at(this.wcSeries[1]);
    const perCap = at(this.wcSeries[2]);
    // Alle Werte mit genau einer Nachkommastelle; pro Kopf in MWh,
    // damit „14.566 kWh“ nicht als 14,566 gelesen wird
    return [
      App.fmtBig(pop),
      Number.isFinite(energy) ? App.fmt1(energy) + " Mtoe" : "–",
      Number.isFinite(perCap) ? App.fmt1(perCap / 1000) + " MWh" : "–",
    ];
  }

  /** Zahl mit genau einer Nachkommastelle (deutsch): 1.496,6 */
  private static fmt1(v: number): string {
    return v.toLocaleString("de-DE",
      { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  /** Kurvenfarben des Welt-Diagramms (wie die Legende in index.html) */
  private static readonly WC_COLORS =
    ["var(--accent)", "var(--accent-warm)", "#9ece6a"];

  /** Große Zahlen kompakt (deutsch), eine Nachkommastelle:
   *  8,1 Mrd · 372,9 Mio. · 84.500,0 */
  private static fmtBig(v: number): string {
    if (!Number.isFinite(v)) return "–";
    if (v >= 1e9) return App.fmt1(v / 1e9) + " Mrd";
    if (v >= 1e6) return App.fmt1(v / 1e6) + " Mio.";
    return App.fmt1(v);
  }

  private wireControls(): void {
    const viewBtns = document.getElementById("viewBtns")!;
    viewBtns.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = (btn as HTMLElement).dataset.mode as ViewMode;
        this.setMode(mode);
        viewBtns.querySelectorAll("button").forEach((b) =>
          b.classList.toggle("active", b === btn));
      });
    });

    const metricSelect = document.getElementById("metricSelect") as
      HTMLSelectElement;
    metricSelect.addEventListener("change", () => {
      this.metric = Number(metricSelect.value);
      this.updateLegend();
      this.markDirty();
    });

    const colorScaleSelect = document.getElementById("colorScaleSelect") as
      HTMLSelectElement;
    colorScaleSelect.value = this.colorTransform;
    colorScaleSelect.addEventListener("change", () => {
      const t = colorScaleSelect.value as ColorTransform;
      this.colorTransform = t;
      for (const k of Object.keys(this.scales)) {
        this.scales[Number(k)].transform = t;
      }
      this.updateLegend();
      this.markDirty();
    });

    // Farbskala (Rampe), optional umgekehrt
    // Farbskala pro Jahr (relativ, Standard) oder global (absolut)
    const colorNormSelect =
      document.getElementById("colorNormSelect") as HTMLSelectElement;
    colorNormSelect.value = this.colorNormalization;
    colorNormSelect.addEventListener("change", () => {
      this.colorNormalization =
        colorNormSelect.value === "global" ? "global" : "perYear";
      this.yearScaleKey = "";
      this.updateLegend();
      this.markDirty();
    });

    const colormapSelect = document.getElementById("colormapSelect") as
      HTMLSelectElement;
    const colormapReverse = document.getElementById("colormapReverse") as
      HTMLInputElement;
    for (const [key, cm] of Object.entries(COLORMAPS)) {
      colormapSelect.add(new Option(cm.label, key));
    }
    colormapSelect.value = DEFAULT_COLORMAP;
    const applyColormap = () => {
      setColormap(colormapSelect.value, colormapReverse.checked);
      this.updateLegend();
      this.markDirty();
    };
    colormapSelect.addEventListener("change", applyColormap);
    colormapReverse.addEventListener("change", applyColormap);

    const heightToggle = document.getElementById("heightToggle") as
      HTMLInputElement;
    heightToggle.addEventListener("change", () => {
      this.heightEnabled = heightToggle.checked;
      this.updateFitHeights();
      this.markDirty();
    });

    const heightSelect = document.getElementById("heightSelect") as
      HTMLSelectElement;
    heightSelect.value = String(this.heightMetric);
    heightSelect.addEventListener("change", () => {
      this.heightMetric = Number(heightSelect.value);
      this.updateFitHeights();
      this.markDirty();
    });

    // Höhen-Transformation: Wurzel = empfindlicher (kleine Werte
    // deutlicher), linear = proportional
    const heightScaleSelect =
      document.getElementById("heightScaleSelect") as HTMLSelectElement;
    heightScaleSelect.value = this.heightTransform;
    heightScaleSelect.addEventListener("change", () => {
      const v = heightScaleSelect.value;
      this.heightTransform =
        v === "linear" ? "linear" : v === "square" ? "square" : "sqrt";
      this.updateFitHeights();
      this.markDirty();
    });

    // Höhen-Normalisierung: per Jahr (relativ) oder global (absolut)
    const heightNormSelect =
      document.getElementById("heightNormSelect") as HTMLSelectElement;
    heightNormSelect.value = this.heightNormalization;
    heightNormSelect.addEventListener("change", () => {
      const v = heightNormSelect.value;
      this.heightNormalization = v === "global" ? "global" : "perYear";
      this.updateFitHeights();
      this.markDirty();
    });

    const ghostToggle = document.getElementById("ghostToggle") as
      HTMLInputElement;
    ghostToggle.addEventListener("change", () => {
      this.ghostVisible = ghostToggle.checked;
      (this.views.flat as FlatCartogram)
        .setGhostVisible(this.ghostVisible);
      (this.views.extruded as ExtrudedCartogram)
        .setGhostVisible(this.ghostVisible);
    });

    const geoToggle = document.getElementById("geoToggle") as
      HTMLInputElement;
    geoToggle.checked = this.geoMode;
    geoToggle.addEventListener("change", () => {
      this.setGeoMode(geoToggle.checked);
    });

    // Kartogramm-Fläche (Variante): gleiche Topologie, andere
    // Zielfläche – Positionssatz ggf. nachladen und weich morphen
    const variantSelect = document.getElementById("variantSelect") as
      HTMLSelectElement;
    for (const opt of Array.from(variantSelect.options)) {
      const v = opt.value as VariantId;
      const avail = this.variantsAvailable.includes(v);
      opt.disabled = !avail;
      opt.textContent = avail ? VARIANT_LABELS[v]
        : `${VARIANT_LABELS[v]} (noch nicht gelöst)`;
      if (avail && v === this.variant) opt.selected = true;
    }
    variantSelect.addEventListener("change", () => {
      this.setVariant(variantSelect.value as VariantId);
    });

    // Kartogramm-Lauf: anderer Mesh → kompletter Neuaufbau via
    // URL-Parameter (Jahr bleibt erhalten)
    const runSelect = document.getElementById("runSelect") as
      HTMLSelectElement;
    runSelect.value = this.run;
    runSelect.addEventListener("change", () => {
      const p = new URLSearchParams();
      p.set("run", runSelect.value);
      if (this.variant !== "population") {
        p.set("variant", this.variant);
      }
      p.set("year", String(Math.round(this.timeline.displayYear)));
      location.href = `${location.pathname}?${p.toString()}`;
    });

    document.getElementById("resetCam")!.addEventListener("click", () => {
      this.views[this.mode].resetCamera();
    });

    this.playBtn.addEventListener("click", () => {
      this.timeline.setPlaying(!this.timeline.state.playing);
    });

    this.yearSlider.addEventListener("pointerdown", () => {
      this.yearSliderDragged = true;
    });
    this.yearSlider.addEventListener("pointerup", () => {
      this.yearSliderDragged = false;
    });
    this.yearSlider.addEventListener("input", () => {
      this.timeline.seekYear(Number(this.yearSlider.value));
      this.markDirty();
    });

    const speedSelect = document.getElementById("speedSelect") as
      HTMLSelectElement;
    speedSelect.addEventListener("change", () => {
      this.timeline.state.speed = Number(speedSelect.value);
    });

    window.addEventListener("keydown", (e) => {
      if (e.target instanceof HTMLSelectElement) return;
      // Zahlenfelder (Export-Jahre) brauchen Pfeiltasten selbst
      if (e.target instanceof HTMLInputElement &&
          e.target.type !== "checkbox") return;
      if (e.code === "Space") {
        e.preventDefault();
        this.timeline.setPlaying(!this.timeline.state.playing);
      } else if (e.code === "ArrowLeft") {
        this.timeline.stepYear(-1);
        this.timeline.setPlaying(false);
        this.markDirty();
      } else if (e.code === "ArrowRight") {
        this.timeline.stepYear(1);
        this.timeline.setPlaying(false);
        this.markDirty();
      } else if (e.code === "KeyG") {
        this.setGeoMode(!this.geoMode);
        (document.getElementById("geoToggle") as HTMLInputElement).checked =
          this.geoMode;
      }
    });

    // Hover + Auswahl
    const canvas = this.renderer.domElement;
    // Canvas-relative Koordinaten (bei 16:9-Vorschau liegt die Canvas
    // zentriert mit Rand im Fenster)
    const pickAt = (e: MouseEvent): PickResult | null => {
      const r = canvas.getBoundingClientRect();
      return this.views[this.mode].pick(
        e.clientX - r.left, e.clientY - r.top, r.width, r.height);
    };
    canvas.addEventListener("pointermove", (e) => {
      const hit = pickAt(e);
      const entity = hit ? hit.entity : null;
      if (entity !== this.hovered) {
        this.hovered = entity;
        this.markDirty();
      }
      this.updateTooltip(e, hit);
    });
    canvas.addEventListener("pointerleave", () => {
      this.hovered = null;
      this.tooltip.style.display = "none";
      this.markDirty();
    });
    canvas.addEventListener("click", (e) => {
      const hit = pickAt(e);
      const entity = hit ? hit.entity : null;
      this.selected = entity;
      this.selectedTriangle = hit ? hit.triangle : null;
      if (entity !== null && hit) {
        this.panel.show(entity, this.timeline.displayYear,
          this.interpValues, this.countryNameFor(hit));
      } else {
        this.panel.hide();
      }
      this.markDirty();
    });
  }

  /** Anzeigename eines Treffers: bei Polygon-Teilen mit Ländername
   *  (Restliche Welt: Natural-Earth-Länder) das konkrete Land,
   *  sonst der Entitätsname. */
  private countryNameFor(hit: PickResult): string | undefined {
    const art = this.art;
    if (art.triangleRing && art.ringNames) {
      const ring = art.triangleRing[hit.triangle];
      if (ring !== undefined && ring < art.ringNames.length) {
        const name = art.ringNames[ring];
        if (name) return name;
      }
    }
    return undefined;
  }

  private updateTooltip(e: PointerEvent, hit: PickResult | null): void {
    if (hit === null) {
      this.tooltip.style.display = "none";
      return;
    }
    const meta = this.art.entities[hit.entity];
    const v = this.interpValues[hit.entity * 4 + this.metric];
    const name = this.countryNameFor(hit) ?? meta.display_name;
    this.tooltip.innerHTML =
      `<span class="name">${name}</span> · ` +
      `<span class="val">${formatValue(v, this.metric)}</span>` +
      (meta.is_other_world ? " (keine Energiedaten)" : "");
    this.tooltip.style.display = "block";
    const pad = 14;
    this.tooltip.style.left =
      Math.min(e.clientX + pad, window.innerWidth - 240) + "px";
    this.tooltip.style.top = (e.clientY + pad) + "px";
  }

  private updateLegend(): void {
    const perYear = this.colorNormalization === "perYear";
    this.legend.update(perYear ? this.yearScale : this.scales[this.metric],
      this.metric, this.colorTransform, perYear);
  }

  /** Größte Blockhöhe je Land über alle Jahre (gleiche Formel wie in
   *  updateFrame) an die 2.5D-Ansicht: die Kamera-Einpassung hält so
   *  auch hohe Blöcke am Kartenrand (z. B. Russland) im Bild. */
  private updateFitHeights(): void {
    const art = this.art;
    const nE = art.manifest.dimensions.num_entities;
    const nF = art.manifest.dimensions.num_frames;
    const out = new Float32Array(nE);
    if (this.heightEnabled) {
      const m = this.heightMetric;
      const baseMaxFrac = art.manifest.scales.height.max_fraction ?? 0.09;
      const global = this.heightNormalization === "global";
      const maxFrac = global ? 0.2 : baseMaxFrac;
      const names = ["population", "world_share", "energy_consumption",
        "per_capita_energy_consumption"];
      const range = art.manifest.scales.color.value_ranges[names[m]];
      const gMin = (range?.min ?? 0) > 0 ? range!.min! : 0.001;
      const gRange = (range?.max ?? 1) - gMin;
      const val = (f: number, e: number) => art.values[(f * nE + e) * 4 + m];
      for (let f = 0; f < nF; f++) {
        let hi = 0, lo = Infinity;
        for (let e = 0; e < nE; e++) {
          const v = val(f, e);
          if (Number.isFinite(v) && v > 0) {
            if (v > hi) hi = v;
            if (v < lo) lo = v;
          }
        }
        if (hi <= 0) continue;
        const yMin = lo > 0 && lo !== Infinity ? lo : 0.001;
        for (let e = 0; e < nE; e++) {
          const v = val(f, e);
          if (!Number.isFinite(v) || v <= 0) continue;
          let x = global ? (v - gMin) / gRange
            : (hi - yMin > 0 ? (v - yMin) / (hi - yMin) : 0);
          x = Math.max(0, x);
          const t = this.heightTransform === "sqrt" ? Math.sqrt(x)
            : this.heightTransform === "square" ? x * x : x;
          const h = t * maxFrac * this.worldWidth;
          if (h > out[e]) out[e] = h;
        }
      }
    }
    (this.views.extruded as ExtrudedCartogram).setFitHeights(out);
  }

  /** Farbskala Energie pro Kopf (kWh) im Pro-Jahr-Modus: Untergrenze
   *  fest, Obergrenze linear von y0 bis y1, davor/danach konstant.
   *  Werte darüber/darunter erhalten die Endfarben („≥"/„≤"). */
  private static readonly PER_CAPITA_SCALE = {
    min: 5000, y0: 1820, max0: 25000, y1: 2020, max1: 100000,
  };
  /** Europa ab 1920 (mit/ohne Russland): 40 000 → 80 000 kWh */
  private static readonly PER_CAPITA_SCALE_EUROPE_1920 = {
    min: 5000, y0: 1920, max0: 40000, y1: 2025, max1: 80000,
  };

  /** Fahrplan des geladenen Laufs */
  private perCapitaScale(): typeof App.PER_CAPITA_SCALE {
    const m = this.art.manifest;
    return (m.region?.id ?? "").startsWith("europe")
      && m.years.data_range[0] >= 1920
      ? App.PER_CAPITA_SCALE_EUROPE_1920 : App.PER_CAPITA_SCALE;
  }

  private perCapitaBounds(year: number): [number, number] {
    const c = this.perCapitaScale();
    const u = Math.min(1, Math.max(0, (year - c.y0) / (c.y1 - c.y0)));
    return [c.min, c.max0 + u * (c.max1 - c.max0)];
  }

  /** Rohgrenzen je Frame und Kennzahl (Minimum/gekapptes Maximum der
   *  positiven Werte), geglättet als 20-jähriges gleitendes Mittel. */
  private smoothBounds = new Map<number, { min: Float64Array; max: Float64Array }>();

  /** Fenster des gleitenden Mittels der Farbskalen-Grenzen (Jahre) */
  private static readonly BOUNDS_WINDOW_YEARS = 20;

  private smoothedBoundsFor(metric: number): { min: Float64Array; max: Float64Array } {
    const cached = this.smoothBounds.get(metric);
    if (cached) return cached;
    const art = this.art;
    const nF = art.manifest.dimensions.num_frames;
    const nE = art.manifest.dimensions.num_entities;
    const years = art.manifest.years.frames.map((fi) => fi.year);
    const rawMin = new Float64Array(nF).fill(NaN);
    const rawMax = new Float64Array(nF).fill(NaN);
    const xs: number[] = [];
    for (let f = 0; f < nF; f++) {
      xs.length = 0;
      for (let e = 0; e < nE; e++) {
        const v = art.values[(f * nE + e) * 4 + metric];
        if (Number.isFinite(v) && v > 0) xs.push(v);
      }
      if (xs.length === 0) continue;
      xs.sort((a, b) => a - b);
      let max = xs[xs.length - 1];
      // Pro-Kopf-Ausreißer (Katar, Island …) wie bisher am 99. Perzentil
      if (metric === VALUE.per_capita_energy_consumption) {
        const p99 = xs[Math.floor(0.99 * (xs.length - 1))];
        if (p99 > xs[0] && max > 1.5 * p99) max = p99;
      }
      rawMin[f] = xs[0];
      rawMax[f] = max;
    }
    // Zentriertes Fenster ±10 Jahre; Randjahre halb gewichtet (= 20
    // Jahre), an den Reihenenden verkürzt. Doppelte Jahre (Quellen-
    // brüche) gehen je mit ihrem Gewicht ein.
    const half = App.BOUNDS_WINDOW_YEARS / 2;
    const min = new Float64Array(nF);
    const max = new Float64Array(nF);
    for (let f = 0; f < nF; f++) {
      let w = 0, sMin = 0, sMax = 0;
      for (let g = 0; g < nF; g++) {
        if (!Number.isFinite(rawMin[g])) continue;
        const d = Math.abs(years[g] - years[f]);
        if (d > half) continue;
        const wg = d === half ? 0.5 : 1;
        w += wg; sMin += wg * rawMin[g]; sMax += wg * rawMax[g];
      }
      min[f] = w > 0 ? sMin / w : this.scales[metric].min;
      max[f] = w > 0 ? sMax / w : this.scales[metric].max;
      if (!(max[f] > min[f])) max[f] = min[f] * 1.0001;
    }
    const out = { min, max };
    this.smoothBounds.set(metric, out);
    return out;
  }

  /** Farbskala des angezeigten (interpolierten) Jahres: Grenzen als
   *  20-jähriges gleitendes Mittel der Jahresgrenzen (kein Flackern
   *  durch einzelne Ausreißer). Werte außerhalb erhalten die Endfarben,
   *  die Legende zeigt dann „≥" bzw. „≤". Schreibt die Legende neu,
   *  wenn sich die angezeigten Grenzen ändern (auch für PNG-Export). */
  private updateYearScale(nE: number): ValueScale {
    const s = this.timeline.state;
    const ys = this.yearScale;
    ys.transform = this.colorTransform;
    if (this.metric === VALUE.per_capita_energy_consumption) {
      // Pro Kopf: fester Fahrplan statt Datengrenzen (siehe PER_CAPITA_SCALE)
      const fr = this.art.manifest.years.frames;
      const year = fr[s.frameA].year * (1 - s.t) + fr[s.frameB].year * s.t;
      [ys.min, ys.max] = this.perCapitaBounds(year);
    } else {
      const b = this.smoothedBoundsFor(this.metric);
      ys.min = b.min[s.frameA] * (1 - s.t) + b.min[s.frameB] * s.t;
      ys.max = b.max[s.frameA] * (1 - s.t) + b.max[s.frameB] * s.t;
    }
    let lo = Infinity, hi = -Infinity;
    for (let e = 0; e < nE; e++) {
      const v = this.interpValues[e * 4 + this.metric];
      if (Number.isFinite(v) && v > 0) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    ys.openMax = hi > ys.max;
    ys.openMin = lo < ys.min;
    const key = `${this.metric}|${ys.min.toFixed(1)}|${ys.max.toFixed(1)}` +
      `|${ys.openMin}|${ys.openMax}|${ys.transform}`;
    if (key !== this.yearScaleKey) {
      this.yearScaleKey = key;
      this.updateLegend();
    }
    return ys;
  }

  private setMode(mode: ViewMode): void {
    this.mode = mode;
    // 2.5D-Optionen (Höhe) gelten für 2.5D und Globus – auch der
    // Globus extrudiert entlang der Kugelradien
    document.getElementById("heightGroup")!.style.display =
      mode === "flat" ? "none" : "flex";
    document.getElementById("flatGroup")!.style.display =
      mode === "globe" ? "none" : "flex";
    // Geometrie-Toggle gilt jetzt überall – auch der Globus morpht
    // zwischen Kartogramm-Kugel und Original-Kugel (Taste G)
    this.resize();
    this.markDirty();
  }

  /** Umschalten Kartogramm <-> unverzerrte Original-Geografie. */
  private setGeoMode(on: boolean): void {
    if (this.geoMode === on) return;
    this.geoMode = on;
    this.geoBlendTarget = on ? 1 : 0;
    this.markDirty();
  }

  /** Flächen-Variante wechseln (Positionssatz morphen, URL aktuell
   *  halten). */
  private async setVariant(variant: VariantId): Promise<void> {
    if (variant === this.variant
        || !this.variantsAvailable.includes(variant)) return;
    let next = this.variantPositions.get(variant) ?? null;
    if (next === null) {
      try {
        next = await fetchVariantPositions(this.run, variant);
        this.variantPositions.set(variant, next);
      } catch (err) {
        console.error("[app] Variante nicht ladbar:", err);
        (document.getElementById("variantSelect") as HTMLSelectElement)
          .value = this.variant;
        return;
      }
    }
    this.morphFrom = this.art.positions;
    this.art.positions = next;
    this.variant = variant;
    this.variantBlend = 0;
    this.variantBlendTarget = 1;
    this.markDirty();
    this.updateAreaLabel();
    const p = new URLSearchParams(location.search);
    p.set("variant", variant);
    history.replaceState(null, "", `${location.pathname}?${p.toString()}`);
  }

  /** Flächengrundlage in Titel + Legende anzeigen. */
  private updateAreaLabel(): void {
    const label = VARIANT_LABELS[this.variant];
    const el = document.getElementById("areaLabel");
    if (el) el.textContent = label;
    const cap = document.getElementById("legendArea");
    if (cap) cap.textContent = `Fläche = ${label}`;
  }

  // ---------------------------------------------------------- Resize

  /** Zeitleiste auf Jahr setzen (Startposition aus URL). */
  seekYear(year: number): void {
    this.timeline.seekYear(year);
    this.markDirty();
  }

  resize(): void {
    // Während des Exports rendert der Canvas in fester Auflösung; ein
    // Fenster-Resize würde ihn sonst mitten im Export auf Fenstergröße
    // verkleinern (Bilder nur noch oben links, Rest vom Vorbild).
    // exportFrames ruft resize() im finally selbst auf.
    if (this.exporting) return;
    const ww = window.innerWidth;
    const wh = window.innerHeight;
    let w = ww, h = wh;
    const a = this.previewAspect;
    if (a !== null) {
      // Größtes Rechteck mit Seitenverhältnis a, zentriert (Letterbox)
      if (ww / wh > a) w = Math.round(wh * a);
      else h = Math.round(ww / a);
    }
    this.renderer.setSize(w, h);
    const style = this.renderer.domElement.style;
    style.position = a !== null ? "absolute" : "";
    style.left = a !== null ? `${Math.floor((ww - w) / 2)}px` : "";
    style.top = a !== null ? `${Math.floor((wh - h) / 2)}px` : "";
    for (const view of Object.values(this.views)) {
      view.resize(w, h);
    }
    this.views[this.mode].applyCamera();
  }

  /** Bildausschnitt-Vorschau: Canvas auf ein Seitenverhältnis
   *  beschränken, damit der Export genau das Gezeigte rendert. */
  setPreviewAspect(aspect: number | null): void {
    this.previewAspect = aspect;
    this.resize();
  }

  // ---------------------------------------------------------- Export

  /**
   * Rendert eine Jahresfolge als PNG-Einzelbilder in fester Auflösung
   * mit der aktuellen Ansicht und Kamera (Zoom, Perspektive). Die
   * Kameras behalten ihr vertikales Sichtfeld; bei gleichem Seiten-
   * verhältnis wie die Vorschau entspricht das Bild exakt der Anzeige.
   * write() erhält je Bild Dateiname + PNG; gibt cancelled() true
   * zurück, bricht der Export nach dem laufenden Bild ab.
   */
  /** Kurzbeschreibung der aktuellen Darstellung für Export-Namen
   *  (Ordner/ZIP eines Frame-Satzes): Lauf, Fläche, Farbe + Skala,
   *  Farbskala, Höhe + Skala + Normierung. Nur ASCII, z. B.
   *  merged_flaeche-bevoelkerung_farbe-prokopf-linear-jahr_waldturbo_hoehe-anteil-linear-jahr */
  exportDescriptor(): string {
    const metricKeys = ["bevoelkerung", "anteil", "energie", "prokopf"];
    const variantKeys: Record<VariantId, string> = {
      population: "bevoelkerung", energy: "energie", percapita: "prokopf",
    };
    const area = variantKeys[this.variant];
    // Höhen wirken nur in 2.5D und auf dem Globus
    const height = !this.heightEnabled || this.mode === "flat"
      ? "keine"
      : `${metricKeys[this.heightMetric]}-${this.heightTransform}-`
        + (this.heightNormalization === "global" ? "global" : "jahr");
    return [
      this.run,
      `flaeche-${area}`,
      `farbe-${metricKeys[this.metric]}-${this.colorTransform}-`
        + (this.colorNormalization === "global" ? "global" : "jahr"),
      currentColormapName(),
      `hoehe-${height}`,
    ].join("_");
  }

  async exportFrames(opts: {
    width: number; height: number;
    yearFrom: number; yearTo: number; framesPerYear: number;
    yearLabel: boolean;
    legend: boolean;
    worldChart: boolean;
    write: (name: string, png: Blob) => Promise<void>;
    /** optional: fertiges Bild (inkl. Overlays) z. B. für den Film */
    onFrame?: (canvas: HTMLCanvasElement) => Promise<void>;
    progress: (done: number, total: number) => void;
    cancelled: () => boolean;
  }): Promise<number> {
    const { width, height, yearFrom, yearTo, framesPerYear } = opts;
    const total = Math.round((yearTo - yearFrom) * framesPerYear) + 1;
    const digits = String(total - 1).length;
    const wasPlaying = this.timeline.state.playing;
    const prevRatio = this.renderer.getPixelRatio();
    const prevHovered = this.hovered;
    this.exporting = true;
    this.timeline.setPlaying(false);
    this.hovered = null;
    this.tooltip.style.display = "none";
    // Übergänge (Geo/Variante) auf ihr Ziel setzen, sonst würden die
    // ersten Bilder einen halben Morph zeigen
    this.geoBlend = this.geoBlendTarget;
    this.variantBlend = this.variantBlendTarget;

    const out = document.createElement("canvas");
    out.width = width;
    out.height = height;
    const ctx = out.getContext("2d")!;
    // Schrift für die Overlays sicher geladen (Canvas wartet nicht)
    await Promise.all(["400", "600", "700"].map((w) =>
      document.fonts.load(`${w} 32px "Jost Variable"`))).catch(() => {});
    const overlay = new FrameOverlay(ctx, width, height);
    let done = 0;
    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      const view = this.views[this.mode];
      view.resize(width, height);
      for (let i = 0; i < total && !opts.cancelled(); i++) {
        const year = Math.min(yearFrom + i / framesPerYear, yearTo);
        this.timeline.seekYear(year);
        this.markDirty();
        this.updateFrameIfNeeded();
        view.applyCamera();
        this.renderer.render(view.scene, view.camera);
        ctx.drawImage(this.renderer.domElement, 0, 0);
        if (opts.yearLabel) {
          overlay.drawYear(formatYear(year),
            !!opts.worldChart && this.wcSeries.length > 0);
        }
        if (opts.legend) overlay.drawLegend(this.legend.info);
        if (opts.worldChart && this.wcSeries.length > 0) {
          overlay.drawWorldChart({
            title: `${totalLabel()} · relativ zum Maximum`,
            years: this.wcYears,
            series: this.wcSeries,
            names: ["Bevölkerung", "Gesamtenergie", "Energie pro Kopf"],
            colors: App.WC_COLORS,
            values: this.worldTotalsText(year),
            year,
          });
        }
        if (opts.onFrame) await opts.onFrame(out);
        const png = await new Promise<Blob>((resolve, reject) =>
          out.toBlob((b) => b ? resolve(b) : reject(
            new Error("PNG-Kodierung fehlgeschlagen")), "image/png"));
        await opts.write(`frame_${String(i).padStart(digits, "0")}.png`,
          png);
        done = i + 1;
        opts.progress(done, total);
      }
    } finally {
      this.renderer.setPixelRatio(prevRatio);
      this.hovered = prevHovered;
      this.exporting = false;
      this.resize();
      this.markDirty();
      this.timeline.setPlaying(wasPlaying);
    }
    return done;
  }
}
