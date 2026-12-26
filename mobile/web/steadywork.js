// Measures the camera's movement away from the screen, so the app stays quick.
import { Tracker, steadyPath } from './steady.js';

let tracker;
onmessage = ({ data: { first, w, h, pixels, moves, strength } }) => {
  if (moves) return postMessage(steadyPath(moves, w, h, strength));
  if (first) tracker = new Tracker(w, h);
  postMessage(tracker.next(pixels));
};
