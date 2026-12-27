export interface LabelCandidate {
  id: string;
  dot: number;
  width: number;
  forced: boolean;
  // a label that stands out may sit on a faded dot
  overFaded: boolean;
}

export interface PlacedLabel {
  id: string;
  x: number;
  y: number;
}

export const LABEL_SIZE = 12;
// a new label needs this much extra room, so a pair that barely touches doesn't blink
const ENTER_GAP = 4;
const EDGE = 4;
// how long a label stays away after losing its place, so one passing dot doesn't make it blink
export const REST_MS = 350;

// screen pixels throughout; dots holds x, y, radius per dot (negative radius: a faded dot), and lastSpots is replaced with this frame's choices (negative: resting until that time)
export function placeLabels(
  candidates: LabelCandidate[],
  dots: Float64Array,
  dotCount: number,
  view: { left: number; top: number; right: number; bottom: number },
  lastSpots: Map<string, number>,
  limit: number,
  now: number,
): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  const boxes: number[] = [];
  const spots = new Map<string, number>();

  const isFree = (l: number, t: number, r: number, b: number, own: number, overFaded: boolean) => {
    for (let i = 0; i < boxes.length; i += 4) {
      if (l < boxes[i + 2] && r > boxes[i] && t < boxes[i + 3] && b > boxes[i + 1]) return false;
    }
    for (let i = 0; i < dotCount; i++) {
      if (i === own) continue;
      if (dots[i * 3 + 2] < 0 && overFaded) continue;
      const x = dots[i * 3], y = dots[i * 3 + 1], rad = Math.abs(dots[i * 3 + 2]) + 1;
      if (l < x + rad && r > x - rad && t < y + rad && b > y - rad) return false;
    }
    return true;
  };

  let unforced = 0;
  for (const c of candidates) {
    const x = dots[c.dot * 3], y = dots[c.dot * 3 + 1], rad = Math.abs(dots[c.dot * 3 + 2]);
    const half = c.width / 2;
    const known = lastSpots.get(c.id);
    if (known !== undefined && known < 0 && !c.forced) {
      if (-known > now) {
        spots.set(c.id, known);
        continue;
      }
    }
    const last = known !== undefined && known >= 0 ? known : undefined;
    let chosen = -1, cx = 0, cy = 0;
    for (let k = 0; k < 4 && chosen < 0 && (c.forced || unforced < limit); k++) {
      // the spot used last frame goes first, so a label only moves when it has to
      const spot = last === undefined ? k : k === 0 ? last : k === last ? 0 : k;
      cx = spot === 2 ? x + rad + 5 + half : spot === 3 ? x - rad - 5 - half : x;
      cy = spot === 0 ? y + rad + LABEL_SIZE + 2 : spot === 1 ? y - rad - 5 : y + LABEL_SIZE * 0.35;
      const gap = spot === last ? 0 : ENTER_GAP;
      const l = cx - half - 2, r = cx + half + 2, t = cy - LABEL_SIZE * 0.85, b = cy + LABEL_SIZE * 0.25;
      const inView = l > view.left + EDGE && r < view.right - EDGE && t > view.top + EDGE && b < view.bottom - EDGE;
      if (inView && isFree(l - gap, t - gap, r + gap, b + gap, c.dot, c.overFaded)) chosen = spot;
    }
    if (chosen < 0) {
      if (!c.forced) {
        if (last !== undefined) spots.set(c.id, -(now + REST_MS));
        continue;
      }
      chosen = 0;
      cx = Math.max(view.left + half + 6, Math.min(view.right - half - 6, x));
      cy = y + rad + LABEL_SIZE + 2;
    }
    if (!c.forced) unforced++;
    spots.set(c.id, chosen);
    boxes.push(cx - half - 2, cy - LABEL_SIZE * 0.85, cx + half + 2, cy + LABEL_SIZE * 0.25);
    placed.push({ id: c.id, x: cx, y: cy });
  }

  lastSpots.clear();
  spots.forEach((spot, id) => lastSpots.set(id, spot));
  return placed;
}
