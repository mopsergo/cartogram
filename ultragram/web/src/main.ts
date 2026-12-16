/** Einstiegspunkt: Artefakte laden, App starten, Fehler anzeigen.
 *
 * URL-Parameter: ?run=<RunId, siehe data/artifacts.ts>&variant=population|energy|percapita
 * &year=<Jahr im Bereich des Laufs> – Lauf/Variante bestimmen den geladenen Export,
 * year setzt die Startposition der Zeitleiste.
 */
// Schrift Jost (variabel, lokal gebündelt – keine Anfrage an Google)
import "@fontsource-variable/jost";
import { loadArtifacts } from "./data/artifacts";
import { App } from "./app";
import { wireFrameExport } from "./ui/frameExport";

async function main(): Promise<void> {
  const status = document.createElement("div");
  status.id = "bootStatus";
  status.style.cssText =
    "position:absolute; inset:0; display:flex; align-items:center;" +
    "justify-content:center; color:#8b98a9; font-size:15px;" +
    "z-index:5; pointer-events:none;";
  status.textContent = "Lade Cartogramm-Artefakte …";
  document.getElementById("app")!.appendChild(status);

  try {
    const loaded = await loadArtifacts();
    console.log("[app] Artefakte geladen, starte App …");
    status.remove();
    const app = new App(loaded, document.getElementById("app")!);
    (window as unknown as { __app: App }).__app = app;
    const [yearMin, yearMax] = loaded.art.manifest.years.data_range;
    wireFrameExport(app, yearMin, yearMax);
    // Startjahr aus URL (z.B. nach Laufwechsel beibehalten)
    const year = Number(new URLSearchParams(location.search).get("year"));
    if (Number.isFinite(year) && year >= yearMin && year <= yearMax) {
      app.seekYear(year);
    }
    console.log("[app] App bereit");
  } catch (err) {
    status.style.color = "#ff8fa3";
    status.style.whiteSpace = "pre-wrap";
    status.textContent =
      "Fehler beim Laden der Artefakte:\n" + String(err) +
      "\n\nBitte zuerst die Pipeline ausführen:\n" +
      "  cd cartogram-pipeline && PYTHONPATH=src python3 -m worldcarto.cli export";
    console.error(err);
  }
}

void main();
