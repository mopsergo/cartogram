/**
 * Cinematic 2.5D Mode (Plan §7.3): identische XY-Positionen und
 * Dreiecksind wie Flat, Extrusion entlang Z, Seitenwände pro Region,
 * weiche Beleuchtung, begrenzte Höhe gegen visuelle Überdeckung.
 *
 * Höhe: log1p(Gesamtenergie)/log1p(globaler Referenz) × max_fraction
 * × Weltbreite (Plan §8; im Manifest dokumentiert).
 */
import * as THREE from "three";
import { Artifacts } from "../data/types";
import { FrameUpdate, PickResult, blendWithOriginal, buildRingSegments,
  expandToTriangles } from "./shared";

const SIDE_EPSILON = 2.5e-4; // Ring-Schrumpfung gegen koplanare Wände
/** Grenzlinien-Hebung über die Deckfläche: koplanare Linien z-fighten
 *  mit den Deckflächen (Tiegenauigkeit der Kamera ~600 m auf der
 *  Karte) und flackern beim Rotieren grau/schwarz (Benutzerbericht:
 *  Restliche-Welt-Flächen). Weltbreite × 5e-4 ≈ 12 Tiegenauig-
 *  keiten – entscheidend getrennt, mit 0.05 % der Weltbreite
 *  visuell nicht wahrnehmbar. */
const LINE_TOP_EPS = 5e-4;
/** Ghost-Ebene: über dem Boden (kein depthWrite), unter allem
 *  anderen – mit klarem Abstand zu beiden. Wert positiv; die
 *  Zeichnung nutzt -Weltbreite × GHOST_Z. */
const GHOST_Z = 8e-4;
/** Kamera-Neigung: Blickwinkel über dem Horizont (90° = senkrecht von
 *  oben). 50° = Polarwinkel 40° zur Senkrechten. Europa-Läufe: 60°. */
const TILT_ELEVATION_DEG = 50;
const TILT_ELEVATION_DEG_EUROPE = 60;
/** Bildbereich (NDC, −1…1), in den die Karte eingepasst wird: fast
 *  ganze Breite; unten Platz für Jahreszahl, Verlaufsdiagramm und
 *  Legende, oben nur ein schmaler Rand. */
const FIT_X = 0.98;
const FIT_TOP = 0.96;
const FIT_BOTTOM = -0.7;
/** Höhe (× Kartenbreite), bis zu der die Blöcke beim Einpassen
 *  berücksichtigt werden – hohe Einzelblöcke dürfen etwas überstehen */
const FIT_HEIGHT = 0.04;

export class ExtrudedCartogram {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private group = new THREE.Group();

  private art: Artifacts;
  private topMesh!: THREE.Mesh;
  private sidesMesh!: THREE.Mesh;
  private boundaryLines!: THREE.LineSegments;
  /** Original-Ländergrenzen auf dem Boden (Referenz, hellgrau) */
  private ghostLines!: THREE.LineSegments;
  private ghostWanted = true;
  private segments: ReturnType<typeof buildRingSegments>;
  private vertexXY: Float32Array;
  private expandedXY: Float32Array;
  private sidePositions: Float32Array;   // Segmente × 6 × 3
  private linePositions: Float32Array;   // Segmente × 2 × 3
  private ringCentroids: Float32Array;   // Ringe × 2
  private raycaster = new THREE.Raycaster();
  private mouse = new THREE.Vector2();
  private controls: OrbitLike;
  private worldWidth: number;
  private worldHeight: number;
  private centerX: number;
  private centerY: number;
  /** Konvexe Hülle der Original-Umrisse je Land (Kamera-Einpassung) */
  private entityHulls: [number, number][][] = [];
  /** Größte Blockhöhe je Land über alle Jahre (von der App), sonst null */
  private fitHeights: Float32Array | null = null;
  private aspect = 1;

  constructor(art: Artifacts, domElement: HTMLElement) {
    this.art = art;
    const nV = art.manifest.dimensions.num_vertices;
    const nT = art.manifest.dimensions.num_triangles;
    this.vertexXY = new Float32Array(nV * 2);
    this.expandedXY = new Float32Array(nT * 3 * 2);
    this.segments = buildRingSegments(art);
    this.sidePositions = new Float32Array(this.segments.length * 6 * 3);
    this.linePositions = new Float32Array(this.segments.length * 2 * 3);

    // Ring-Zentroide für die Epsilon-Schrumpfung
    this.ringCentroids = new Float32Array(art.rings.length * 2);
    art.rings.forEach((ring, r) => {
      let sx = 0, sy = 0;
      const ids = ring.vertexIds;
      for (let i = 0; i < ids.length; i++) {
        sx += art.positionsOriginal[ids[i] * 2];
        sy += art.positionsOriginal[ids[i] * 2 + 1];
      }
      this.ringCentroids[r * 2] = sx / ids.length;
      this.ringCentroids[r * 2 + 1] = sy / ids.length;
    });

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < nV; i++) {
      const x = art.positionsOriginal[i * 2];
      const y = art.positionsOriginal[i * 2 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    this.worldWidth = maxX - minX;
    this.worldHeight = maxY - minY;
    this.centerX = (minX + maxX) / 2;
    this.centerY = (minY + maxY) / 2;
    {
      // Umrisspunkte je Land sammeln, je Land die konvexe Hülle
      const nE = art.manifest.dimensions.num_entities;
      const per: number[][] = Array.from({ length: nE }, () => []);
      for (const ring of art.rings) {
        const dst = per[ring.entity];
        if (!dst) continue;
        for (const id of ring.vertexIds) {
          dst.push(art.positionsOriginal[id * 2],
            art.positionsOriginal[id * 2 + 1]);
        }
      }
      this.entityHulls = per.map((xy) =>
        xy.length ? convexHull(new Float32Array(xy)) : []);
    }

    this.scene.background = new THREE.Color(0x0d1117);
    this.scene.add(this.group);

    // Beleuchtung
    const dir = new THREE.DirectionalLight(0xffffff, 1.35);
    dir.position.set(0.35, -0.75, 1.0);
    this.scene.add(dir);
    const fill = new THREE.DirectionalLight(0x8fb7d6, 0.35);
    fill.position.set(-0.6, 0.4, 0.5);
    this.scene.add(fill);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.52));

    this.camera = new THREE.PerspectiveCamera(
      42, 1, 1e4, 1.2e8);
    this.camera.position.set(
      this.centerX, this.centerY - this.worldWidth * 0.72,
      this.worldWidth * 0.66);
    this.camera.lookAt(this.centerX, this.centerY, 0);

    this.controls = makeOrbitControls(
      this.camera, domElement, this.centerX, this.centerY, 78);
    this.fitCamera();

    this.buildMeshes();
  }

  private buildMeshes(): void {
    const art = this.art;
    const nT = art.manifest.dimensions.num_triangles;

    // Deckfläche (z = Höhe je Entität). MeshBasicMaterial: die
    // Farbskala bleibt ungefiltert sichtbar (wie in der Flachansicht);
    // die Plastizität liefern die schattierten Seitenwände.
    const topGeom = new THREE.BufferGeometry();
    topGeom.setAttribute("position",
      new THREE.BufferAttribute(new Float32Array(nT * 3 * 3), 3));
    topGeom.setAttribute("color",
      new THREE.BufferAttribute(new Float32Array(nT * 3 * 3), 3));
    this.topMesh = new THREE.Mesh(topGeom, new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide,
    }));
    this.group.add(this.topMesh);

    // Seitenwände: 2 Dreiecke je Ringsegment, Non-Indexed
    const sideGeom = new THREE.BufferGeometry();
    sideGeom.setAttribute("position", new THREE.BufferAttribute(
      new Float32Array(this.sidePositions.length), 3));
    sideGeom.setAttribute("color", new THREE.BufferAttribute(
      new Float32Array(this.segments.length * 6 * 3), 3));
    this.sidesMesh = new THREE.Mesh(sideGeom,
      new THREE.MeshLambertMaterial({
        vertexColors: true, side: THREE.DoubleSide }));
    this.group.add(this.sidesMesh);

    // Boden: dunkle Grundfläche unter der gesamten Kartenebene – die
    // Extrusionen stehen darauf und wirken massiv statt zu schweben
    // (Benutzeranforderung). Größe: volle Equal-Earth-Welt (inkl.
    // Ozean-Fließbereich), Farbe leicht über dem Hintergrund.
    // Regions-Läufe (manifest.region): Ausdehnung der Region plus
    // Rand wie das Solver-Gitter (domain_padding 0.3).
    const regionMargin = art.manifest.region
      ? 0.3 * Math.max(this.worldWidth, this.worldHeight) : 0;
    // Der Boden reicht weit über die Karte hinaus, damit bei geneigter
    // Kamera keine leeren (schwarzen) Bildbereiche neben ihm bleiben.
    void regionMargin;
    const halfW = 6 * Math.max(this.worldWidth, this.worldHeight);
    const halfH = halfW;
    // Boden ohne depthWrite und zuerst gezeichnet: Er liegt unter
    // allem und kann nichts verdecken – so kann er mit keiner
    // Fläche z-fighten (die Deckflächen der Höhe-0-Regionen liegen
    // nur ~3000 m über ihm, das ist nahe der Tiegenauigkeit).
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(halfW * 2, halfH * 2),
      new THREE.MeshBasicMaterial({
        color: 0x141c28, depthWrite: false }));
    floor.position.set(this.centerX, this.centerY,
                        -this.worldWidth * 2e-4);
    floor.renderOrder = -1;
    this.scene.add(floor);

    // Ghost: Original-Ländergrenzen auf dem dunklen Boden in hellem
    // Grau – zeigt hinter/zwischen den Extrusionsblöcken, wo die
    // Länder unverzerrt liegen (Benutzeranforderung, wie im
    // Flach-Modus). knapp über der Bodenfläche, unter den Blöcken.
    const ghostPos = new Float32Array(this.segments.length * 6);
    let gw = 0;
    const gz = -this.worldWidth * GHOST_Z;
    for (const seg of this.segments) {
      ghostPos[gw++] = art.positionsOriginal[seg.v0 * 2];
      ghostPos[gw++] = art.positionsOriginal[seg.v0 * 2 + 1];
      ghostPos[gw++] = gz;
      ghostPos[gw++] = art.positionsOriginal[seg.v1 * 2];
      ghostPos[gw++] = art.positionsOriginal[seg.v1 * 2 + 1];
      ghostPos[gw++] = gz;
    }
    const ghostGeom = new THREE.BufferGeometry();
    ghostGeom.setAttribute("position",
      new THREE.BufferAttribute(ghostPos, 3));
    this.ghostLines = new THREE.LineSegments(ghostGeom,
      new THREE.LineBasicMaterial({
        color: 0x8b98a9, transparent: true, opacity: 0.42 }));
    this.scene.add(this.ghostLines);

    // Grenzlinien auf der Deckfläche
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute("position", new THREE.BufferAttribute(
      new Float32Array(this.linePositions.length), 3));
    this.boundaryLines = new THREE.LineSegments(lineGeom,
      new THREE.LineBasicMaterial({
        color: 0x0b0f16, transparent: true, opacity: 0.5 }));
    this.group.add(this.boundaryLines);
  }

  /** Original-Grenzen im Hintergrund ein-/ausblenden. In der
   *  Original-Ansicht (Taste G) blendet sich die Ebene automatisch
   *  aus – die Grenzen wären deckungsgleich mit den Blöcken. */
  setGhostVisible(visible: boolean): void {
    this.ghostWanted = visible;
    this.ghostLines.visible = visible;
  }

  updateFrame(update: FrameUpdate): void {
    const art = this.art;
    const nT = art.manifest.dimensions.num_triangles;
    // Ghost in der Original-Ansicht ausblenden (Grenzen deckungsgleich)
    this.ghostLines.visible = this.ghostWanted
      && (update.geoBlend ?? 0) < 0.999;
    this.vertexXY.set(update.vertexXY);
    blendWithOriginal(art, this.vertexXY, update.geoBlend ?? 0);
    expandToTriangles(this.vertexXY, art.expandMap, this.expandedXY);

    const heights = update.heights ??
      new Float32Array(art.manifest.dimensions.num_entities);

    // Deckfläche: XY + Z je Entitätshöhe
    const posAttr = this.topMesh.geometry.attributes
      .position as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const colorAttr = this.topMesh.geometry.attributes
      .color as THREE.BufferAttribute;
    const colors = colorAttr.array as Float32Array;
    for (let t = 0; t < nT; t++) {
      const e = art.triangleEntity[t];
      const h = heights[e];
      const r = update.entityColors[e * 3];
      const g = update.entityColors[e * 3 + 1];
      const b = update.entityColors[e * 3 + 2];
      for (let k = 0; k < 3; k++) {
        const s = (t * 3 + k);
        pos[s * 3] = this.expandedXY[s * 2];
        pos[s * 3 + 1] = this.expandedXY[s * 2 + 1];
        pos[s * 3 + 2] = h;
        colors[s * 3] = r;
        colors[s * 3 + 1] = g;
        colors[s * 3 + 2] = b;
      }
    }
    posAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;

    // Seitenwände + Grenzlinien: Ringe mit Epsilon-Schrumpfung Richtung
    // Ringzentroid (verhindert koplanare Wände gleicher Nachbarn)
    const sidePos = (this.sidesMesh.geometry.attributes
      .position as THREE.BufferAttribute).array as Float32Array;
    const sideCol = (this.sidesMesh.geometry.attributes
      .color as THREE.BufferAttribute).array as Float32Array;
    const linePos = (this.boundaryLines.geometry.attributes
      .position as THREE.BufferAttribute).array as Float32Array;
    const eps = this.worldWidth * SIDE_EPSILON;

    let sp = 0, lp = 0;
    this.art.rings.forEach((ring, r) => {
      const cx = this.ringCentroids[r * 2];
      const cy = this.ringCentroids[r * 2 + 1];
      const e = ring.entity;
      const h = heights[e];
      const ids = ring.vertexIds;
      for (let i = 0; i < ids.length; i++) {
        const v0 = ids[i], v1 = ids[(i + 1) % ids.length];
        let x0 = this.vertexXY[v0 * 2], y0 = this.vertexXY[v0 * 2 + 1];
        let x1 = this.vertexXY[v1 * 2], y1 = this.vertexXY[v1 * 2 + 1];
        // Schrumpfung
        let dx = cx - x0, dy = cy - y0;
        let len = Math.hypot(dx, dy) || 1;
        x0 += (dx / len) * eps; y0 += (dy / len) * eps;
        dx = cx - x1; dy = cy - y1;
        len = Math.hypot(dx, dy) || 1;
        x1 += (dx / len) * eps; y1 += (dy / len) * eps;

        // Seitenwand: (b0, b1, t1) + (b0, t1, t0) – Blockfarbe =
        // Deckflächenfarbe (keine Abdunkelung; die räumliche Wirkung
        // liefert die Perspektive)
        const rC = update.entityColors[e * 3];
        const gC = update.entityColors[e * 3 + 1];
        const bC = update.entityColors[e * 3 + 2];
        sidePos[sp] = x0; sidePos[sp + 1] = y0; sidePos[sp + 2] = 0;
        sidePos[sp + 3] = x1; sidePos[sp + 4] = y1; sidePos[sp + 5] = 0;
        sidePos[sp + 6] = x1; sidePos[sp + 7] = y1; sidePos[sp + 8] = h;
        sidePos[sp + 9] = x0; sidePos[sp + 10] = y0; sidePos[sp + 11] = 0;
        sidePos[sp + 12] = x1; sidePos[sp + 13] = y1; sidePos[sp + 14] = h;
        sidePos[sp + 15] = x0; sidePos[sp + 16] = y0; sidePos[sp + 17] = h;
        for (let k = 0; k < 6; k++) {
          sideCol[sp + k * 3] = rC;
          sideCol[sp + k * 3 + 1] = gC;
          sideCol[sp + k * 3 + 2] = bC;
        }
        sp += 18;

        linePos[lp] = x0; linePos[lp + 1] = y0;
        linePos[lp + 2] = h + this.worldWidth * LINE_TOP_EPS;
        linePos[lp + 3] = x1; linePos[lp + 4] = y1;
        linePos[lp + 5] = h + this.worldWidth * LINE_TOP_EPS;
        lp += 6;
      }
    });
    (this.sidesMesh.geometry.attributes.position as THREE.BufferAttribute)
      .needsUpdate = true;
    (this.sidesMesh.geometry.attributes.color as THREE.BufferAttribute)
      .needsUpdate = true;
    (this.boundaryLines.geometry.attributes.position as THREE.BufferAttribute)
      .needsUpdate = true;
    this.topMesh.geometry.computeBoundingSphere();
    this.sidesMesh.geometry.computeBoundingSphere();
  }

  applyCamera(): void {
    this.controls.update();
  }

  resize(width: number, height: number): void {
    this.aspect = width / Math.max(height, 1);
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
    // Solange niemand die Kamera bewegt hat, passt sie sich jedem
    // Seitenverhältnis neu an (auch dem Export-Format)
    if (!this.controls.userMoved) this.fitCamera();
  }

  /** Größte Blockhöhe je Land setzen und (ohne Nutzer-Kamera) neu einpassen */
  setFitHeights(h: Float32Array): void {
    this.fitHeights = h;
    if (!this.controls.userMoved) this.fitCamera();
  }

  resetCamera(): void {
    this.fitCamera();
  }

  /**
   * Kamera mit fester Neigung (TILT_ELEVATION_DEG) von Süden auf die
   * Karte richten und Abstand + Zielpunkt so wählen, dass die Karte
   * (Bounding-Box, inkl. FIT_HEIGHT) das Bild möglichst ganz füllt.
   */
  private fitCamera(): void {
    const tilt = (this.art.manifest.region?.id ?? "").startsWith("europe")
      ? TILT_ELEVATION_DEG_EUROPE : TILT_ELEVATION_DEG;
    const phi = (90 - tilt) * Math.PI / 180;
    const W = this.worldWidth;
    const zt = FIT_HEIGHT * W;
    // Konvexe Hülle der echten Umrisse statt Bounding-Box: die Ecken
    // der Box (v. a. die vorderen, südlichen) liegen im Meer und würden
    // die Karte in der Perspektive unnötig schmal machen. Die Zentral-
    // projektion bildet Geraden der Kartenebene auf Geraden ab, also
    // genügen die Hüllpunkte. Ränder: Hawaii links, Fidschi rechts.
    // Blöcke werden mit ihrer tatsächlich größten Höhe berücksichtigt.
    // Je Land: Hülle am Boden und auf seiner größten Blockhöhe (ohne
    // Höhenangabe der App pauschal FIT_HEIGHT)
    const pts: THREE.Vector3[] = [];
    this.entityHulls.forEach((hull, e) => {
      const h = this.fitHeights ? this.fitHeights[e] ?? 0 : zt;
      for (const [x, y] of hull) {
        pts.push(new THREE.Vector3(x, y, 0));
        if (h > 0) pts.push(new THREE.Vector3(x, y, h));
      }
    });
    const cam = this.camera;
    cam.aspect = this.aspect;
    cam.updateProjectionMatrix();
    const v = new THREE.Vector3();
    let tx = this.centerX;
    const place = (ty: number, r: number) => {
      cam.position.set(tx,
        ty - r * Math.sin(phi), r * Math.cos(phi));
      cam.lookAt(tx, ty, 0);
      cam.updateMatrixWorld(true);
    };
    /** Ausdehnung der projizierten Hülle: Verhältnis zum erlaubten
     *  Bereich (≤ 1 = passt), vertikale und horizontale Mitte (NDC) */
    const extent = (): [number, number, number] => {
      let le = Infinity, ri = -Infinity, lo = Infinity, hi = -Infinity;
      for (const p of pts) {
        v.copy(p).applyMatrix4(cam.matrixWorldInverse);
        if (v.z > -cam.near) return [Infinity, 0, 0];   // hinter der Kamera
        v.copy(p).project(cam);
        le = Math.min(le, v.x);
        ri = Math.max(ri, v.x);
        lo = Math.min(lo, v.y);
        hi = Math.max(hi, v.y);
      }
      return [Math.max((ri - le) / 2 / FIT_X,
                       (hi - lo) / 2 / ((FIT_TOP - FIT_BOTTOM) / 2)),
              (hi + lo) / 2, (ri + le) / 2];
    };
    let ty = this.centerY;
    let r = 1.5 * W;
    for (let iter = 0; iter < 8; iter++) {
      // kleinster Abstand, bei dem die (zentrierte) Box ins Bild passt
      let a = 0.05 * W, b = 20 * W;
      for (let k = 0; k < 40; k++) {
        const m = (a + b) / 2;
        place(ty, m);
        const [e] = extent();
        if (e <= 1) b = m; else a = m;
      }
      r = b;
      // zentrieren: Zielpunkt entlang der Bodenachsen schieben
      place(ty, r);
      const [, mid, midX] = extent();
      const dist = r;   // Abstand Kamera–Ziel
      const halfView = dist * Math.tan(cam.fov * Math.PI / 360);
      ty += (mid - (FIT_TOP + FIT_BOTTOM) / 2) * halfView / Math.cos(phi);
      tx += midX * halfView * cam.aspect;
    }
    place(ty, r);
    // Fernebene mit dem Abstand mitführen (Welt: r ≈ 1,5 × Kartenbreite)
    cam.far = Math.max(1.2e8, 4 * r);
    cam.updateProjectionMatrix();
    this.controls.setTarget(tx, ty, 0);
    this.controls.userMoved = false;
    this.controls.update();
  }

  pick(clientX: number, clientY: number, width: number,
       height: number): PickResult | null {
    this.mouse.x = (clientX / width) * 2 - 1;
    this.mouse.y = -(clientY / height) * 2 + 1;
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const hits = this.raycaster.intersectObject(this.topMesh, false);
    if (hits.length === 0) return null;
    const t = hits[0].faceIndex!;
    return { entity: this.art.triangleEntity[t], triangle: t };
  }
}

/** Minimale Orbit-Steuerung (Drag = Rotation, Rad = Zoom, Shift-Drag = Pan). */
export interface OrbitLike {
  /** true, sobald die Kamera per Maus/Rad bewegt wurde */
  userMoved: boolean;
  update(): void;
  setTarget(x: number, y: number, z: number): void;
  dispose(): void;
}

function makeOrbitControls(camera: THREE.PerspectiveCamera,
                           dom: HTMLElement, cx: number, cy: number,
                           maxPolarDeg: number): OrbitLike {
  // Lokale Implementierung (kein Beispiel-Import nötig)
  const spherical = { theta: -Math.PI / 2, phi: 0.92, radius: 0 };
  const target = new THREE.Vector3(cx, cy, 0);
  const maxPolar = maxPolarDeg * Math.PI / 180;

  function syncFromCamera() {
    const off = camera.position.clone().sub(target);
    spherical.radius = off.length();
    spherical.theta = Math.atan2(off.x, off.y);
    spherical.phi = Math.acos(Math.min(Math.max(
      off.z / (spherical.radius || 1), -1), 1));
  }
  syncFromCamera();

  function applyToCamera() {
    const phi = Math.min(Math.max(spherical.phi, 0.12), maxPolar);
    const r = spherical.radius;
    camera.position.set(
      target.x + r * Math.sin(phi) * Math.sin(spherical.theta),
      target.y + r * Math.sin(phi) * Math.cos(spherical.theta),
      target.z + r * Math.cos(phi));
    camera.lookAt(target);
  }

  let rotating = false, panning = false;
  let lastX = 0, lastY = 0;

  dom.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    rotating = !e.shiftKey;
    panning = e.shiftKey;
    self.userMoved = true;
    lastX = e.clientX;
    lastY = e.clientY;
    dom.setPointerCapture(e.pointerId);
  });
  dom.addEventListener("pointermove", (e) => {
    if (!rotating && !panning) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (rotating) {
      spherical.theta -= dx * 0.005;
      spherical.phi -= dy * 0.005;
    } else if (panning) {
      const scale = spherical.radius * 0.0012;
      const right = new THREE.Vector3().crossVectors(
        camera.up, camera.getWorldDirection(new THREE.Vector3())).normalize();
      const up = new THREE.Vector3().crossVectors(
        camera.getWorldDirection(new THREE.Vector3()), right).normalize();
      target.addScaledVector(right, -dx * scale);
      target.addScaledVector(up, dy * scale);
    }
  });
  dom.addEventListener("pointerup", () => { rotating = false; panning = false; });
  dom.addEventListener("wheel", (e) => {
    e.preventDefault();
    self.userMoved = true;
    spherical.radius *= Math.exp(e.deltaY * 0.0011);
    spherical.radius = Math.min(Math.max(spherical.radius, 5e5), 8e7);
  }, { passive: false });

  const self: OrbitLike = {
    userMoved: false,
    update: applyToCamera,
    setTarget(x: number, y: number, z: number) {
      target.set(x, y, z);
      syncFromCamera();
    },
    dispose() { /* Listener leben mit dem DOM-Element */ },
  };
  return self;
}

/** Konvexe Hülle (Andrew's Monotone Chain) von xy-Paaren */
function convexHull(xy: Float32Array): [number, number][] {
  const n = xy.length / 2;
  const idx = Array.from({ length: n }, (_, i) => i);
  idx.sort((a, b) => xy[a * 2] - xy[b * 2] || xy[a * 2 + 1] - xy[b * 2 + 1]);
  const cross = (o: number, a: number, b: number) =>
    (xy[a * 2] - xy[o * 2]) * (xy[b * 2 + 1] - xy[o * 2 + 1]) -
    (xy[a * 2 + 1] - xy[o * 2 + 1]) * (xy[b * 2] - xy[o * 2]);
  const lower: number[] = [], upper: number[] = [];
  for (const i of idx) {
    while (lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop();
    lower.push(i);
  }
  for (let k = idx.length - 1; k >= 0; k--) {
    const i = idx[k];
    while (upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop();
    upper.push(i);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  return hull.map((i) => [xy[i * 2], xy[i * 2 + 1]]);
}
