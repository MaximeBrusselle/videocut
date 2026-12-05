import { $ } from '../lib/dom';

const KEY = 'videocut-side-width';
const DEFAULT_WIDTH = 340;
const MIN_WIDTH = 280;
const MIN_MAIN = 480;

/** Drag handle between the editor and the side panel. The panel width is remembered. */
export function initSplitter(): void {
  const workspace = $('workspace');
  const splitter = $('splitter');

  const limit = (width: number): number => {
    const max = Math.max(MIN_WIDTH, workspace.clientWidth - splitter.offsetWidth - MIN_MAIN);
    return Math.round(Math.min(Math.max(width, MIN_WIDTH), max));
  };
  const apply = (width: number, save = true): number => {
    const clamped = limit(width);
    workspace.style.setProperty('--side-w', `${clamped}px`);
    splitter.setAttribute('aria-valuenow', String(clamped));
    if (save) localStorage.setItem(KEY, String(clamped));
    return clamped;
  };
  const current = (): number => $('side-panel').getBoundingClientRect().width;

  const stored = Number(localStorage.getItem(KEY));
  apply(Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_WIDTH, false);
  // Keep the panel inside its limits when the window shrinks.
  new ResizeObserver(() => apply(current(), false)).observe(workspace);

  let drag: { x: number; width: number } | null = null;
  splitter.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    splitter.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, width: current() };
    splitter.classList.add('dragging');
  });
  splitter.addEventListener('pointermove', (event) => {
    // Dragging left makes the panel wider.
    if (drag && splitter.hasPointerCapture(event.pointerId)) apply(drag.width + (drag.x - event.clientX));
  });
  const release = () => {
    drag = null;
    splitter.classList.remove('dragging');
  };
  splitter.addEventListener('pointerup', release);
  splitter.addEventListener('pointercancel', release);
  splitter.addEventListener('dblclick', () => apply(DEFAULT_WIDTH));
  splitter.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 60 : 20;
    if (event.key === 'ArrowLeft') apply(current() + step);
    else if (event.key === 'ArrowRight') apply(current() - step);
    else if (event.key === 'Home') apply(DEFAULT_WIDTH);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
}
