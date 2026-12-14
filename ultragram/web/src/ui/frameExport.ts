/**
 * PNG-Einzelbildexport für Animationen (16:9).
 *
 * Die 16:9-Vorschau beschränkt die Canvas auf den Exportausschnitt;
 * Zoom und Perspektive werden dort eingestellt und unverändert in
 * der gewählten Auflösung gerendert. Ziel ist ein vom Nutzer gewählter
 * Ordner (File System Access API, Chromium); ohne diese API sammelt
 * der Export die Bilder im Speicher und bietet sie danach als ZIP zum
 * Herunterladen an (ab ZIP_PART_LIMIT in mehreren Teilen).
 *
 * Jeder Frame-Satz bekommt einen sprechenden Namen aus der aktuellen
 * Darstellung (App.exportDescriptor: Lauf, Fläche, Farbvariable,
 * Farbskala, Höhenvariable) plus Jahre und Auflösung. Er benennt das
 * ZIP und den Unterordner, in dem die frame_NNNN.png liegen (im ZIP
 * bzw. im gewählten Ordner) – Sätze überschreiben sich nicht.
 *
 * Zusätzlich entsteht im Browser ein MP4-Film (25 Bilder/s, siehe
 * videoEncode.ts) mit demselben Namen. Er liegt neben den Bildern im
 * Ordner bzw. im ZIP und wird außerdem einzeln zum Download angeboten.
 */
import type { App } from "../app";
import { ZipBuilder, ZIP_PART_LIMIT } from "./zip";
import { Mp4Writer } from "./videoEncode";

const ASPECT = 16 / 9;
/** Einträge je ZIP (Zähler im Archivende sind 16 Bit) */
const ZIP_MAX_ENTRIES = 65000;

type DirHandle = {
  getDirectoryHandle(name: string, opts: { create: boolean }):
    Promise<DirHandle>;
  getFileHandle(name: string, opts: { create: boolean }): Promise<{
    createWritable(): Promise<{
      write(data: Blob): Promise<void>;
      close(): Promise<void>;
    }>;
  }>;
};
type DirPicker = (opts?: { mode?: "readwrite"; id?: string }) =>
  Promise<DirHandle>;

export function wireFrameExport(app: App, yearMin: number,
                                yearMax: number): void {
  const preview = document.getElementById("exportPreview") as
    HTMLInputElement;
  const resSelect = document.getElementById("exportRes") as
    HTMLSelectElement;
  const fromInput = document.getElementById("exportFrom") as
    HTMLInputElement;
  const toInput = document.getElementById("exportTo") as HTMLInputElement;
  const fpyInput = document.getElementById("exportFpy") as HTMLInputElement;
  const labelToggle = document.getElementById("exportYearLabel") as
    HTMLInputElement;
  const legendToggle = document.getElementById("exportLegend") as
    HTMLInputElement;
  const chartToggle = document.getElementById("exportWorldChart") as
    HTMLInputElement;
  const button = document.getElementById("exportBtn") as HTMLButtonElement;
  const status = document.getElementById("exportStatus")!;
  const downloads = document.getElementById("exportDownloads")!;
  let downloadUrls: string[] = [];

  const clearDownloads = () => {
    for (const url of downloadUrls) URL.revokeObjectURL(url);
    downloadUrls = [];
    downloads.replaceChildren();
  };
  const offerDownload = (blob: Blob, name: string, what: string) => {
    const url = URL.createObjectURL(blob);
    downloadUrls.push(url);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.className = "export-download";
    a.textContent = `${name} herunterladen (${what}, `
      + `${(blob.size / 1024 ** 2).toFixed(blob.size < 1024 ** 2 * 10 ? 1 : 0)} MB)`;
    downloads.append(a);
  };

  fromInput.min = toInput.min = String(yearMin);
  fromInput.max = toInput.max = String(yearMax);
  fromInput.value = String(yearMin);
  toInput.value = String(yearMax);

  const updateSummary = () => {
    const from = Number(fromInput.value), to = Number(toInput.value);
    const fpy = Number(fpyInput.value);
    if (!(to >= from) || !(fpy >= 1)) {
      status.textContent = "Ungültiger Bereich";
      return;
    }
    const n = Math.round((to - from) * fpy) + 1;
    status.textContent = `${n} Bilder · Film bei 25 fps ${(n / 25).toFixed(1)} s`;
  };
  for (const el of [fromInput, toInput, fpyInput]) {
    el.addEventListener("input", updateSummary);
  }
  updateSummary();

  preview.addEventListener("change", () => {
    app.setPreviewAspect(preview.checked ? ASPECT : null);
  });

  let running = false;
  let cancel = false;

  button.addEventListener("click", async () => {
    if (running) {
      cancel = true;
      button.textContent = "Wird abgebrochen …";
      return;
    }
    const yearFrom = Math.max(yearMin, Math.min(yearMax,
      Math.round(Number(fromInput.value))));
    const yearTo = Math.max(yearFrom, Math.min(yearMax,
      Math.round(Number(toInput.value))));
    const framesPerYear = Math.max(1, Math.round(Number(fpyInput.value)));
    const [width, height] = resSelect.value.split("x").map(Number);
    // Name des Frame-Satzes (Ordner bzw. ZIP), festgehalten beim Start
    const setName = `${app.exportDescriptor()}_${yearFrom}-${yearTo}`
      + `_${width}x${height}`;

    // Ziel wählen, bevor gerendert wird (Benutzergeste nötig)
    let write: (name: string, png: Blob) => Promise<void>;
    let writeMovie: (name: string, mp4: Blob) => Promise<void>;
    let finishZip: (() => void) | null = null;
    const picker = (window as unknown as { showDirectoryPicker?: DirPicker })
      .showDirectoryPicker;
    if (picker) {
      let dir: DirHandle;
      try {
        dir = await picker({ mode: "readwrite", id: "cartogram-frames" });
      } catch {
        return;   // Auswahl abgebrochen
      }
      const sub = await dir.getDirectoryHandle(setName, { create: true });
      writeMovie = async (name, mp4) => {
        const file = await sub.getFileHandle(name, { create: true });
        const w = await file.createWritable();
        await w.write(mp4);
        await w.close();
      };
      write = async (name, png) => {
        const file = await sub.getFileHandle(name, { create: true });
        const w = await file.createWritable();
        await w.write(png);
        await w.close();
      };
    } else {
      // Bilder sammeln, am Ende als ZIP anbieten (ein Download statt
      // Hunderter Einzel-Downloads)
      clearDownloads();
      const done: { blob: Blob; frames: number; movie: boolean }[] = [];
      let movieInZip = false;
      let zip = new ZipBuilder();
      const closePart = () => {
        if (zip.count > 0) {
          done.push({ blob: zip.finish(),
            frames: zip.count - (movieInZip ? 1 : 0), movie: movieInZip });
        }
        movieInZip = false;
        zip = new ZipBuilder();
      };
      write = async (name, png) => {
        if (zip.count >= ZIP_MAX_ENTRIES
            || zip.size + png.size > ZIP_PART_LIMIT) closePart();
        await zip.add(`${setName}/${name}`, png);
      };
      writeMovie = async (name, mp4) => {
        if (zip.size + mp4.size > ZIP_PART_LIMIT) closePart();
        await zip.add(`${setName}/${name}`, mp4);
        movieInZip = true;
      };
      finishZip = () => {
        closePart();
        done.forEach((d, i) => offerDownload(d.blob,
          done.length > 1 ? `${setName}_teil${i + 1}.zip` : `${setName}.zip`,
          `${d.frames} Bilder${d.movie ? " + Film" : ""}`));
      };
    }

    running = true;
    cancel = false;
    button.textContent = "Abbrechen";
    const started = performance.now();
    const movieName = `${setName}.mp4`;
    const movie = await Mp4Writer.create(width, height);
    if (!movie) console.warn("[export] kein Video-Encoder – nur PNGs");
    try {
      const done = await app.exportFrames({
        onFrame: movie ? (c) => movie.addFrame(c) : undefined,
        width, height, yearFrom, yearTo, framesPerYear,
        yearLabel: labelToggle.checked,
        legend: legendToggle.checked,
        worldChart: chartToggle.checked,
        write,
        progress: (d, total) => {
          status.textContent = `Bild ${d} / ${total}`;
        },
        cancelled: () => cancel,
      });
      // Film abschließen (auch bei Abbruch: enthält die fertigen Bilder)
      let movieNote = movie ? "" : " (kein Film: Browser ohne Video-Encoder)";
      if (movie && movie.count > 0) {
        status.textContent = "Film wird abgeschlossen …";
        const mp4 = await movie.finish();
        await writeMovie(movieName, mp4);
        if (finishZip) {
          offerDownload(mp4, movieName,
            `Film ${(movie.count / 25).toFixed(1)} s`);
        }
        movieNote = ` + Film (${(movie.count / 25).toFixed(1)} s)`;
      }
      const secs = ((performance.now() - started) / 1000).toFixed(0);
      status.textContent = (cancel
        ? `Abgebrochen nach ${done} Bildern`
        : `Fertig: ${done} Bilder in ${secs} s`) + movieNote;
      if (finishZip) {
        status.textContent += " – ZIP bereit:";
        finishZip();
      } else {
        status.textContent += ` → Ordner ${setName}`;
      }
    } catch (err) {
      console.error("[export]", err);
      status.textContent = `Fehler: ${String(err)}`;
      // bereits gerenderte Bilder nicht verwerfen
      finishZip?.();
      movie?.dispose();
    } finally {
      running = false;
      button.textContent = "PNG-Frames + Film exportieren";
    }
  });
}
