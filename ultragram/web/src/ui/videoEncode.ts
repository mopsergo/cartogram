/**
 * MP4-Film direkt im Browser: die Export-Bilder werden parallel zum
 * PNG-Schreiben per WebCodecs kodiert und mit Mediabunny in eine
 * MP4-Datei gepackt. 25 Bilder/s wie die bisherigen ffmpeg-Filme
 * (ein Export-Bild = ein Filmbild).
 *
 * Mediabunny statt eines einfachen Muxers, weil Firefox mit x264 und
 * B-Frames kodiert: die Pakete kommen dann nicht in Anzeigereihenfolge
 * aus dem Encoder. Ein Muxer, der das nicht berücksichtigt, verliert
 * Bilder und erzeugt Blockfehler (so geschehen mit mp4-muxer).
 *
 * Codec: H.264 (spielt überall), sonst VP9/AV1 im MP4 – je nachdem,
 * was der Browser kodieren kann. Ohne WebCodecs gibt create() null
 * zurück; der Export liefert dann nur die PNGs.
 */
import {
  BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_VERY_HIGH,
  getFirstEncodableVideoCodec, type VideoCodec,
} from "mediabunny";

export const VIDEO_FPS = 25;

export class Mp4Writer {
  private frames = 0;
  private output: Output<Mp4OutputFormat, BufferTarget> | null = null;
  private source: CanvasSource | null = null;

  private constructor(readonly codec: VideoCodec) {}

  /** Prüfen, ob der Browser kodieren kann; null = nicht möglich */
  static async create(width: number, height: number):
      Promise<Mp4Writer | null> {
    if (typeof VideoEncoder === "undefined") return null;
    const codec = await getFirstEncodableVideoCodec(["avc", "vp9", "av1"],
      { width, height, quality: QUALITY_VERY_HIGH, frameRate: VIDEO_FPS })
      .catch(() => null);
    return codec ? new Mp4Writer(codec) : null;
  }

  /** Aktuellen Inhalt der Canvas als nächstes Filmbild kodieren */
  async addFrame(canvas: HTMLCanvasElement): Promise<void> {
    if (!this.source) {
      // Quelle hängt an der Export-Canvas, die erst hier bekannt ist
      this.output = new Output({
        format: new Mp4OutputFormat({ fastStart: "in-memory" }),
        target: new BufferTarget(),
      });
      this.source = new CanvasSource(canvas, {
        codec: this.codec,
        quality: QUALITY_VERY_HIGH,
        keyFrameInterval: 2,
      });
      this.output.addVideoTrack(this.source, { frameRate: VIDEO_FPS });
      await this.output.start();
    }
    await this.source.add(this.frames / VIDEO_FPS, 1 / VIDEO_FPS);
    this.frames++;
  }

  get count(): number { return this.frames; }

  /** Kodierung abschließen; liefert die MP4-Datei */
  async finish(): Promise<Blob> {
    if (!this.output) throw new Error("Film ohne Bilder");
    await this.output.finalize();
    return new Blob([this.output.target.buffer!], { type: "video/mp4" });
  }

  /** Abbruch: Encoder freigeben, nichts schreiben */
  dispose(): void {
    if (this.output && this.output.state === "started") {
      void this.output.cancel();
    }
  }
}
