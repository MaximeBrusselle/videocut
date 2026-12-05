import { $ } from '../lib/dom';

const FRAMES = 14;

/** Draws evenly spaced frames of the clip behind the timeline track. */
export class Filmstrip {
  private canvas = $<HTMLCanvasElement>('film-canvas');
  private frames: ImageBitmap[] = [];
  private loadId = 0;

  constructor() {
    new ResizeObserver(() => this.draw()).observe(this.canvas);
  }

  /** Grabs frames from `src` with a hidden <video>, drawing as they arrive. */
  async load(src: string | null, duration: number): Promise<void> {
    const id = ++this.loadId;
    for (const frame of this.frames) frame.close();
    this.frames = [];
    this.draw();
    if (!src || duration <= 0) return;

    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.src = src;
    try {
      await once(video, 'loadeddata');
      for (let i = 0; i < FRAMES; i++) {
        if (id !== this.loadId) return;
        video.currentTime = Math.min(((i + 0.5) / FRAMES) * duration, Math.max(duration - 0.05, 0));
        await once(video, 'seeked');
        if (id !== this.loadId) return;
        this.frames.push(await createImageBitmap(video));
        this.draw();
      }
    } catch {
      // No thumbnails: the track keeps its plain background.
    } finally {
      video.removeAttribute('src');
      video.load();
    }
  }

  private draw(): void {
    const ratio = window.devicePixelRatio || 1;
    const cssWidth = this.canvas.clientWidth;
    const cssHeight = this.canvas.clientHeight;
    if (cssWidth === 0 || cssHeight === 0) return;
    this.canvas.width = Math.round(cssWidth * ratio);
    this.canvas.height = Math.round(cssHeight * ratio);
    const g = this.canvas.getContext('2d');
    if (!g) return;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, cssWidth, cssHeight);
    const gap = 2;
    const tile = (cssWidth - gap * (FRAMES - 1)) / FRAMES;
    this.frames.forEach((frame, i) => {
      // Cover-fit each frame into its tile.
      const scale = Math.max(tile / frame.width, cssHeight / frame.height);
      const sw = tile / scale;
      const sh = cssHeight / scale;
      g.drawImage(frame, (frame.width - sw) / 2, (frame.height - sh) / 2, sw, sh, i * (tile + gap), 0, tile, cssHeight);
    });
  }
}

function once(target: HTMLVideoElement, event: 'loadeddata' | 'seeked'): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      target.removeEventListener(event, done);
      target.removeEventListener('error', fail);
      resolve();
    };
    const fail = () => {
      target.removeEventListener(event, done);
      target.removeEventListener('error', fail);
      reject(new Error('video error'));
    };
    target.addEventListener(event, done);
    target.addEventListener('error', fail);
  });
}
