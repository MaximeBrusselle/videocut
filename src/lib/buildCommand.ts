import { clampCropX, cropWidth } from './geometry';
import { samePath } from './paths';
import {
  AUDIO_OPTIONS,
  CODECS,
  type CodecId,
  FPS_OPTIONS,
  GIF_DEFAULT_FPS,
  KEEP_REENCODE_KBPS,
  RESOLUTIONS,
  SIZE_QUALITIES,
  audioCodecOf,
  containerOf,
  isGif,
  isSizeQuality,
  type AudioCodec,
  type ExportSettings,
  type RateControl,
} from './presets';
import { clipFilters, songFilters } from './songMix';
import { formatSeconds } from './time';
import type { VideoInfo } from './types';

export interface ExportRequest {
  clipPath: string;
  /** null = no song: the clip keeps its own audio. */
  songPath: string | null;
  outputPath: string;
  video: VideoInfo;
  songDuration: number;
  inPoint: number;
  outPoint: number;
  songStart: number;
  /** Song gain (1 = unchanged, up to 2). */
  songVolume: number;
  /** Gain of the clip's own audio (1 = unchanged, 0 = muted, up to 2). Mixed under/over the song when both play. */
  clipVolume: number;
  /** Song fade lengths in seconds. */
  songFadeIn: number;
  songFadeOut: number;
  /** Crop window x in source pixels. */
  cropX: number;
  /** When false the original frame is kept: no crop and no 1080x1920 scale. */
  cropEnabled: boolean;
  /** Codec, resolution, quality and audio menus. */
  settings: ExportSettings;
  /** Audio codec of the clip (from ffprobe), null when it has no audio. */
  clipAudioCodec: string | null;
}

export interface DurationPlan {
  duration: number;
  /** True when the song ends before the clip does. */
  capped: boolean;
}

/** Below this a target-size export would be unwatchable, so it is refused instead. */
const MIN_VIDEO_KBPS = 50;
/** Single-pass bitrate targeting overshoots a little; aim below the requested size. */
const SIZE_HEADROOM = 0.92;

export function planDuration(
  inPoint: number,
  outPoint: number,
  songStart: number,
  songDuration: number,
): DurationPlan {
  const wanted = outPoint - inPoint;
  const available = songDuration - songStart;
  return { duration: Math.min(wanted, available), capped: available < wanted };
}

/** Output length in seconds: the clip range, capped by the song when there is one. */
export function exportDuration(req: ExportRequest): number {
  if (req.songPath === null) return req.outPoint - req.inPoint;
  return planDuration(req.inPoint, req.outPoint, req.songStart, req.songDuration).duration;
}

type AudioPlan =
  | { mode: 'none' }
  | { mode: 'copy' }
  | { mode: 'encode'; codec: AudioCodec; kbps: number };

function audioPlan(req: ExportRequest): AudioPlan {
  const { audio } = req.settings;
  if (audio === 'none') return { mode: 'none' };
  const codec = audioCodecOf(req.settings);
  if (audio === 'keep') {
    const copyable =
      req.songPath === null && req.clipVolume === 1 && codec === 'aac' && req.clipAudioCodec === 'aac';
    if (copyable) return { mode: 'copy' };
    return { mode: 'encode', codec, kbps: KEEP_REENCODE_KBPS[codec] };
  }
  return { mode: 'encode', codec, kbps: AUDIO_OPTIONS[audio].kbps ?? KEEP_REENCODE_KBPS[codec] };
}

/** Audio bitrate that counts against a target size; a copied track is assumed to be 256 kbps. */
function audioKbpsForSize(req: ExportRequest, plan: AudioPlan): number {
  if (plan.mode === 'none') return 0;
  if (req.songPath === null && req.clipAudioCodec === null) return 0;
  return plan.mode === 'copy' ? 256 : plan.kbps;
}

/** Average video bitrate needed to hit the target size; null when the quality is constant-quality. */
export function targetVideoKbps(req: ExportRequest): number | null {
  const { quality } = req.settings;
  if (isGif(req.settings) || !isSizeQuality(quality)) return null;
  const duration = exportDuration(req);
  if (duration <= 0) return null;
  const totalKbps = (SIZE_QUALITIES[quality].megabytes * 8000 * SIZE_HEADROOM) / duration;
  return Math.floor(totalKbps - audioKbpsForSize(req, audioPlan(req)));
}

/** Human-readable problems that make an export impossible; empty when fine. */
export function validateRequest(req: ExportRequest): string[] {
  const errors: string[] = [];
  if (req.cropEnabled && req.video.width <= cropWidth(req.video.height)) {
    errors.push('The video is not wider than 9:16, so there is nothing to crop.');
  }
  if (req.outPoint <= req.inPoint) {
    errors.push('The out point must be after the in point.');
  }
  if (req.songPath !== null && req.songStart >= req.songDuration) {
    errors.push('The song start is past the end of the song.');
  }
  if (
    samePath(req.outputPath, req.clipPath) ||
    (req.songPath !== null && samePath(req.outputPath, req.songPath))
  ) {
    errors.push('The output file must differ from the input files.');
  }
  if (isGif(req.settings) && req.songPath !== null) {
    errors.push('GIFs have no sound. Remove the song or choose a video format.');
  } else if (req.settings.audio === 'none' && req.songPath !== null) {
    errors.push('Audio is set to "Remove audio", but a song is selected.');
  }
  const kbps = targetVideoKbps(req);
  if (kbps !== null && kbps < MIN_VIDEO_KBPS) {
    errors.push('The target size is too small for a clip this long. Choose a larger size.');
  }
  return errors;
}

/** Crop to 9:16 and scale to the chosen size, or only guard against odd sizes (H.264 needs even dimensions). */
/** Output frame size in pixels, and whether it needs an explicit scale (false = only even-size rounding). */
export function outputSize(req: ExportRequest): { width: number; height: number; scaled: boolean } {
  const { shortSide } = RESOLUTIONS[req.settings.resolution];
  if (!req.cropEnabled) {
    const { width, height } = req.video;
    if (shortSide !== null && Math.min(width, height) > shortSide) {
      const scale = shortSide / Math.min(width, height);
      return {
        width: Math.round((width * scale) / 2) * 2,
        height: Math.round((height * scale) / 2) * 2,
        scaled: true,
      };
    }
    return { width: Math.floor(width / 2) * 2, height: Math.floor(height / 2) * 2, scaled: false };
  }
  const width = shortSide ?? 1080;
  return { width, height: Math.round((width * 16) / 9 / 2) * 2, scaled: true }; // 480p gives 854, not 853.33
}

function videoFilter(req: ExportRequest): string {
  const { width: w, height: h, scaled } = outputSize(req);
  if (!req.cropEnabled) {
    return scaled ? `scale=${w}:${h}:flags=lanczos,setsar=1` : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  }
  const cw = cropWidth(req.video.height);
  const x = clampCropX(req.cropX, req.video.width, req.video.height);
  return `crop=${cw}:ih:${x}:0,scale=${w}:${h}:flags=lanczos,setsar=1`;
}

function rateControl(req: ExportRequest): RateControl {
  const { codec, quality } = req.settings;
  if (isSizeQuality(quality)) return { kbps: Math.max(targetVideoKbps(req) ?? 0, MIN_VIDEO_KBPS) };
  return { crf: CODECS[codec].crf[quality] };
}

/** Frame rate to cap the output at, or null to keep the source rate (never speeds a slow clip up). */
function targetFps(req: ExportRequest): number | null {
  const chosen = FPS_OPTIONS[req.settings.fps].fps ?? (isGif(req.settings) ? GIF_DEFAULT_FPS : null);
  return chosen !== null && req.video.fps > chosen + 0.01 ? chosen : null;
}

/** Frame-rate cap followed by the crop/scale filter. */
function filterChain(req: ExportRequest): string {
  const fps = targetFps(req);
  return fps === null ? videoFilter(req) : `fps=${fps},${videoFilter(req)}`;
}

/** One shared palette per GIF, with diff-only updates, keeps colours clean and the file small. */
function gifFilter(req: ExportRequest): string {
  return `${filterChain(req)},split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;
}

function buildGifArgs(req: ExportRequest): string[] {
  return [
    '-y', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats',
    '-hwaccel', 'auto',
    '-ss', formatSeconds(req.inPoint), '-i', req.clipPath,
    '-map', '0:v:0',
    '-vf', gifFilter(req),
    '-loop', '0',
    '-t', formatSeconds(exportDuration(req)),
    req.outputPath,
  ];
}

/** True when the clip's own audio is blended with the song (needs a filter graph). */
function mixesClipAudio(req: ExportRequest): boolean {
  return req.songPath !== null && req.clipAudioCodec !== null && req.clipVolume > 0;
}

/** Filter graph that applies each gain, sums clip and song without halving them, and guards against clipping. */
function mixGraph(req: ExportRequest, duration: number): string {
  const clip = Number(req.clipVolume.toFixed(2));
  const song = songFilters(req.songVolume, req.songFadeIn, req.songFadeOut, duration);
  return [
    `[0:a:0]${clip === 1 ? 'anull' : `volume=${clip}`}[clip]`,
    `[1:a:0]${song.length > 0 ? song.join(',') : 'anull'}[song]`,
    '[clip][song]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.97[aout]',
  ].join(';');
}

/** Full ffmpeg argument list (without the `ffmpeg` executable itself). */
export function buildExportArgs(req: ExportRequest): string[] {
  if (isGif(req.settings)) return buildGifArgs(req);
  const duration = exportDuration(req);
  const song = req.songPath;
  const codec = CODECS[req.settings.codec];
  const audio = audioPlan(req);
  const mix = mixesClipAudio(req);

  const args = [
    '-y', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats',
    // GPU decode of the clip (output-identical; ffmpeg falls back to software when unsupported).
    '-hwaccel', 'auto',
    '-ss', formatSeconds(req.inPoint), '-i', req.clipPath,
    ...(song === null ? [] : ['-ss', formatSeconds(req.songStart), '-i', song]),
    '-map', '0:v:0',
    ...(audio.mode === 'none'
      ? []
      : mix
        ? ['-filter_complex', mixGraph(req, duration), '-map', '[aout]']
        : ['-map', song === null ? '0:a:0?' : '1:a:0']),
    '-vf', filterChain(req),
    ...codec.videoArgs(rateControl(req)),
  ];

  const colourFlags: Array<[string, string | null]> = [
    ['-colorspace', req.video.colorSpace],
    ['-color_primaries', req.video.colorPrimaries],
    ['-color_trc', req.video.colorTransfer],
  ];
  for (const [flag, value] of colourFlags) {
    if (value) args.push(flag, value);
  }

  if (audio.mode === 'none') {
    args.push('-an');
  } else if (audio.mode === 'copy') {
    args.push('-c:a', 'copy');
  } else {
    args.push('-c:a', audio.codec, '-b:a', `${audio.kbps}k`);
  }
  if (audio.mode !== 'none' && !mix) {
    const filters =
      song !== null
        ? songFilters(req.songVolume, req.songFadeIn, req.songFadeOut, duration)
        : clipFilters(req.clipVolume);
    if (filters.length > 0) args.push('-af', filters.join(','));
  }
  args.push('-t', formatSeconds(duration));
  const container = containerOf(req.settings);
  if (container === 'mp4' || container === 'mov') args.push('-movflags', '+faststart');
  args.push(req.outputPath);
  return args;
}

/** Bits per pixel per frame at each codec's "Balanced" CRF for typical footage; halves every ~6 CRF steps. */
const BITS_PER_PIXEL: Record<CodecId, { balanced: number; crfStepsPerHalving: number }> = {
  h264: { balanced: 0.09, crfStepsPerHalving: 6 },
  h265: { balanced: 0.06, crfStepsPerHalving: 6 },
  av1: { balanced: 0.05, crfStepsPerHalving: 8 },
  vp9: { balanced: 0.06, crfStepsPerHalving: 7 },
};
/** Average bytes per pixel per frame for a palette GIF. */
const GIF_BYTES_PER_PIXEL = 0.15;

export interface SizeEstimate {
  bytes: number;
  /** True when the size is a target the encoder aims for; false when it is only a guess from the quality. */
  targeted: boolean;
}

/** Expected output size; null when the range is empty. Constant-quality sizes depend on the footage, so they are rough. */
export function estimateSize(req: ExportRequest): SizeEstimate | null {
  const duration = exportDuration(req);
  if (duration <= 0) return null;
  const { settings } = req;
  const { width, height } = outputSize(req);
  const fps = targetFps(req) ?? req.video.fps;

  if (isGif(settings)) {
    return { bytes: width * height * fps * duration * GIF_BYTES_PER_PIXEL, targeted: false };
  }

  const plan = audioPlan(req);
  const audioBytes = (audioKbpsForSize(req, plan) * 125) * duration;
  const { quality, codec } = settings;
  if (isSizeQuality(quality)) {
    return { bytes: SIZE_QUALITIES[quality].megabytes * 1_000_000, targeted: true };
  }
  const { balanced, crfStepsPerHalving } = BITS_PER_PIXEL[codec];
  const crf = CODECS[codec].crf;
  const bpp = balanced * 2 ** ((crf.balanced - crf[quality]) / crfStepsPerHalving);
  return { bytes: (width * height * fps * bpp * duration) / 8 + audioBytes, targeted: false };
}
