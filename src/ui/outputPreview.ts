import { $ } from '../lib/dom';
import { cropWidth } from '../lib/geometry';
import type { VideoInfo } from '../lib/types';

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number;
};

/** Mirrors the preview video into a frame shaped like the export (cropped to 9:16 or the original). */
export class OutputPreview {
  private video = $<HTMLVideoElement>('video') as FrameVideo;
  private pane = $('output-pane');
  private frame = $('output-frame');
  private canvas = $<HTMLCanvasElement>('output-canvas');
  private info: VideoInfo | null = null;
  private cropX = 0;
  private cropEnabled = false;

  constructor() {
    new ResizeObserver(() => this.draw()).observe(this.frame);
    for (const event of ['loadeddata', 'seeked', 'timeupdate'] as const) {
      this.video.addEventListener(event, () => this.draw());
    }
    if (this.video.requestVideoFrameCallback) {
      const onFrame = () => {
        this.draw();
        this.video.requestVideoFrameCallback?.(onFrame);
      };
      this.video.requestVideoFrameCallback(onFrame);
    } else {
      const loop = () => {
        if (this.video.paused) return;
        this.draw();
        requestAnimationFrame(loop);
      };
      this.video.addEventListener('play', loop);
    }
  }

  update(info: VideoInfo | null, cropX: number, cropEnabled: boolean): void {
    const shapeChanged = info !== this.info || cropEnabled !== this.cropEnabled;
    this.info = info;
    this.cropX = cropX;
    this.cropEnabled = cropEnabled;
    this.pane.hidden = info === null;
    if (shapeChanged && info) {
      this.frame.style.setProperty('--ar', String(cropEnabled ? cropWidth(info.height) / info.height : info.width / info.height));
    }
    this.draw();
  }

  private draw(): void {
    const info = this.info;
    if (!info || this.video.readyState < 2 || this.video.videoWidth === 0) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(this.canvas.clientWidth * ratio);
    const height = Math.round(this.canvas.clientHeight * ratio);
    if (width === 0 || height === 0) return;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const g = this.canvas.getContext('2d');
    if (!g) return;
    // The preview may be a smaller proxy; map source pixels onto it.
    const scale = this.video.videoWidth / info.width;
    const sx = this.cropEnabled ? this.cropX * scale : 0;
    const sw = this.cropEnabled ? cropWidth(info.height) * scale : this.video.videoWidth;
    g.drawImage(this.video, sx, 0, sw, this.video.videoHeight, 0, 0, width, height);
  }
}
