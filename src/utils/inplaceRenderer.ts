export interface TranslatedOcrBlock {
  id: number;
  original: string;
  translated: string;
  x: number;
  y: number;
  w: number;
  h: number;
  line_count: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 255;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function sampleBoxColors(
  imgData: ImageData,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): {
  bgTop: [number, number, number];
  bgBottom: [number, number, number];
  fg: [number, number, number];
  isComplexBg: boolean;
} {
  const { width, height, data } = imgData;
  const topR: number[] = [];
  const topG: number[] = [];
  const topB: number[] = [];
  const botR: number[] = [];
  const botG: number[] = [];
  const botB: number[] = [];

  const sampleAt = (px: number, py: number): [number, number, number] => {
    const cx = Math.max(0, Math.min(width - 1, Math.round(px)));
    const cy = Math.max(0, Math.min(height - 1, Math.round(py)));
    const idx = (cy * width + cx) * 4;
    return [data[idx], data[idx + 1], data[idx + 2]];
  };

  const stepX = Math.max(1, Math.floor(rw / 24));
  const topY = Math.max(0, ry - 2);
  const botY = Math.min(height - 1, ry + rh + 2);

  for (let x = rx; x <= rx + rw; x += stepX) {
    const [tr, tg, tb] = sampleAt(x, topY);
    topR.push(tr);
    topG.push(tg);
    topB.push(tb);
    const [br, bg, bb] = sampleAt(x, botY);
    botR.push(br);
    botG.push(bg);
    botB.push(bb);
  }

  const bgTop: [number, number, number] = [median(topR), median(topG), median(topB)];
  const bgBottom: [number, number, number] = [median(botR), median(botG), median(botB)];
  const bgMid: [number, number, number] = [
    Math.round((bgTop[0] + bgBottom[0]) / 2),
    Math.round((bgTop[1] + bgBottom[1]) / 2),
    Math.round((bgTop[2] + bgBottom[2]) / 2),
  ];
  const bgLum = luminance(bgMid[0], bgMid[1], bgMid[2]);

  // Detect textured/game background via border variance
  let variance = 0;
  for (let i = 0; i < topR.length; i++) {
    variance += Math.abs(topR[i] - bgTop[0]) + Math.abs(topG[i] - bgTop[1]) + Math.abs(topB[i] - bgTop[2]);
  }
  const avgBorderDiff = topR.length > 0 ? variance / (topR.length * 3) : 0;
  const isComplexBg = avgBorderDiff > 22;

  // Sample interior pixels farthest from background to match original text color
  const candidates: Array<{ dist: number; r: number; g: number; b: number }> = [];
  const ixStep = Math.max(1, Math.floor(rw / 36));
  const iyStep = Math.max(1, Math.floor(rh / 18));
  for (let y = Math.max(0, Math.floor(ry)); y < Math.min(height, Math.ceil(ry + rh)); y += iyStep) {
    for (let x = Math.max(0, Math.floor(rx)); x < Math.min(width, Math.ceil(rx + rw)); x += ixStep) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const dist = Math.hypot(r - bgMid[0], g - bgMid[1], b - bgMid[2]);
      if (dist > 45) {
        candidates.push({ dist, r, g, b });
      }
    }
  }

  let fg: [number, number, number];
  if (candidates.length >= 6) {
    candidates.sort((a, b) => b.dist - a.dist);
    const top = candidates.slice(0, Math.max(4, Math.floor(candidates.length * 0.25)));
    fg = [
      median(top.map((c) => c.r)),
      median(top.map((c) => c.g)),
      median(top.map((c) => c.b)),
    ];
    if (Math.abs(luminance(fg[0], fg[1], fg[2]) - bgLum) < 70) {
      fg = bgLum > 140 ? [20, 22, 26] : [245, 247, 250];
    }
  } else {
    fg = bgLum > 140 ? [20, 22, 26] : [245, 247, 250];
  }

  return { bgTop, bgBottom, fg, isComplexBg };
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  const paragraphs = text.split("\n");

  for (const para of paragraphs) {
    if (!para) {
      lines.push("");
      continue;
    }
    let current = "";
    // Tokenize keeping Latin words together while allowing CJK characters to wrap cleanly
    const tokens = para.match(/([A-Za-z0-9_./:-]+\s*|\s+|.)/g) || [para];
    for (const token of tokens) {
      const test = current + token;
      if (ctx.measureText(test).width <= maxWidth || current.length === 0) {
        current = test;
      } else {
        lines.push(current.trimEnd());
        current = token.trimStart();
      }
    }
    if (current) lines.push(current.trimEnd());
  }

  return lines.length > 0 ? lines : [text];
}

function fitFontAndWrap(
  ctx: CanvasRenderingContext2D,
  text: string,
  boxW: number,
  boxH: number,
  lineCountHint: number,
  fontFamily: string
): { fontSize: number; lineHeight: number; lines: string[] } {
  const safeW = Math.max(24, boxW);
  const safeH = Math.max(14, boxH);
  const estLineH = safeH / Math.max(1, lineCountHint);

  const minSize = Math.max(10, Math.min(13, Math.floor(estLineH * 0.65)));
  const maxSize = Math.max(minSize, Math.min(Math.floor(estLineH * 1.15), Math.floor(safeH * 0.92), 72));

  let bestSize = minSize;
  let bestLines = [text];

  let lo = minSize;
  let hi = maxSize;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    ctx.font = `500 ${mid}px ${fontFamily}`;
    const lines = wrapText(ctx, text, safeW);
    const lh = mid * 1.24;
    const totalH = lines.length * lh;
    const widest = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);

    if (totalH <= safeH * 1.06 && widest <= safeW * 1.02) {
      bestSize = mid;
      bestLines = lines;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  ctx.font = `500 ${bestSize}px ${fontFamily}`;
  return {
    fontSize: bestSize,
    lineHeight: bestSize * 1.24,
    lines: bestLines,
  };
}

/**
 * Industry-standard 1:1 native-DPI in-place translation renderer:
 * Preserves exact original screenshot resolution & aspect ratio (even 12:1 ultra-wide strips),
 * erases source text using sampled local background color, and renders razor-sharp native OS typography.
 */
export async function renderInplaceTranslatedImage(
  sourceImageUrl: string,
  blocks: TranslatedOcrBlock[]
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("无法加载原图用于原位渲染"));
    el.src = sourceImageUrl;
  });

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D 上下文不可用");

  ctx.drawImage(img, 0, 0, width, height);
  const imgData = ctx.getImageData(0, 0, width, height);

  const fontFamily =
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif';

  for (const block of blocks) {
    if (!block.translated.trim()) continue;
    const rx = Math.max(0, block.x * width);
    const ry = Math.max(0, block.y * height);
    const rw = Math.min(width - rx, block.w * width);
    const rh = Math.min(height - ry, block.h * height);
    if (rw < 6 || rh < 6) continue;

    const { bgTop, bgBottom, fg, isComplexBg } = sampleBoxColors(imgData, rx, ry, rw, rh);

    // Slightly pad erase box so ascenders/descenders and italic overhangs are cleanly removed
    const padX = Math.max(3, Math.round(rh * 0.06));
    const padY = Math.max(2, Math.round(rh * 0.08));
    const ex = Math.max(0, rx - padX);
    const ey = Math.max(0, ry - padY);
    const ew = Math.min(width - ex, rw + padX * 2);
    const eh = Math.min(height - ey, rh + padY * 2);

    ctx.save();
    const grad = ctx.createLinearGradient(ex, ey, ex, ey + eh);
    grad.addColorStop(0, `rgb(${bgTop[0]}, ${bgTop[1]}, ${bgTop[2]})`);
    grad.addColorStop(1, `rgb(${bgBottom[0]}, ${bgBottom[1]}, ${bgBottom[2]})`);
    ctx.fillStyle = grad;
    if (isComplexBg) {
      ctx.shadowColor = `rgba(${bgTop[0]}, ${bgTop[1]}, ${bgTop[2]}, 0.75)`;
      ctx.shadowBlur = 4;
    }
    ctx.beginPath();
    const radius = Math.min(5, eh * 0.16);
    ctx.roundRect(ex, ey, ew, eh, radius);
    ctx.fill();
    ctx.shadowBlur = 0;

    // Render crisp translated text inside the exact original bounding box
    const { fontSize, lineHeight, lines } = fitFontAndWrap(
      ctx,
      block.translated,
      ew - 4,
      eh - 2,
      block.line_count,
      fontFamily
    );

    ctx.font = `500 ${fontSize}px ${fontFamily}`;
    ctx.fillStyle = `rgb(${fg[0]}, ${fg[1]}, ${fg[2]})`;
    if (isComplexBg) {
      const fgLum = luminance(fg[0], fg[1], fg[2]);
      ctx.shadowColor = fgLum > 128 ? "rgba(0,0,0,0.45)" : "rgba(255,255,255,0.45)";
      ctx.shadowBlur = 2;
    }
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";

    const totalTextH = lines.length * lineHeight;
    let cursorY = ey + (eh - totalTextH) / 2 + lineHeight / 2;
    const textX = ex + 2;

    for (const line of lines) {
      ctx.fillText(line, textX, cursorY);
      cursorY += lineHeight;
    }
    ctx.restore();
  }

  return canvas.toDataURL("image/png");
}
