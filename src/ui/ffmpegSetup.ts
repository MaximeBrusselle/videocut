import { ffmpegAvailable, installFfmpeg, onFfmpegInstall, openFfmpegPage } from '../lib/backend';
import { $ } from '../lib/dom';

/** Offers to install FFmpeg when it is missing, so videos can be opened and exported. */
export function initFfmpegSetup(): void {
  const banner = $('ffmpeg-banner');
  const text = $('ffmpeg-text');
  const spinner = $('ffmpeg-spinner');
  const install = $<HTMLButtonElement>('ffmpeg-install');
  const manual = $<HTMLButtonElement>('ffmpeg-manual');

  manual.addEventListener('click', () => {
    openFfmpegPage().catch(() => {});
  });

  install.addEventListener('click', async () => {
    install.disabled = true;
    manual.hidden = true;
    spinner.hidden = false;
    text.textContent = 'Downloading FFmpeg (about 90 MB)…';
    const unlisten = await onFfmpegInstall((stage) => {
      if (stage === 'extracting') text.textContent = 'Installing FFmpeg…';
    });
    try {
      await installFfmpeg();
      banner.hidden = true;
    } catch (err) {
      text.textContent = `Installing FFmpeg failed: ${String(err)}`;
      install.textContent = 'Try again';
      install.disabled = false;
      manual.hidden = false;
    } finally {
      unlisten();
      spinner.hidden = true;
    }
  });

  ffmpegAvailable()
    .then((ok) => {
      if (ok) return;
      text.textContent = 'Videocut needs FFmpeg to open and export videos.';
      banner.hidden = false;
    })
    .catch(() => {});
}
