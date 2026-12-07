/**
 * The live parity gate's waits and its zoom verdict (the live parity smoke in main.ts). Pure: tested without Electron.
 *
 * The gate reads what the editor shows once it has settled, not after a fixed sleep. A zoom restyles the text at once, but
 * the change bar takes CodeMirror two rendering frames to follow: in the first, the zoom plugin sees its em box resize and
 * swaps a theme compartment (theme.mjs); in the second, CodeMirror measures the lines and redraws the gutter. A hidden smoke
 * window can render frames seldom (CI's Linux run, under xvfb, had not rendered two of them 300 ms after the zoom), so the
 * gate counts frames up to a bound instead.
 */

/** How long the gate waits for a reading to settle before it judges what it has. */
export const SETTLE_MS = 2000;

export type Settled<T> = { value: T; frames: number; ms: number };

/**
 * Read `read()` until `ok` holds of the reading, waiting `next()` between reads, for at most `ms`; then the last reading, how
 * many of the waits were rendering frames (`next()` resolved true) and how long it took. It only waits and reads, so a reading
 * that settles settled by itself. Self-contained (no outer names): the gate's page script runs it from its source.
 */
export async function settle<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, ms: number,
  next: () => Promise<boolean | void>, now: () => number = Date.now): Promise<Settled<T>> {
  const t0 = now();
  let value = await read(), frames = 0;
  while (!ok(value) && now() - t0 < ms) {
    if ((await next()) === true) frames++;
    value = await read();
  }
  return { value, frames, ms: Math.round(now() - t0) };
}

/** A line of the Live Preview editor and its change bar, as the gate reads them: font size and heights in CSS pixels. */
export type ZoomReading = { font: number; line: number; bar: number };

/**
 * What is wrong after the editor zoom went from `z0` to `z1`, read before (`at0`) and after (`at1`): the zoom changed, it
 * reached the text, and the change bar is the zoomed line's height (the line having grown or shrunk with the zoom). Empty when
 * all is well. Self-contained: the page runs it from its source too, to know when the bar has followed.
 */
export function zoomProblems(z0: number, z1: number, at0: ZoomReading, at1: ZoomReading): string[] {
  const out: string[] = [];
  const ratio = z1 / z0;
  if (!(Number.isFinite(ratio) && ratio !== 1)) out.push(`the editor zoom did not change (${z0} → ${z1})`);
  else if (!(Math.abs(at1.font - at0.font * ratio) < 0.5)) out.push(`the editor zoom did not reach the text (${at0.font}px → ${at1.font}px at ×${ratio})`);
  if (!(Math.abs(at1.bar - at1.line) < 1.5 && (at1.line > at0.line) === (ratio > 1))) out.push('the change bar did not follow the zoomed line');
  return out;
}
