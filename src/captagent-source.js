// HyGround as a source for CaptAgent's studio way in: the stage's canvas, recorded here in
// this window into the suite's shared capture store, started and stopped from CaptAgent
// (https://www.fentonia.com/captagent/, or /captagent/ on the dev origin) or from any app on
// its channel. The engine is CaptAgent's own (~/audio/captagent/lib, the `captagent` alias
// in vite.config.mjs); see ~/audio/captagent/docs/plan.md and lib/studio.js there.
//
// The picture is the canvas as the browser presents it, up to 30 frames a second, at the
// stage's size when the take starts. Picture only: the sound of a take is LJam's capture.
import { hostStudio } from 'captagent/studio.js';

/**
 * `getCanvas()` returns the stage's canvas of the moment; `onState({ recording, seconds, error })`
 * follows the take, whoever started it. Returns the host (start(), stop(), close()), or null.
 */
export function hostCaptAgent (getCanvas, onState) {
  if (typeof BroadcastChannel === 'undefined' || typeof MediaRecorder === 'undefined') return null;
  return hostStudio({
    app: 'hyg',
    label: 'HyGround',
    getStream () {
      const canvas = getCanvas();
      if (!canvas || !canvas.captureStream) throw new Error('the stage has no canvas yet');
      return canvas.captureStream(30);
    },
    release (stream) { if (stream) for (const t of stream.getTracks()) t.stop(); },
    onState,
    capture: { videoBitsPerSecond: 12000000 },
  });
}
