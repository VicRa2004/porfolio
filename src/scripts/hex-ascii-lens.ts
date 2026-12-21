// Motor interactivo de lente y vista ASCII en tiempo real para la escultura hexagonal del Hero.
// Muestrea la luminancia y los bordes reales de la imagen activa (tema claro u oscuro) en un
// canvas fuera de pantalla y proyecta caracteres ASCII nítidos sin dependencias externas ni consumo
// de CPU en reposo.

const ASCII_RAMP = ' ·.:-=+*#%';
const LENS_MAX_RADIUS = 96;
const SHIMMER_RADIUS = 115;

type Mode = 'lens' | 'ascii';

interface Palette {
  bg: string;
  ink: string;
  muted: string;
  subtle: string;
  accent: string;
  accentStrong: string;
  isDark: boolean;
}

interface Cell {
  glyph: string;
  strength: number; // [0..1]
  isAccent: boolean;
}

interface SampledGrid {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  cells: Cell[];
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

function readPalette(): Palette {
  const styles = getComputedStyle(document.documentElement);
  const get = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  const isDark = document.documentElement.dataset.theme === 'dark';

  return {
    bg: get('--bg', isDark ? '#0e0c12' : '#f7f6f3'),
    ink: get('--ink', isDark ? '#eeeaf4' : '#17141f'),
    muted: get('--muted', isDark ? '#a39dae' : '#5d5868'),
    subtle: get('--subtle', isDark ? '#7a7486' : '#858091'),
    accent: get('--accent', isDark ? '#b39bff' : '#6d28d9'),
    accentStrong: get('--accent-strong', isDark ? '#cbbaff' : '#5b21b6'),
    isDark,
  };
}

function getFontFamily(): string {
  const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim();
  return mono || 'ui-monospace, SFMono-Regular, Menlo, monospace';
}

function sampleImageToGrid(
  img: HTMLImageElement,
  width: number,
  height: number,
  isDark: boolean,
): SampledGrid | null {
  if (!img.complete || img.naturalWidth === 0 || width <= 0 || height <= 0) return null;

  const cellW = clamp(width / 60, 5.8, 7.8);
  const cellH = cellW * 1.36;
  const cols = Math.max(24, Math.floor(width / cellW));
  const rows = Math.max(18, Math.floor(height / cellH));

  // Muestreamos a 2x para detectar bordes finos con Sobel 3x3 sin perder aristas iluminadas
  const sw = cols * 2;
  const sh = rows * 2;
  const offscreen = document.createElement('canvas');
  offscreen.width = sw;
  offscreen.height = sh;
  const offCtx = offscreen.getContext('2d', { willReadFrequently: true });
  if (!offCtx) return null;

  // Usa la forma de 5 argumentos para evitar desfases de `srcset`/densidad en Chromium con `<Image>`
  offCtx.drawImage(img, 0, 0, sw, sh);

  let data: Uint8ClampedArray;
  try {
    data = offCtx.getImageData(0, 0, sw, sh).data;
  } catch {
    return null;
  }

  const luma = new Float32Array(sw * sh);
  const chromaAccent = new Uint8Array(sw * sh);

  for (let i = 0; i < sw * sh; i++) {
    const o = i * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    luma[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

    // Detecta la refracción violeta/lavanda del núcleo óptico
    const purpleSignal = b - g > 10 && (b >= r * 0.85 || r > g + 8);
    chromaAccent[i] = purpleSignal ? 1 : 0;
  }

  // Promedio de esquinas en el buffer 2x para aislar el fondo del estudio
  const cornerSamples = [
    luma[0],
    luma[1],
    luma[sw - 1],
    luma[sw - 2],
    luma[(sh - 1) * sw],
    luma[(sh - 1) * sw + 1],
    luma[sh * sw - 1],
    luma[sh * sw - 2],
  ];
  const bgLuma = cornerSamples.reduce((acc, v) => acc + v, 0) / cornerSamples.length;

  const lumaAt = (x: number, y: number) => luma[clamp(y, 0, sh - 1) * sw + clamp(x, 0, sw - 1)];

  const cells: Cell[] = new Array(cols * rows);
  const cx = (cols - 1) / 2;
  const cy = (rows - 1) / 2;
  const halfW = Math.max(1, cx);
  const halfH = Math.max(1, cy);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const radialDist = Math.hypot((c - cx) / halfW, (r - cy) / halfH);
      const edgeFade = radialDist > 0.78 ? clamp(1 - (radialDist - 0.78) / 0.2, 0, 1) : 1;

      let lumaSum = 0;
      let accentHits = 0;
      let maxMag = 0;
      let bestGx = 0;
      let bestGy = 0;

      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const px = c * 2 + dx;
          const py = r * 2 + dy;
          const sIdx = py * sw + px;
          lumaSum += luma[sIdx];
          accentHits += chromaAccent[sIdx];

          const tl = lumaAt(px - 1, py - 1);
          const tm = lumaAt(px, py - 1);
          const tr = lumaAt(px + 1, py - 1);
          const ml = lumaAt(px - 1, py);
          const mr = lumaAt(px + 1, py);
          const bl = lumaAt(px - 1, py + 1);
          const bm = lumaAt(px, py + 1);
          const br = lumaAt(px + 1, py + 1);

          const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
          const gy = -tl - 2 * tm - tr + bl + 2 * bm + br;
          const mag = Math.hypot(gx, gy);

          if (mag > maxMag) {
            maxMag = mag;
            bestGx = gx;
            bestGy = gy;
          }
        }
      }

      const avgLuma = lumaSum / 4;
      const edge = clamp(maxMag * (isDark ? 1.55 : 1.75), 0, 1) * edgeFade;
      const tone = clamp(Math.abs(avgLuma - bgLuma) * (isDark ? 1.35 : 1.28), 0, 1) * edgeFade;

      if (edge < 0.095 && tone < 0.13) {
        cells[idx] = { glyph: ' ', strength: 0, isAccent: false };
        continue;
      }

      const strength = clamp(Math.max(edge, tone), 0, 1);
      let glyph: string;

      if (edge > 0.26 && edge >= tone * 0.78) {
        // Vector tangente (-gy, gx) para alinear trazos ASCII con los biseles del hexágono
        const deg = ((Math.atan2(bestGx, -bestGy) * 180) / Math.PI + 180) % 180;
        if (deg < 22.5 || deg >= 157.5) glyph = '-';
        else if (deg < 67.5) glyph = '\\';
        else if (deg < 112.5) glyph = '|';
        else glyph = '/';
      } else {
        const mapped = clamp(Math.pow(Math.max(tone, edge * 0.85), 0.9), 0, 1);
        const rampIdx = clamp(Math.floor(mapped * (ASCII_RAMP.length - 1)), 1, ASCII_RAMP.length - 1);
        glyph = ASCII_RAMP[rampIdx];
      }

      cells[idx] = {
        glyph,
        strength,
        isAccent: accentHits >= 2 && strength > 0.14,
      };
    }
  }

  return { cols, rows, cellW, cellH, cells };
}

export function mountHexAsciiLens(
  stage: HTMLElement,
  canvas: HTMLCanvasElement,
  toggleBtn: HTMLButtonElement,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return { destroy() {} };

  const lightImg = stage.querySelector<HTMLImageElement>('.artifact-img--light');
  const darkImg = stage.querySelector<HTMLImageElement>('.artifact-img--dark');
  const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = motionQuery.matches;

  let palette = readPalette();
  let fontFamily = getFontFamily();
  let mode: Mode = stage.dataset.mode === 'ascii' ? 'ascii' : 'lens';
  let width = 0;
  let height = 0;
  let dpr = 1;
  let grid: SampledGrid | null = null;
  let visible = true;
  let rafId = 0;

  // Estado suavizado de la lente y el puntero
  const target = { x: 0, y: 0, inside: false };
  const current = { x: 0, y: 0, radius: 0, shimmer: 0 };

  const activeImage = () => (palette.isDark ? darkImg ?? lightImg : lightImg ?? darkImg);

  const resample = () => {
    const img = activeImage();
    if (!img) {
      grid = null;
      return;
    }
    if (!img.complete || img.naturalWidth === 0) {
      grid = null;
      img.addEventListener(
        'load',
        () => {
          resample();
          draw();
        },
        { once: true },
      );
      return;
    }
    grid = sampleImageToGrid(img, width, height, palette.isDark);
  };

  const drawGlyphs = (clipCenterX: number, clipCenterY: number, clipRadius: number, interactiveShimmer: boolean) => {
    if (!grid) return;

    const { cols, rows, cellW, cellH, cells } = grid;
    const offsetX = (width - cols * cellW) / 2;
    const offsetY = (height - rows * cellH) / 2;
    const fontSize = Math.max(8, Math.round(cellH * 1.04));

    ctx.font = `500 ${fontSize}px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const hasClip = clipRadius > 0;
    const startCol = hasClip ? Math.max(0, Math.floor((clipCenterX - clipRadius - offsetX) / cellW)) : 0;
    const endCol = hasClip ? Math.min(cols - 1, Math.ceil((clipCenterX + clipRadius - offsetX) / cellW)) : cols - 1;
    const startRow = hasClip ? Math.max(0, Math.floor((clipCenterY - clipRadius - offsetY) / cellH)) : 0;
    const endRow = hasClip ? Math.min(rows - 1, Math.ceil((clipCenterY + clipRadius - offsetY) / cellH)) : rows - 1;

    for (let r = startRow; r <= endRow; r++) {
      const py = offsetY + (r + 0.5) * cellH;
      for (let c = startCol; c <= endCol; c++) {
        const cell = cells[r * cols + c];
        if (cell.glyph === ' ') continue;

        const px = offsetX + (c + 0.5) * cellW;
        let boost = 0;

        if (interactiveShimmer && current.shimmer > 0.01) {
          const d = Math.hypot(px - current.x, py - current.y);
          if (d < SHIMMER_RADIUS) {
            boost = (1 - d / SHIMMER_RADIUS) * current.shimmer;
          }
        }

        if (cell.isAccent || boost > 0.28) {
          ctx.fillStyle = boost > 0.45 ? palette.accentStrong : palette.accent;
        } else if (cell.strength > 0.52) {
          ctx.fillStyle = palette.ink;
        } else if (cell.strength > 0.26) {
          ctx.fillStyle = palette.muted;
        } else {
          ctx.fillStyle = palette.subtle;
        }

        const baseAlpha = palette.isDark
          ? clamp(0.32 + cell.strength * 0.68, 0.25, 1)
          : clamp(0.28 + cell.strength * 0.72, 0.22, 0.96);

        ctx.globalAlpha = clamp(baseAlpha + boost * 0.35, 0, 1);
        ctx.fillText(cell.glyph, px, py);
      }
    }
    ctx.globalAlpha = 1;
  };

  const drawLensReticle = (cx: number, cy: number, radius: number) => {
    // Anillo fino y cuatro marcas cardinales de precisión
    ctx.save();
    ctx.strokeStyle = palette.accent;
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    const tick = 5;
    ctx.globalAlpha = 0.6;
    ctx.beginPath();
    ctx.moveTo(cx - radius - tick, cy);
    ctx.lineTo(cx - radius + tick * 0.5, cy);
    ctx.moveTo(cx + radius - tick * 0.5, cy);
    ctx.lineTo(cx + radius + tick, cy);
    ctx.moveTo(cx, cy - radius - tick);
    ctx.lineTo(cx, cy - radius + tick * 0.5);
    ctx.moveTo(cx, cy + radius - tick * 0.5);
    ctx.lineTo(cx, cy + radius + tick);
    ctx.stroke();
    ctx.restore();
  };

  const draw = () => {
    ctx.clearRect(0, 0, width, height);
    if (!grid) return;

    if (mode === 'ascii') {
      drawGlyphs(0, 0, 0, !reducedMotion);
      return;
    }

    if (current.radius < 1) return;

    const cx = current.x;
    const cy = current.y;
    const radius = current.radius;

    // Fondo suavizado de la lente que oculta parcialmente la foto y resalta el relieve ASCII
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();

    const mask = ctx.createRadialGradient(cx, cy, radius * 0.25, cx, cy, radius);
    mask.addColorStop(0, palette.bg);
    mask.addColorStop(0.84, palette.bg);
    mask.addColorStop(1, 'transparent');
    ctx.globalAlpha = 0.94;
    ctx.fillStyle = mask;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;

    drawGlyphs(cx, cy, radius, false);
    ctx.restore();

    drawLensReticle(cx, cy, radius);
  };

  const stopLoop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const step = () => {
    rafId = 0;
    if (!visible) return;

    const targetRadius = mode === 'lens' && target.inside ? LENS_MAX_RADIUS : 0;
    const targetShimmer = mode === 'ascii' && target.inside ? 1 : 0;

    if (reducedMotion) {
      current.x = target.x;
      current.y = target.y;
      current.radius = targetRadius;
      current.shimmer = 0;
      draw();
      return;
    }

    current.x += (target.x - current.x) * 0.24;
    current.y += (target.y - current.y) * 0.24;
    current.radius += (targetRadius - current.radius) * 0.2;
    current.shimmer += (targetShimmer - current.shimmer) * 0.16;

    draw();

    const stillMoving =
      Math.abs(target.x - current.x) > 0.35 ||
      Math.abs(target.y - current.y) > 0.35 ||
      Math.abs(targetRadius - current.radius) > 0.35 ||
      Math.abs(targetShimmer - current.shimmer) > 0.01;

    if (stillMoving) {
      rafId = requestAnimationFrame(step);
    }
  };

  const wake = () => {
    if (reducedMotion) {
      current.x = target.x;
      current.y = target.y;
      current.radius = mode === 'lens' && target.inside ? LENS_MAX_RADIUS : 0;
      current.shimmer = 0;
      draw();
      return;
    }
    if (visible && !rafId) {
      rafId = requestAnimationFrame(step);
    }
  };

  const updateSize = () => {
    const rect = stage.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    fontFamily = getFontFamily();
    resample();
    draw();
  };

  const setMode = (next: Mode) => {
    mode = next;
    stage.dataset.mode = next;
    toggleBtn.setAttribute('aria-pressed', String(next === 'ascii'));
    if (next === 'ascii') {
      current.radius = 0;
    }
    draw();
    wake();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    const rect = stage.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!target.inside) {
      current.x = x;
      current.y = y;
    }
    target.x = x;
    target.y = y;
    target.inside = true;
    wake();
  };

  const onPointerLeave = () => {
    target.inside = false;
    wake();
  };

  const onToggleClick = () => {
    setMode(mode === 'ascii' ? 'lens' : 'ascii');
  };

  const onMotionChange = (e: MediaQueryListEvent) => {
    reducedMotion = e.matches;
    if (reducedMotion) stopLoop();
    current.shimmer = 0;
    draw();
  };

  const resizeObserver = new ResizeObserver(updateSize);
  resizeObserver.observe(stage);

  const intersectionObserver = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (!visible) stopLoop();
    else if (mode === 'ascii' || target.inside || current.radius > 0.5) wake();
  });
  intersectionObserver.observe(stage);

  const themeObserver = new MutationObserver(() => {
    palette = readPalette();
    fontFamily = getFontFamily();
    resample();
    draw();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerleave', onPointerLeave);
  toggleBtn.addEventListener('click', onToggleClick);
  motionQuery.addEventListener('change', onMotionChange);

  updateSize();
  document.fonts.ready.then(() => {
    fontFamily = getFontFamily();
    draw();
  });

  return {
    destroy() {
      stopLoop();
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      themeObserver.disconnect();
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('pointerleave', onPointerLeave);
      toggleBtn.removeEventListener('click', onToggleClick);
      motionQuery.removeEventListener('change', onMotionChange);
    },
  };
}
