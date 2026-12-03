export type CodecId = 'h264' | 'h265' | 'av1' | 'vp9';
export type ResolutionId = 'original' | 'p2160' | 'p1440' | 'p1080' | 'p720' | 'p480';
export type FpsId = 'original' | '60' | '30' | '24' | '15' | '10';
export type CrfQualityId = 'best' | 'high' | 'balanced' | 'small';
export type SizeQualityId = 'size10' | 'size25' | 'size50';
export type QualityId = CrfQualityId | SizeQualityId;
export type AudioId = 'keep' | '256k' | '128k' | '96k' | 'none';
/** The output file type; also the container (GIF is an animated image rather than a video). */
export type FormatId = 'mp4' | 'mov' | 'mkv' | 'avi' | 'webm' | 'gif';
export type Container = FormatId;
export type AudioCodec = 'aac' | 'libopus' | 'libmp3lame';

/** The independent export menus. */
export interface ExportSettings {
  format: FormatId;
  codec: CodecId;
  resolution: ResolutionId;
  fps: FpsId;
  quality: QualityId;
  audio: AudioId;
}

/** Either a constant-quality value or an average video bitrate. */
export type RateControl = { crf: number } | { kbps: number };

export interface CodecInfo {
  label: string;
  note: string;
  /** CRF value for each constant-quality tier. */
  crf: Record<CrfQualityId, number>;
  videoArgs(rate: RateControl): string[];
}

function rateArgs(rate: RateControl): string[] {
  return 'crf' in rate ? ['-crf', String(rate.crf)] : ['-b:v', `${rate.kbps}k`];
}

export const CODECS: Record<CodecId, CodecInfo> = {
  h264: {
    label: 'H.264',
    note: 'Plays everywhere, including Discord.',
    crf: { best: 15, high: 20, balanced: 23, small: 27 },
    videoArgs: (rate) => ['-c:v', 'libx264', ...rateArgs(rate), '-preset', 'slow', '-pix_fmt', 'yuv420p'],
  },
  h265: {
    label: 'H.265',
    note: 'Smaller files, but may not preview in Discord or older players.',
    crf: { best: 18, high: 22, balanced: 25, small: 28 },
    videoArgs: (rate) => [
      '-c:v', 'libx265', ...rateArgs(rate), '-preset', 'medium', '-pix_fmt', 'yuv420p',
      '-tag:v', 'hvc1', '-x265-params', 'log-level=error',
    ],
  },
  av1: {
    label: 'AV1',
    note: 'Smallest files and slow to encode; limited player support.',
    crf: { best: 24, high: 30, balanced: 35, small: 40 },
    videoArgs: (rate) => ['-c:v', 'libsvtav1', ...rateArgs(rate), '-preset', '6', '-pix_fmt', 'yuv420p'],
  },
  vp9: {
    label: 'VP9',
    note: 'Plays in browsers and Discord.',
    crf: { best: 20, high: 26, balanced: 31, small: 36 },
    videoArgs: (rate) => [
      '-c:v', 'libvpx-vp9', ...rateArgs(rate), ...('crf' in rate ? ['-b:v', '0'] : []),
      '-deadline', 'good', '-cpu-used', '2', '-row-mt', '1', '-pix_fmt', 'yuv420p',
    ],
  },
};

export interface FormatInfo {
  label: string;
  /** File extension, without the dot. */
  extension: string;
  /** Video codecs this file type can hold; empty for GIF. */
  codecs: CodecId[];
  note: string;
}

export const FORMATS: Record<FormatId, FormatInfo> = {
  mp4: { label: 'MP4', extension: 'mp4', codecs: ['h264', 'h265', 'av1'], note: 'MP4 plays almost everywhere.' },
  mov: { label: 'MOV', extension: 'mov', codecs: ['h264', 'h265'], note: 'QuickTime-friendly.' },
  mkv: { label: 'MKV', extension: 'mkv', codecs: ['h264', 'h265', 'av1', 'vp9'], note: 'Matroska holds any codec.' },
  avi: { label: 'AVI', extension: 'avi', codecs: ['h264'], note: 'Legacy format with MP3 audio; larger files.' },
  webm: { label: 'WebM', extension: 'webm', codecs: ['vp9', 'av1'], note: 'WebM uses Opus audio and plays in browsers.' },
  gif: {
    label: 'GIF',
    extension: 'gif',
    codecs: [],
    note: 'Silent looping animation (15 fps unless you pick another rate). Quality and audio do not apply; use 480p or 720p to keep it small.',
  },
};

export function isGif(settings: ExportSettings): boolean {
  return settings.format === 'gif';
}

/** `codec` when `format` can hold it, otherwise the format's first codec. */
export function codecFor(format: FormatId, codec: CodecId): CodecId {
  const { codecs } = FORMATS[format];
  return codecs.length === 0 || codecs.includes(codec) ? codec : codecs[0];
}

/** Audio codec that fits the file type (and, in MKV, the video codec). */
export function audioCodecOf(settings: ExportSettings): AudioCodec {
  if (settings.format === 'webm' || (settings.format === 'mkv' && settings.codec === 'vp9')) return 'libopus';
  if (settings.format === 'avi') return 'libmp3lame';
  return 'aac';
}

/** Short side of the output in pixels; null keeps the source (a cropped output is then 1080x1920). */
export const RESOLUTIONS: Record<ResolutionId, { label: string; shortSide: number | null }> = {
  original: { label: 'Original', shortSide: null },
  p2160: { label: '4K (2160p)', shortSide: 2160 },
  p1440: { label: '1440p', shortSide: 1440 },
  p1080: { label: '1080p', shortSide: 1080 },
  p720: { label: '720p', shortSide: 720 },
  p480: { label: '480p', shortSide: 480 },
};

/** Output frame rate; null keeps the source rate. A source slower than the choice is left alone. */
export const FPS_OPTIONS: Record<FpsId, { label: string; fps: number | null }> = {
  original: { label: 'Original', fps: null },
  '60': { label: '60 fps', fps: 60 },
  '30': { label: '30 fps', fps: 30 },
  '24': { label: '24 fps', fps: 24 },
  '15': { label: '15 fps', fps: 15 },
  '10': { label: '10 fps', fps: 10 },
};

/** GIF frame rate when the menu says Original (a GIF at source rate gets huge). */
export const GIF_DEFAULT_FPS = 15;

export const CRF_QUALITIES: Record<CrfQualityId, string> = {
  best: 'Best',
  high: 'High',
  balanced: 'Balanced',
  small: 'Small',
};

/** Target file sizes in megabytes (1 MB = 1,000,000 bytes). */
export const SIZE_QUALITIES: Record<SizeQualityId, { label: string; megabytes: number }> = {
  size10: { label: '≈ 10 MB (Discord)', megabytes: 10 },
  size25: { label: '≈ 25 MB', megabytes: 25 },
  size50: { label: '≈ 50 MB', megabytes: 50 },
};

export function isSizeQuality(quality: QualityId): quality is SizeQualityId {
  return quality in SIZE_QUALITIES;
}

/** `kbps` is the encode bitrate; null for Keep original and Remove audio. */
export const AUDIO_OPTIONS: Record<AudioId, { label: string; kbps: number | null }> = {
  keep: { label: 'Keep original', kbps: null },
  '256k': { label: 'AAC 256 kbps', kbps: 256 },
  '128k': { label: '128 kbps', kbps: 128 },
  '96k': { label: '96 kbps', kbps: 96 },
  none: { label: 'Remove audio', kbps: null },
};

/** Bitrate used when "Keep original" has to re-encode (a song, a non-AAC clip, or a non-AAC file type). */
export const KEEP_REENCODE_KBPS = { aac: 256, libopus: 160, libmp3lame: 192 } as const;

export type PresetId = 'quality' | 'discord' | 'discord10' | 'small' | 'gif';

export const PRESETS: Record<PresetId, { label: string; settings: ExportSettings }> = {
  quality: {
    label: 'Best quality',
    settings: { format: 'mp4', codec: 'h264', resolution: 'original', fps: 'original', quality: 'best', audio: 'keep' },
  },
  discord: {
    label: 'Discord (720p, small)',
    settings: { format: 'mp4', codec: 'h264', resolution: 'p720', fps: 'original', quality: 'small', audio: '96k' },
  },
  discord10: {
    label: 'Discord (under 10 MB)',
    settings: { format: 'mp4', codec: 'h264', resolution: 'p720', fps: 'original', quality: 'size10', audio: '96k' },
  },
  small: {
    label: 'Smallest (H.265, 720p)',
    settings: { format: 'mp4', codec: 'h265', resolution: 'p720', fps: 'original', quality: 'small', audio: '96k' },
  },
  gif: {
    label: 'GIF (480p)',
    settings: { format: 'gif', codec: 'h264', resolution: 'p480', fps: '15', quality: 'balanced', audio: 'none' },
  },
};

export const DEFAULT_PRESET: PresetId = 'quality';

export function isPresetId(value: string): value is PresetId {
  return value in PRESETS;
}

export function isFormatId(value: string): value is FormatId {
  return value in FORMATS;
}
export function isFpsId(value: string): value is FpsId {
  return value in FPS_OPTIONS;
}
export function isCodecId(value: string): value is CodecId {
  return value in CODECS;
}
export function isResolutionId(value: string): value is ResolutionId {
  return value in RESOLUTIONS;
}
export function isQualityId(value: string): value is QualityId {
  return value in CRF_QUALITIES || value in SIZE_QUALITIES;
}
export function isAudioId(value: string): value is AudioId {
  return value in AUDIO_OPTIONS;
}

/** The preset whose menus all match `settings`, or 'custom' when none does. */
export function matchPreset(settings: ExportSettings): PresetId | 'custom' {
  for (const [id, preset] of Object.entries(PRESETS) as Array<[PresetId, (typeof PRESETS)[PresetId]]>) {
    const p = preset.settings;
    if (
      p.format === settings.format &&
      p.codec === settings.codec &&
      p.resolution === settings.resolution &&
      p.fps === settings.fps &&
      p.quality === settings.quality &&
      p.audio === settings.audio
    ) {
      return id;
    }
  }
  return 'custom';
}

export function containerOf(settings: ExportSettings): Container {
  return settings.format;
}
