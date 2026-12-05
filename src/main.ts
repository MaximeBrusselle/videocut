import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@fontsource-variable/bricolage-grotesque';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  buildExportArgs,
  estimateSize,
  exportDuration,
  outputSize,
  planDuration,
  validateRequest,
  type ExportRequest,
} from './lib/buildCommand';
import { cancelExport, exportVideo, onProgress, probeMedia } from './lib/backend';
import { $ } from './lib/dom';
import { centeredCropX } from './lib/geometry';
import { defaultOutputPath, fileName } from './lib/paths';
import {
  AUDIO_OPTIONS,
  CODECS,
  CRF_QUALITIES,
  FORMATS,
  FPS_OPTIONS,
  PRESETS,
  RESOLUTIONS,
  SIZE_QUALITIES,
  codecFor,
  containerOf,
  isAudioId,
  isCodecId,
  isFormatId,
  isFpsId,
  isGif,
  isQualityId,
  isResolutionId,
  matchPreset,
  type ExportSettings,
  type PresetId,
} from './lib/presets';
import {
  CLIP_VOLUME_WITH_SONG,
  DEFAULT_CLIP_VOLUME,
  DEFAULT_SONG_FADE_IN,
  DEFAULT_SONG_FADE_OUT,
  DEFAULT_SONG_VOLUME,
} from './lib/songMix';
import { windowFractions } from './lib/waveform';
import { store, type AppState } from './lib/state';
import type { VideoInfo } from './lib/types';
import { formatMmSs, parseMmSs } from './lib/time';
import { CropOverlay } from './ui/cropOverlay';
import { Filmstrip } from './ui/filmstrip';
import { OutputPreview } from './ui/outputPreview';
import { Player } from './ui/player';
import { initSplitter } from './ui/splitter';
import { Timeline } from './ui/timeline';
import { initChangelog } from './ui/changelog';
import { initFfmpegSetup } from './ui/ffmpegSetup';
import { initUpdater } from './ui/updater';
import { Waveform } from './ui/waveform';

const MIN_CLIP_SECONDS = 0.1;
const DEFAULT_MIX = {
  songVolume: DEFAULT_SONG_VOLUME,
  songFadeIn: DEFAULT_SONG_FADE_IN,
  songFadeOut: DEFAULT_SONG_FADE_OUT,
};

const player = new Player();
const crop = new CropOverlay();
const timeline = new Timeline();
const waveform = new Waveform();
const filmstrip = new Filmstrip();
const output = new OutputPreview();

const shapeVertical = $<HTMLButtonElement>('shape-vertical');
const shapeOriginal = $<HTMLButtonElement>('shape-original');

// ---- theme -----------------------------------------------------------------

type Theme = 'light' | 'dark';
const themeLight = $<HTMLButtonElement>('theme-light');
const themeDark = $<HTMLButtonElement>('theme-dark');

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  themeLight.setAttribute('aria-checked', String(theme === 'light'));
  themeDark.setAttribute('aria-checked', String(theme === 'dark'));
  waveform.draw(); // the canvas reads its colours from the theme
}

function setTheme(theme: Theme): void {
  localStorage.setItem('videocut-theme', theme);
  applyTheme(theme);
}

applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
themeLight.addEventListener('click', () => setTheme('light'));
themeDark.addEventListener('click', () => setTheme('dark'));

initSplitter();

const statusEl = $('status');
const progressEl = $<HTMLProgressElement>('progress');
const songStartInput = $<HTMLInputElement>('song-start');
const previewSongInput = $<HTMLInputElement>('preview-song');
const volumeInput = $<HTMLInputElement>('song-volume');
const clipVolumeInput = $<HTMLInputElement>('clip-volume');
const fadeInInput = $<HTMLInputElement>('song-fade-in');
const fadeOutInput = $<HTMLInputElement>('song-fade-out');

function setStatus(text: string, isError = false): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

// ---- export menus ----------------------------------------------------------

const presetCards = $('preset-cards');
const formatSelect = $<HTMLSelectElement>('format');
const codecSelect = $<HTMLSelectElement>('codec');
const resolutionSelect = $<HTMLSelectElement>('resolution');
const fpsSelect = $<HTMLSelectElement>('fps');
const qualitySelect = $<HTMLSelectElement>('quality');
const audioSelect = $<HTMLSelectElement>('audio-option');

function addOptions(select: HTMLSelectElement | HTMLOptGroupElement, items: Array<[string, string]>): void {
  for (const [value, label] of items) select.append(new Option(label, value));
}

function labelled(record: Record<string, { label: string }>): Array<[string, string]> {
  return Object.entries(record).map<[string, string]>(([id, { label }]) => [id, label]);
}

/** Quick-pick cards; their order and short labels. Custom just points at the menus below. */
const PRESET_CARDS: Array<[PresetId | 'custom', string, string]> = [
  ['quality', 'Best', 'Original size'],
  ['discord', 'Discord', '720p, small'],
  ['discord10', 'Tiny', 'Under 10 MB'],
  ['small', 'Smallest', 'H.265, 720p'],
  ['gif', 'GIF', '480p, silent'],
  ['custom', 'Custom', 'Your settings'],
];

const presetButtons = PRESET_CARDS.map(([id, name, sub]) => {
  const button = document.createElement('button');
  button.className = 'preset-card';
  button.setAttribute('role', 'radio');
  button.dataset.preset = id;
  button.title = id === 'custom' ? 'Pick your own settings below' : PRESETS[id].label;
  const nameEl = document.createElement('span');
  nameEl.className = 'name';
  nameEl.textContent = name;
  const subEl = document.createElement('span');
  subEl.className = 'sub';
  subEl.textContent = sub;
  button.append(nameEl, subEl);
  button.addEventListener('click', () => {
    if (id === 'custom') formatSelect.focus();
    else store.set({ settings: { ...PRESETS[id].settings } });
  });
  presetCards.append(button);
  return button;
});

addOptions(formatSelect, labelled(FORMATS));
addOptions(resolutionSelect, labelled(RESOLUTIONS));
addOptions(fpsSelect, labelled(FPS_OPTIONS));
addOptions(audioSelect, labelled(AUDIO_OPTIONS));

const constantQuality = document.createElement('optgroup');
constantQuality.label = 'Constant quality';
addOptions(constantQuality, Object.entries(CRF_QUALITIES));
const targetSize = document.createElement('optgroup');
targetSize.label = 'Target file size';
addOptions(targetSize, labelled(SIZE_QUALITIES));
qualitySelect.append(constantQuality, targetSize);

function renderExportMenus(settings: ExportSettings): void {
  const preset = matchPreset(settings);
  const { busy } = store.get();
  for (const button of presetButtons) {
    button.setAttribute('aria-checked', String(button.dataset.preset === preset));
    button.disabled = busy;
  }
  formatSelect.value = settings.format;
  const { codecs } = FORMATS[settings.format];
  codecSelect.replaceChildren();
  addOptions(codecSelect, codecs.map<[string, string]>((id) => [id, CODECS[id].label]));
  codecSelect.value = settings.codec;
  resolutionSelect.value = settings.resolution;
  fpsSelect.value = settings.fps;
  qualitySelect.value = settings.quality;
  audioSelect.value = settings.audio;
  const gif = isGif(settings);
  codecSelect.disabled = gif || codecs.length < 2 || busy;
  qualitySelect.disabled = gif || busy;
  audioSelect.disabled = gif || busy;
}

function updateSettings(change: Partial<ExportSettings>): void {
  store.set({ settings: { ...store.get().settings, ...change } });
}

formatSelect.addEventListener('change', () => {
  if (!isFormatId(formatSelect.value)) return;
  const format = formatSelect.value;
  const { settings } = store.get();
  const change: Partial<ExportSettings> = { format, codec: codecFor(format, settings.codec) };
  // A GIF has no sound; leaving GIF puts the audio menu back to "Keep original".
  if (format === 'gif') {
    change.audio = 'none';
    if (settings.fps === 'original') change.fps = '15';
  }
  else if (settings.format === 'gif') change.audio = 'keep';
  updateSettings(change);
});
codecSelect.addEventListener('change', () => {
  if (isCodecId(codecSelect.value)) updateSettings({ codec: codecSelect.value });
});
resolutionSelect.addEventListener('change', () => {
  if (isResolutionId(resolutionSelect.value)) updateSettings({ resolution: resolutionSelect.value });
});
fpsSelect.addEventListener('change', () => {
  if (isFpsId(fpsSelect.value)) updateSettings({ fps: fpsSelect.value });
});
qualitySelect.addEventListener('change', () => {
  if (isQualityId(qualitySelect.value)) updateSettings({ quality: qualitySelect.value });
});
audioSelect.addEventListener('change', () => {
  if (isAudioId(audioSelect.value)) updateSettings({ audio: audioSelect.value });
});

// ---- rendering -------------------------------------------------------------

const timeReadout = $('time-readout');

/** The parts that follow the playhead; they change every frame while playing or scrubbing. */
function renderPlayhead(s: AppState): void {
  const time = formatMmSs(s.playhead, 1);
  if (timeReadout.textContent !== time) timeReadout.textContent = time;
  timeline.setPlayhead(s.playhead);
}

function onlyPlayheadChanged(previous: AppState, next: AppState): boolean {
  for (const key of Object.keys(next) as Array<keyof AppState>) {
    if (key !== 'playhead' && previous[key] !== next[key]) return false;
  }
  return true;
}

let rendered: AppState | null = null;

function render(s: AppState): void {
  // Skip the full UI pass for playhead-only updates, so scrubbing and playback touch a handful of nodes.
  const playheadOnly = rendered !== null && onlyPlayheadChanged(rendered, s);
  rendered = s;
  if (!playheadOnly) renderAll(s);
  renderPlayhead(s);
}

function renderAll(s: AppState): void {
  const v = s.video;
  const clipInfo = $('clip-info');
  if (s.clipPath && v) {
    const name = document.createElement('strong');
    name.textContent = fileName(s.clipPath);
    clipInfo.replaceChildren(
      name,
      `${v.width}×${v.height} · ${v.fps.toFixed(2)} fps · ${formatMmSs(s.clipDuration, 1)}`,
    );
  } else {
    clipInfo.textContent = 'Drop a video anywhere or click Open video';
  }
  $('song-name').textContent = s.songPath ? fileName(s.songPath) : 'No song';
  $('song-meta').textContent = s.songPath
    ? `${formatMmSs(s.songDuration)} · plays from ${formatMmSs(s.songStart, 1)}`
    : 'The clip keeps its own audio';
  $('open-song').textContent = s.songPath ? 'Change' : 'Choose song';
  $('in-readout').textContent = formatMmSs(s.inPoint, 2);
  $('out-readout').textContent = formatMmSs(s.outPoint, 2);
  $('len-readout').textContent = s.clipPath ? formatMmSs(s.outPoint - s.inPoint, 2) : '–';
  $('time-total').textContent = s.clipPath ? ` / ${formatMmSs(s.clipDuration, 1)}` : '';

  crop.update(v, s.cropX, s.cropEnabled);
  output.update(v, s.cropX, s.cropEnabled);
  if (s.clipPath && v) {
    const size = outputSize(buildRequest(s, s.clipPath, v, ''));
    $('output-size').textContent = `${size.width}×${size.height}`;
  }
  shapeVertical.setAttribute('aria-checked', String(s.cropEnabled));
  shapeOriginal.setAttribute('aria-checked', String(!s.cropEnabled));
  shapeVertical.disabled = s.busy;
  shapeOriginal.disabled = s.busy;
  timeline.update(s.clipDuration, s.inPoint, s.outPoint);
  player.setRange(s.inPoint, s.outPoint);
  player.setSongStart(s.songStart);
  const mixLength = planDuration(s.inPoint, s.outPoint, s.songStart, s.songDuration).duration;
  player.setSongMix(s.songVolume, s.songFadeIn, s.songFadeOut, Math.max(mixLength, 0));

  // Song lane and its overview: the window covers the part of the song that plays with the clip.
  const hasSong = s.songPath !== null;
  $('lane').hidden = !hasSong;
  $('lane-empty').hidden = hasSong;
  $('song-overview').hidden = !hasSong;
  $('lane-name-text').textContent = s.songPath ? fileName(s.songPath) : '';
  waveform.update(s.clipDuration, s.inPoint, s.outPoint, s.songDuration, s.songStart);
  const used = s.clipPath ? s.outPoint - s.inPoint : 0;
  const { left, width } = windowFractions(s.songStart, used, s.songDuration);
  const ovWindow = $('ov-window');
  ovWindow.style.left = `${left * 100}%`;
  ovWindow.style.width = `${width * 100}%`;
  $('ov-total').textContent = formatMmSs(s.songDuration);
  $('song-end').textContent = formatMmSs(Math.min(s.songStart + used, s.songDuration), 1);
  if (document.activeElement !== songStartInput) songStartInput.value = formatMmSs(s.songStart, 1);

  volumeInput.value = String(Math.round(s.songVolume * 100));
  fadeInInput.value = String(s.songFadeIn);
  fadeOutInput.value = String(s.songFadeOut);
  $('song-volume-readout').textContent = `${Math.round(s.songVolume * 100)}%`;
  $('song-fade-in-readout').textContent = `${s.songFadeIn.toFixed(1)} s`;
  $('song-fade-out-readout').textContent = `${s.songFadeOut.toFixed(1)} s`;
  clipVolumeInput.value = String(Math.round(s.clipVolume * 100));
  $('clip-volume-readout').textContent = `${Math.round(s.clipVolume * 100)}%`;
  clipVolumeInput.disabled = s.clipAudioCodec === null;
  player.setClipVolume(s.clipVolume);
  $('volume-hint').hidden = Math.max(s.songPath ? s.songVolume : 0, s.clipVolume) <= 1;
  for (const input of [volumeInput, fadeInInput, fadeOutInput]) input.disabled = !s.songPath;

  const warning = $('song-warning');
  if (s.clipPath && s.songPath) {
    const plan = planDuration(s.inPoint, s.outPoint, s.songStart, s.songDuration);
    warning.hidden = !plan.capped;
    warning.textContent = `The song ends before the clip does — the export will be trimmed to ${formatMmSs(Math.max(plan.duration, 0), 2)}.`;
  } else {
    warning.hidden = true;
  }

  $('clear-song').hidden = !s.songPath;
  songStartInput.disabled = !s.songPath;
  previewSongInput.disabled = !s.songPath;

  $<HTMLButtonElement>('export').disabled = !s.clipPath || s.busy;
  renderExportMenus(s.settings);
  renderSizeEstimate(s);
  for (const menu of [formatSelect, resolutionSelect, fpsSelect]) menu.disabled = s.busy;
  $('cancel').hidden = !s.busy;
  progressEl.hidden = !s.busy;
}

store.subscribe(render);
player.onTime((t) => store.set({ playhead: t }));
player.onSongError = () =>
  setStatus('This song cannot be previewed here, but it will still be used in the export.');

// ---- opening files ---------------------------------------------------------

let openCounter = 0;

async function openClip(path: string): Promise<void> {
  if (store.get().busy) return;
  const id = ++openCounter;
  setStatus('Reading video…');
  try {
    const info = await probeMedia(path);
    if (id !== openCounter) return;
    if (!info.video) throw new Error('No video stream found in that file.');
    const v = info.video;
    store.set({
      clipPath: path,
      clipDuration: info.duration,
      video: v,
      clipAudioCodec: info.audioCodec,
      inPoint: 0,
      outPoint: info.duration,
      cropX: centeredCropX(v.width, v.height),
      playhead: 0,
    });
    void filmstrip.load(null, 0);
    await player.load(path, (text) => {
      if (id === openCounter) setStatus(text);
    });
    if (id !== openCounter) return;
    player.seek(0);
    void filmstrip.load(player.source, info.duration);
    if (statusEl.textContent === 'Reading video…') setStatus('');
    if (v.colorTransfer === 'arib-std-b67' || v.colorTransfer === 'smpte2084') {
      setStatus(
        'HDR footage detected: the export is 8-bit SDR, so colours may look flatter than the original.',
      );
    }
  } catch (error) {
    if (id === openCounter) setStatus(errorText(error), true);
  }
}

async function chooseClip(): Promise<void> {
  if (store.get().busy) return;
  const picked = await open({
    multiple: false,
    filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v'] }],
  });
  if (typeof picked === 'string') await openClip(picked);
}

async function chooseSong(): Promise<void> {
  if (store.get().busy) return;
  const picked = await open({
    multiple: false,
    filters: [{ name: 'Audio', extensions: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus'] }],
  });
  if (typeof picked !== 'string') return;
  try {
    const info = await probeMedia(picked);
    if (!info.hasAudio) {
      setStatus('That file has no audio stream.', true);
      return;
    }
    store.set({
      songPath: picked,
      songDuration: info.duration,
      songStart: 0,
      ...DEFAULT_MIX,
      clipVolume: CLIP_VOLUME_WITH_SONG,
    });
    songStartInput.value = '0:00';
    player.setSong(picked);
    previewSongInput.disabled = false;
    previewSongInput.checked = true;
    player.setPreviewSong(true);
    void waveform.setSong(picked);
    setStatus('');
  } catch (error) {
    setStatus(errorText(error), true);
  }
}

function clearSong(): void {
  if (store.get().busy) return;
  store.set({
    songPath: null,
    songDuration: 0,
    songStart: 0,
    ...DEFAULT_MIX,
    clipVolume: DEFAULT_CLIP_VOLUME,
  });
  songStartInput.value = '0:00';
  previewSongInput.checked = false;
  player.setPreviewSong(false);
  player.setSong(null);
  void waveform.setSong(null);
}

// ---- exporting -------------------------------------------------------------

let exportCancelled = false;

function buildRequest(s: AppState, clipPath: string, video: VideoInfo, outputPath: string): ExportRequest {
  return {
    clipPath,
    songPath: s.songPath,
    outputPath,
    video,
    songDuration: s.songDuration,
    inPoint: s.inPoint,
    outPoint: s.outPoint,
    songStart: s.songStart,
    songVolume: s.songVolume,
    clipVolume: s.clipVolume,
    songFadeIn: s.songFadeIn,
    songFadeOut: s.songFadeOut,
    cropX: s.cropX,
    cropEnabled: s.cropEnabled,
    settings: s.settings,
    clipAudioCodec: s.clipAudioCodec,
  };
}

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function renderSizeEstimate(s: AppState): void {
  const el = $('size-estimate');
  const estimate = s.clipPath && s.video ? estimateSize(buildRequest(s, s.clipPath, s.video, '')) : null;
  el.hidden = estimate === null;
  if (estimate) {
    el.textContent = `${estimate.targeted ? '≈' : '~'} ${formatBytes(estimate.bytes)}`;
  }
}

async function runExport(): Promise<void> {
  const s = store.get();
  if (!s.clipPath || !s.video) return;

  const container = containerOf(s.settings);
  const picked = await save({
    defaultPath: defaultOutputPath(s.clipPath, container),
    filters: [{ name: container === 'gif' ? 'GIF animation' : `${FORMATS[container].label} video`, extensions: [container] }],
  });
  if (!picked) return;
  const outputPath = new RegExp(`\\.${container}$`, 'i').test(picked) ? picked : `${picked}.${container}`;

  const request = buildRequest(s, s.clipPath, s.video, outputPath);
  const errors = validateRequest(request);
  if (errors.length > 0) {
    setStatus(errors.join('\n'), true);
    return;
  }

  const duration = exportDuration(request);
  store.set({ busy: true });
  progressEl.value = 0;
  setStatus('Exporting…');
  exportCancelled = false;
  const stopListening = await onProgress((percent) => {
    if (!exportCancelled) progressEl.value = percent;
  });
  try {
    await exportVideo(buildExportArgs(request), duration, outputPath);
    setStatus(`Saved ${outputPath}`);
  } catch (error) {
    if (error === 'cancelled') setStatus('Export cancelled.');
    else setStatus(errorText(error), true);
  } finally {
    stopListening();
    store.set({ busy: false });
  }
}

// ---- controls --------------------------------------------------------------

crop.onChange = (cropX) => store.set({ cropX });
shapeVertical.addEventListener('click', () => store.set({ cropEnabled: true }));
shapeOriginal.addEventListener('click', () => store.set({ cropEnabled: false }));

timeline.onSeek = (time) => {
  store.set({ playhead: time }); // move the playhead right away; the video catches up
  player.scrub(time);
};
timeline.onSeekEnd = (time) => {
  store.set({ playhead: time });
  player.endScrub(time);
};
timeline.onIn = (time) => {
  const { outPoint } = store.get();
  store.set({ inPoint: Math.min(time, outPoint - MIN_CLIP_SECONDS) });
};
timeline.onOut = (time) => {
  const { inPoint, clipDuration } = store.get();
  store.set({ outPoint: Math.min(Math.max(time, inPoint + MIN_CLIP_SECONDS), clipDuration) });
};

function setInAtPlayhead(): void {
  timeline.onIn(player.time);
}
function setOutAtPlayhead(): void {
  timeline.onOut(player.time);
}

/** Moves one frame (or one second with `large`) backwards or forwards. */
function stepFrames(direction: 1 | -1, large: boolean): void {
  const fps = store.get().video?.fps || 30;
  player.step(direction * (large ? Math.round(fps) : 1), fps);
}

const iconPlay = $('icon-play');
const iconPause = $('icon-pause');
player.onPlayState((playing) => {
  // SVG elements have no .hidden property, so toggle the attribute directly.
  iconPlay.toggleAttribute('hidden', playing);
  iconPause.toggleAttribute('hidden', !playing);
});

$('open-video').addEventListener('click', () => void chooseClip());
$('empty-state').addEventListener('click', () => void chooseClip());
$('empty-state').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    void chooseClip();
  }
});
$('open-song').addEventListener('click', () => void chooseSong());
$('lane-empty').addEventListener('click', () => void chooseSong());
$('clear-song').addEventListener('click', clearSong);
$('play').addEventListener('click', () => player.toggle());
$('btn-start').addEventListener('click', () => player.jumpToIn());
$('btn-end').addEventListener('click', () => player.jumpToOut());
$('btn-back').addEventListener('click', () => stepFrames(-1, false));
$('btn-forward').addEventListener('click', () => stepFrames(1, false));
$('set-in').addEventListener('click', setInAtPlayhead);
$('set-out').addEventListener('click', setOutAtPlayhead);
$('export').addEventListener('click', () => void runExport());
$('cancel').addEventListener('click', () => {
  exportCancelled = true;
  progressEl.value = 0;
  setStatus('Cancelling…');
  void cancelExport();
});

waveform.onStart = (songStart) => store.set({ songStart });
volumeInput.addEventListener('input', () => store.set({ songVolume: Number(volumeInput.value) / 100 }));
clipVolumeInput.addEventListener('input', () => store.set({ clipVolume: Number(clipVolumeInput.value) / 100 }));
fadeInInput.addEventListener('input', () => store.set({ songFadeIn: Number(fadeInInput.value) }));
fadeOutInput.addEventListener('input', () => store.set({ songFadeOut: Number(fadeOutInput.value) }));

previewSongInput.addEventListener('change', () => player.setPreviewSong(previewSongInput.checked));

songStartInput.addEventListener('change', () => {
  const { songDuration, songStart } = store.get();
  const parsed = parseMmSs(songStartInput.value);
  if (parsed === null || parsed >= songDuration) {
    songStartInput.value = formatMmSs(songStart);
    return;
  }
  store.set({ songStart: parsed });
});

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target instanceof HTMLInputElement && ['text', 'range'].includes(event.target.type)) return;
  const arrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
  if (event.repeat && !arrow) return;
  if (event.code === 'Space') {
    event.preventDefault();
    player.toggle();
  } else if (store.get().clipPath === null) {
    return;
  } else if (arrow) {
    event.preventDefault();
    stepFrames(event.key === 'ArrowLeft' ? -1 : 1, event.shiftKey);
  } else if (event.key === 'i' || event.key === 'I') {
    setInAtPlayhead();
  } else if (event.key === 'o' || event.key === 'O') {
    setOutAtPlayhead();
  }
});

void getCurrentWebview().onDragDropEvent((event) => {
  if (event.payload.type === 'drop' && event.payload.paths.length > 0) {
    void openClip(event.payload.paths[0]);
  }
});

initFfmpegSetup();
initUpdater();
initChangelog();
