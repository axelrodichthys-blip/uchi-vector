import { mul, rotate, translate, type Mat } from './geom';

export interface BoxLike { x: number; y: number; w: number; h: number; rot: number; flip?: boolean }

/** local box coordinates ([0,w]x[0,h]) -> world */
export function boxMatrix(s: BoxLike): Mat {
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
  let m = mul(translate(cx, cy), rotate(s.rot));
  if (s.flip) m = mul(m, [1, 0, 0, -1, 0, 0]);
  return mul(m, translate(-s.w / 2, -s.h / 2));
}
