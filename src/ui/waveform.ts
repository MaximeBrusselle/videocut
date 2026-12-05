import { fileUrl } from '../lib/backend';
import { $ } from '../lib/dom';
import { formatMmSs } from '../lib/time';
import { clampSongStart, computePeaks, songTimeAt } from '../lib/waveform';

const BUCKETS = 4000;
const BAR_STEP = 4; // CSS px from one bar to the next
const BAR_WIDTH = 2.5;

/**
 * The song lane under the filmstrip. It uses the clip's time scale, so a beat sits under the frame it
 * plays with. The window over the in/out range stays put; dragging moves the song underneath it.
 */
export class Waveform {
  private lane = $('lane');
  private canvas = $<HTMLCanvasElement>('wave-canvas');
  private win = $('wave-window');
  private fadeLeft = $('lane-fade-left');
  private fadeRight = $('lane-fade-right');
  private peaks: number[] | null = null;
  private loadId = 0;
  private clipDuration = 0;
  private inPoint = 0;
  private outPoint = 0;
  private songDuration = 0;
  private songStart = 0;
  private drag: { x: number; start: number; width: number } | null = null;

  /** Called with the new song start (seconds) while dragging or using the arrow keys. */
  onStart: (seconds: number) => void = () => {};

  constructor() {
    new ResizeObserver(() => this.draw()).observe(this.lane);
    this.lane.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.lane.focus();
      this.lane.setPointerCapture(event.pointerId);
      this.drag = { x: event.clientX, start: this.songStart, width: this.lane.getBoundingClientRect().width };
      this.lane.classList.add('dragging');
    });
    this.lane.addEventListener('pointermove', (event) => {
      if (!this.drag || !this.lane.hasPointerCapture(event.pointerId)) return;
      const seconds = ((event.clientX - this.drag.x) / this.drag.width) * this.scale;
      this.onStart(this.clamp(this.drag.start - seconds));
    });
    const release = () => {
      this.drag = null;
      this.lane.classList.remove('dragging');
    };
    this.lane.addEventListener('pointerup', release);
    this.lane.addEventListener('pointercancel', release);
    this.lane.addEventListener('keydown', (event) => {
      const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      if (!direction) return;
      // Keep the window-level shortcuts (frame stepping) out of this.
      event.preventDefault();
      event.stopPropagation();
      // Moving the song right plays an earlier part of it, like dragging it right.
      this.onStart(this.clamp(this.songStart - direction * (event.shiftKey ? 5 : 1)));
    });
  }

  /** Seconds across the full lane width: the clip, or the song when no clip is open. */
  private get scale(): number {
    return this.clipDuration > 0 ? this.clipDuration : this.songDuration;
  }

  private clamp(start: number): number {
    return clampSongStart(start, this.outPoint - this.inPoint, this.songDuration);
  }

  /** Decodes the new song's peaks; a flat bar is shown when the webview cannot decode it. */
  async setSong(path: string | null): Promise<void> {
    const id = ++this.loadId;
    this.peaks = null;
    this.draw();
    if (path === null) return;
    try {
      const response = await fetch(fileUrl(path));
      const context = new AudioContext();
      const decoded = await context.decodeAudioData(await response.arrayBuffer());
      void context.close();
      if (id !== this.loadId) return;
      const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
      this.peaks = computePeaks(channels, BUCKETS);
    } catch {
      return; // keep the flat bars
    }
    this.draw();
  }

  update(clipDuration: number, inPoint: number, outPoint: number, songDuration: number, songStart: number): void {
    const changed =
      clipDuration !== this.clipDuration || inPoint !== this.inPoint || outPoint !== this.outPoint ||
      songDuration !== this.songDuration || songStart !== this.songStart;
    this.clipDuration = clipDuration;
    this.inPoint = clipDuration > 0 ? inPoint : 0;
    this.outPoint = clipDuration > 0 ? outPoint : 0;
    this.songDuration = songDuration;
    this.songStart = songStart;

    const scale = this.scale;
    const from = scale > 0 ? (this.inPoint / scale) * 100 : 0;
    const to = scale > 0 ? (this.outPoint / scale) * 100 : 0;
    const hasWindow = clipDuration > 0;
    this.win.hidden = !hasWindow;
    this.fadeLeft.hidden = !hasWindow;
    this.fadeRight.hidden = !hasWindow;
    this.win.style.left = `${from}%`;
    this.win.style.width = `${to - from}%`;
    this.fadeLeft.style.width = `${from}%`;
    this.fadeRight.style.left = `${to}%`;

    this.lane.setAttribute('aria-valuemax', String(Math.round(songDuration)));
    this.lane.setAttribute('aria-valuenow', String(Math.round(songStart)));
    this.lane.setAttribute(
      'aria-valuetext',
      `Plays ${formatMmSs(songStart, 1)} to ${formatMmSs(songStart + (this.outPoint - this.inPoint), 1)}`,
    );
    if (changed) this.draw();
  }

  /** Repaints with the current theme's colours. */
  draw(): void {
    const ratio = window.devicePixelRatio || 1;
    const cssWidth = this.canvas.clientWidth;
    const cssHeight = this.canvas.clientHeight;
    const width = Math.round(cssWidth * ratio);
    const height = Math.round(cssHeight * ratio);
    if (width === 0 || height === 0) return;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const g = this.canvas.getContext('2d');
    if (!g) return;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, cssWidth, cssHeight);
    const scale = this.scale;
    if (this.songDuration <= 0 || scale <= 0) return;

    const styles = getComputedStyle(this.lane);
    const on = styles.getPropertyValue('--wave-on').trim() || '#7f8bff';
    const off = styles.getPropertyValue('--wave-off').trim() || '#3a3a42';
    const mid = cssHeight / 2;
    const maxHeight = cssHeight - 12;
    for (let x = 0; x < cssWidth; x += BAR_STEP) {
      const laneTime = ((x + BAR_WIDTH / 2) / cssWidth) * scale;
      const songTime = songTimeAt(laneTime, this.inPoint, this.songStart);
      if (songTime < 0 || songTime > this.songDuration) continue;
      const peak = this.peaks
        ? this.peaks[Math.min(Math.floor((songTime / this.songDuration) * this.peaks.length), this.peaks.length - 1)]
        : 0.25;
      const h = Math.max(peak * maxHeight, 3);
      const playing = this.clipDuration > 0 && laneTime >= this.inPoint && laneTime <= this.outPoint;
      g.fillStyle = playing ? on : off;
      g.beginPath();
      g.roundRect(x, mid - h / 2, BAR_WIDTH, h, 1.25);
      g.fill();
    }
  }
}
