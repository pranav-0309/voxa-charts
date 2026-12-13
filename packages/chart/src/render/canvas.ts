// Canvas 2D renderer. Draws one pre-projected Frame and owns nothing: no DOM
// reads, no globals, no state between calls — only the passed context + frame.
// CandleFrame o/h/l/c are already projected pixel y values (the Frame carries
// screen coordinates only; there is no price scale in this layer).

import type {
  CandleFrame,
  Frame,
  PaneFrame,
  Rect,
  SeriesFrame,
} from "../core/frame-types.ts";

const AXIS_FONT = "10px -apple-system, Segoe UI, sans-serif";
const LEGEND_FONT = "11px -apple-system, Segoe UI, sans-serif";

/** Round to the device grid, then offset half a device px (crisp hairlines). */
function snap(v: number, dpr: number): number {
  return (Math.round(v * dpr) + 0.5) / dpr;
}

/** Rect as a subpath (one path can batch many rects before a single fill). */
function rectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2);
  ctx.lineTo(x + rr, y + h);
  ctx.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI);
  ctx.lineTo(x, y + rr);
  ctx.arc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5);
  ctx.closePath();
}

/** 45° hatch lines every `spacing` px; caller clips to the target rect. */
function hatchPath(ctx: CanvasRenderingContext2D, r: Rect, spacing: number): void {
  for (let i = -r.h; i < r.w; i += spacing) {
    ctx.moveTo(r.x + i, r.y + r.h);
    ctx.lineTo(r.x + i + r.h, r.y);
  }
}

function fillLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  align: "left" | "right" | "center",
  font: string = AXIS_FONT,
): void {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
}

/** 2-6 decimals by magnitude: 1234.5 -> 1234.50, 0.123456 -> 0.123456. */
function formatLast(v: number): string {
  const a = Math.abs(v);
  return v.toFixed(a >= 100 ? 2 : a >= 1 ? 4 : 6);
}

function formatPct(v: number): string {
  return (v >= 0 ? "+" : "") + v.toFixed(1) + "%";
}

/** Most common positive x step of a polyline (rounded to kill float noise). */
function modalDx(points: { x: number; y: number }[]): number {
  const counts = new Map<number, number>();
  let best = 0;
  let bestCount = 0;
  let prev: { x: number; y: number } | null = null;
  for (const p of points) {
    if (prev !== null) {
      const dx = Math.round((p.x - prev.x) * 1000) / 1000;
      if (dx > 0) {
        const n = (counts.get(dx) ?? 0) + 1;
        counts.set(dx, n);
        if (n > bestCount) {
          bestCount = n;
          best = dx;
        }
      }
    }
    prev = p;
  }
  return best;
}

/**
 * Histogram baseline: points carry pixels, not values, so the y of value 0 is
 * only determinable through the pane's zero tick label; else the pane bottom.
 */
function zeroBaseline(pane: PaneFrame | undefined, rect: Rect): number {
  for (const t of pane?.axisY ?? []) {
    const clean = t.label.replace(/[%\s,]/g, "");
    if (clean !== "" && Number(clean) === 0 && t.pos > rect.y && t.pos < rect.y + rect.h) {
      return t.pos;
    }
  }
  return rect.y + rect.h;
}

export function drawFrame(ctx: CanvasRenderingContext2D, frame: Frame): void {
  const { w, h, dpr, colors, plot } = frame;

  // 1. one transform, one opaque fill (transparent clears flicker)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, w, h);

  // 2. pane surfaces (indicator panes only) + 1px borders
  ctx.lineWidth = 1;
  for (const pane of frame.panes) {
    const r = pane.rect;
    if (pane.kind === "indicator") {
      ctx.fillStyle = colors.surface;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    const x0 = snap(r.x, dpr);
    const y0 = snap(r.y, dpr);
    ctx.strokeStyle = colors.axis;
    ctx.beginPath();
    rectPath(ctx, x0, y0, snap(r.x + r.w, dpr) - x0, snap(r.y + r.h, dpr) - y0);
    ctx.stroke();
  }

  // 3. grid — one batched path per pane, clipped to the pane
  ctx.strokeStyle = colors.grid;
  for (const pane of frame.panes) {
    const r = pane.rect;
    ctx.save();
    ctx.beginPath();
    rectPath(ctx, r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.beginPath();
    for (const t of pane.axisY) {
      const y = snap(t.pos, dpr);
      ctx.moveTo(r.x, y);
      ctx.lineTo(r.x + r.w, y);
    }
    for (const t of frame.axisX) {
      const x = snap(t.pos, dpr);
      ctx.moveTo(x, r.y);
      ctx.lineTo(x, r.y + r.h);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 4. candles — one path per color for wicks, one per color for bodies.
  // Clipped to the plot like series: an eased domain can park a wick outside it.
  ctx.save();
  ctx.beginPath();
  rectPath(ctx, plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  for (const up of [true, false]) {
    ctx.strokeStyle = up ? colors.up : colors.down;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const c of frame.candles) {
      if (c.up !== up) continue;
      const xc = snap(c.x + Math.max(c.w, 1) / 2, dpr);
      ctx.moveTo(xc, c.h);
      ctx.lineTo(xc, c.l);
    }
    ctx.stroke();
  }
  for (const up of [true, false]) {
    ctx.fillStyle = up ? colors.up : colors.down;
    ctx.beginPath();
    for (const c of frame.candles) {
      if (c.up !== up) continue;
      const bw = Math.max(c.w, 1);
      const y0 = Math.min(c.o, c.c);
      const y1 = Math.max(c.o, c.c, y0 + 1); // flat bodies stay visible
      rectPath(ctx, c.x, y0, bw, y1 - y0);
    }
    ctx.fill();
  }
  ctx.restore();

  // 5. series — comparisons + indicators, clipped to their pane (above candles)
  for (const s of frame.series) {
    const pane = frame.panes[s.pane];
    const r = pane?.rect ?? plot;
    ctx.save();
    ctx.beginPath();
    rectPath(ctx, r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = s.width;
    if (s.kind === "histogram") {
      const base = zeroBaseline(pane, r);
      const bw = Math.max(s.width, 1);
      ctx.beginPath();
      for (const p of s.points) {
        const y0 = Math.min(p.y, base);
        const y1 = Math.max(p.y, base);
        rectPath(ctx, p.x - bw / 2, y0, bw, Math.max(y1 - y0, 1));
      }
      ctx.fill();
    } else {
      // break (do not interpolate) across big x gaps or backwards x
      const modal = modalDx(s.points);
      ctx.beginPath();
      let prev: { x: number; y: number } | null = null;
      for (const p of s.points) {
        const brk = prev !== null && (p.x < prev.x || (modal > 0 && p.x - prev.x > modal * 2));
        if (prev === null || brk) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
        prev = p;
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // 6. overlays
  for (const o of frame.overlays) {
    switch (o.kind) {
      case "gap": {
        const color = o.loud ? colors.gapLoud : colors.gapQuiet;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.save();
        ctx.beginPath();
        rectPath(ctx, o.rect.x, o.rect.y, o.rect.w, o.rect.h);
        ctx.clip();
        ctx.beginPath();
        hatchPath(ctx, o.rect, 6);
        ctx.stroke();
        ctx.restore();
        ctx.beginPath();
        rectPath(ctx, o.rect.x, o.rect.y, o.rect.w, o.rect.h);
        ctx.stroke();
        if (o.count > 0) {
          // count pill at the plot top: the band is only min(barW,10) px wide,
          // so the number lives above it, sized to the text and clamped into the plot
          const text = String(o.count);
          ctx.font = AXIS_FONT;
          const pw = ctx.measureText(text).width + 8;
          const px = Math.min(
            Math.max(o.rect.x + o.rect.w / 2 - pw / 2, plot.x),
            plot.x + plot.w - pw,
          );
          const py = plot.y + 4;
          ctx.globalAlpha = 0.92;
          ctx.fillStyle = colors.surface;
          ctx.beginPath();
          roundRectPath(ctx, px, py, pw, 14, 3);
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.beginPath();
          roundRectPath(ctx, px, py, pw, 14, 3);
          ctx.stroke();
          fillLabel(ctx, text, px + pw / 2, py + 7, colors.text, "center");
        }
        break;
      }
      case "stale": {
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = colors.stale;
        ctx.fillRect(o.rect.x, o.rect.y, o.rect.w, o.rect.h);
        ctx.globalAlpha = 1;
        break;
      }
      case "flash": {
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = colors.flash;
        ctx.fillRect(o.rect.x, o.rect.y, o.rect.w, o.rect.h);
        ctx.globalAlpha = 1;
        break;
      }
      case "hline":
      case "session": {
        const y = snap(o.y, dpr);
        ctx.strokeStyle = o.color;
        ctx.lineWidth = o.kind === "hline" ? Math.max(o.width, 1) : 1;
        ctx.setLineDash(o.dash === "dashed" ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(plot.x, y);
        ctx.lineTo(plot.x + plot.w, y);
        ctx.stroke();
        ctx.setLineDash([]);
        if (o.label) {
          fillLabel(ctx, o.label, plot.x + plot.w - 4, y - 3, colors.textMuted, "right");
        }
        break;
      }
      case "vline": {
        const x = snap(o.x, dpr);
        ctx.strokeStyle = o.color;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x, plot.y);
        ctx.lineTo(x, plot.y + plot.h);
        ctx.stroke();
        ctx.setLineDash([]);
        if (o.label) {
          // left of the line when there is room, right of it at the plot edge;
          // below the candles so the top-left legend never covers it
          const left = o.x - plot.x > 90;
          fillLabel(
            ctx,
            o.label,
            left ? x - 4 : x + 4,
            plot.y + plot.h - 8,
            o.color,
            left ? "right" : "left",
          );
        }
        break;
      }
      case "zone": {
        ctx.fillStyle = o.fill;
        ctx.fillRect(o.rect.x, o.rect.y, o.rect.w, o.rect.h);
        ctx.strokeStyle = o.stroke ?? o.fill;
        ctx.lineWidth = 1;
        ctx.setLineDash(o.dash === "dashed" ? [4, 4] : []);
        ctx.beginPath();
        rectPath(ctx, o.rect.x, o.rect.y, o.rect.w, o.rect.h);
        ctx.stroke();
        ctx.setLineDash([]);
        if (o.label) {
          fillLabel(ctx, o.label, o.rect.x + 4, o.rect.y + 10, colors.textMuted, "left");
        }
        break;
      }
      case "marker": {
        ctx.fillStyle = o.color;
        ctx.beginPath();
        if (o.side === "info") {
          ctx.moveTo(o.x, o.y - 5);
          ctx.lineTo(o.x + 5, o.y);
          ctx.lineTo(o.x, o.y + 5);
          ctx.lineTo(o.x - 5, o.y);
        } else if (o.side === "buy") {
          ctx.moveTo(o.x, o.y - 6);
          ctx.lineTo(o.x + 5, o.y + 4);
          ctx.lineTo(o.x - 5, o.y + 4);
        } else {
          ctx.moveTo(o.x, o.y + 6);
          ctx.lineTo(o.x + 5, o.y - 4);
          ctx.lineTo(o.x - 5, o.y - 4);
        }
        ctx.closePath();
        ctx.fill();
        if (o.label) {
          fillLabel(ctx, o.label, o.x + 8, o.y, colors.textMuted, "left");
        }
        break;
      }
    }
  }

  // 7. crosshair — dashed, snapped, vertical across all panes
  const cross = frame.crosshair;
  if (cross) {
    const cx = snap(cross.x, dpr);
    const cy = snap(cross.y, dpr);
    const top = frame.panes[0]?.rect ?? plot;
    const bottom = frame.panes[frame.panes.length - 1]?.rect ?? plot;
    ctx.save();
    ctx.strokeStyle = colors.crosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(cx, top.y);
    ctx.lineTo(cx, bottom.y + bottom.h);
    ctx.moveTo(plot.x, cy);
    ctx.lineTo(plot.x + plot.w, cy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 8. price axis + last price tag (greyed while a stale overlay is up)
  for (const t of frame.axisY) {
    fillLabel(ctx, t.label, plot.x + plot.w + 6, t.pos, colors.textMuted, "left");
  }
  const lastCandle: CandleFrame | undefined = frame.candles[frame.candles.length - 1];
  const primaryLast = [...frame.legend].reverse().find((it) => it.primary && it.last !== undefined);
  const tagValue = primaryLast?.last ?? lastCandle?.c;
  if (lastCandle && tagValue !== undefined) {
    const text = formatLast(tagValue);
    ctx.font = AXIS_FONT;
    const tagW = ctx.measureText(text).width + 10;
    const tx = w - tagW;
    const ty = lastCandle.c - 8;
    ctx.fillStyle = frame.overlays.some((o) => o.kind === "stale")
      ? colors.stale
      : lastCandle.up ? colors.up : colors.down;
    ctx.beginPath();
    roundRectPath(ctx, tx, ty, tagW, 16, 3);
    ctx.fill();
    fillLabel(ctx, text, tx + tagW / 2, lastCandle.c, colors.background, "center");
  }

  // 9. x axis under the last pane
  const bottom = frame.panes[frame.panes.length - 1]?.rect ?? plot;
  for (const t of frame.axisX) {
    fillLabel(ctx, t.label, t.pos, bottom.y + bottom.h + 14, colors.textMuted, "center");
  }

  // 10. legend — compact pills, top-left inside the plot, max 4
  let ly = plot.y + 8;
  for (const item of frame.legend.slice(0, 4)) {
    const parts: string[] = [item.symbol];
    if (item.last !== undefined) parts.push(formatLast(item.last));
    if (item.changePct !== undefined) parts.push(formatPct(item.changePct));
    if (item.beta !== undefined) parts.push(item.beta === null ? "β n/a" : `β ${item.beta.toFixed(2)}`);
    if (item.note !== undefined) parts.push(item.note);
    const font = item.primary ? "bold " + LEGEND_FONT : LEGEND_FONT;
    const text = parts.join("  ");
    ctx.font = font;
    const pw = 16 + ctx.measureText(text).width + 8;
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = colors.legendBackground;
    ctx.beginPath();
    roundRectPath(ctx, plot.x + 8, ly, pw, 18, 4);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = item.color;
    ctx.fillRect(plot.x + 14, ly + 6, 6, 6);
    fillLabel(ctx, text, plot.x + 24, ly + 9, colors.text, "left", font);
    ly += 22;
  }
}
