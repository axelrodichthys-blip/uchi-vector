// Rulers (top/left canvases) in document units; dragging from a ruler creates a guide.
import type { Editor } from '../editor/editor';
import { toUnit } from '../model/units';

const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];

export class Rulers {
  constructor(private ed: Editor, private top: HTMLCanvasElement, private left: HTMLCanvasElement, private onGuideDrag: (axis: 'x' | 'y', e: PointerEvent) => void) {
    top.addEventListener('pointerdown', (e) => { e.preventDefault(); this.onGuideDrag('y', e); });
    left.addEventListener('pointerdown', (e) => { e.preventDefault(); this.onGuideDrag('x', e); });
    top.addEventListener('dblclick', () => { ed.page.guides.y.push(0); ed.commit(); ed.emit('overlay'); });
    left.addEventListener('dblclick', () => { ed.page.guides.x.push(0); ed.commit(); ed.emit('overlay'); });
  }

  draw(cursor?: { x: number; y: number }) {
    this.drawOne(this.top, 'h', cursor);
    this.drawOne(this.left, 'v', cursor);
  }

  private drawOne(c: HTMLCanvasElement, dir: 'h' | 'v', cursor?: { x: number; y: number }) {
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#fafafa'; g.fillRect(0, 0, W, H);
    const ed = this.ed, u = ed.unit;
    const z = ed.view.zoom; // px per mm
    const mmPerUnit = 1 / toUnit(1, u);
    const pxPerUnit = z * mmPerUnit;
    const major = STEPS.find((s) => s * pxPerUnit >= 60) ?? 5000;
    const minorDiv = major / (String(major).startsWith('5') ? 5 : major >= 1 && String(major).startsWith('2') ? 4 : 10);
    const len = dir === 'h' ? W : H;
    const pan = dir === 'h' ? ed.view.panX : ed.view.panY;
    const pageLen = dir === 'h' ? ed.page.w : ed.page.h;
    // page extent highlight
    const p0 = pan, p1 = pan + pageLen * z;
    g.fillStyle = '#ffffff';
    if (dir === 'h') g.fillRect(p0, 0, p1 - p0, H); else g.fillRect(0, p0, W, p1 - p0);
    g.strokeStyle = '#9aa1a9'; g.fillStyle = '#5f6670'; g.lineWidth = 1;
    g.font = '9px system-ui, sans-serif';
    const startU = Math.floor((-pan / pxPerUnit) / minorDiv) * minorDiv;
    const endU = (len - pan) / pxPerUnit;
    g.beginPath();
    for (let v = startU; v <= endU; v += minorDiv) {
      const pos = Math.round(pan + v * pxPerUnit) + 0.5;
      const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6;
      const isHalf = !isMajor && Math.abs((v * 2) / major - Math.round((v * 2) / major)) < 1e-6;
      const tick = isMajor ? 18 : isHalf ? 8 : 4;
      const size = dir === 'h' ? H : W;
      if (dir === 'h') { g.moveTo(pos, size); g.lineTo(pos, size - tick); } else { g.moveTo(size, pos); g.lineTo(size - tick, pos); }
      if (isMajor) {
        const label = String(Math.round(v * 1000) / 1000);
        if (dir === 'h') g.fillText(label, pos + 2, 9);
        else { g.save(); g.translate(9, pos + 2); g.rotate(-Math.PI / 2); g.textAlign = 'right'; g.fillText(label, 0, 0); g.restore(); }
      }
    }
    g.stroke();
    // cursor marker
    if (cursor) {
      g.strokeStyle = '#db3a5d'; g.beginPath();
      if (dir === 'h') { g.moveTo(cursor.x + 0.5, 0); g.lineTo(cursor.x + 0.5, H); } else { g.moveTo(0, cursor.y + 0.5); g.lineTo(W, cursor.y + 0.5); }
      g.stroke();
    }
    g.strokeStyle = '#dcdfe3'; g.beginPath();
    if (dir === 'h') { g.moveTo(0, H - 0.5); g.lineTo(W, H - 0.5); } else { g.moveTo(W - 0.5, 0); g.lineTo(W - 0.5, H); }
    g.stroke();
    if (dir === 'h') { g.fillStyle = '#7b828b'; g.font = '9px system-ui'; }
  }
}
