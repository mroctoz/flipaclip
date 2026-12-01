/* =========================================================
   ANIMACLIP STUDIO — ENGINE.JS
   Motor 2D (pincéis, camadas, seleção/transformação, onion skin),
   áudio (Web Audio, gravação e SFX) e exportadores (Vídeo, GIF, PNG, Sheet)
   ========================================================= */

(function (global) {
  "use strict";

  const FlipStudio = (global.FlipStudio = global.FlipStudio || {});
  const { StorageUtils } = FlipStudio;

  /* =========================================================
     1. UTILITÁRIOS DE COR
     ========================================================= */
  const ColorUtils = {
    clamp(val, min, max) {
      return Math.max(min, Math.min(max, val));
    },

    hexToRgb(hex) {
      let clean = String(hex || "#000000").replace("#", "").trim();
      if (clean.length === 3) {
        clean = clean.split("").map((c) => c + c).join("");
      }
      if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
        return { r: 0, g: 0, b: 0 };
      }
      const num = parseInt(clean, 16);
      return {
        r: (num >> 16) & 255,
        g: (num >> 8) & 255,
        b: num & 255
      };
    },

    rgbToHex(r, g, b) {
      const toHex = (n) => this.clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
      return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
    },

    hsvToRgb(h, s, v) {
      const hh = ((h % 360) + 360) % 360;
      const ss = this.clamp(s, 0, 1);
      const vv = this.clamp(v, 0, 1);
      const c = vv * ss;
      const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
      const m = vv - c;
      let r1 = 0, g1 = 0, b1 = 0;

      if (hh < 60) { r1 = c; g1 = x; b1 = 0; }
      else if (hh < 120) { r1 = x; g1 = c; b1 = 0; }
      else if (hh < 180) { r1 = 0; g1 = c; b1 = x; }
      else if (hh < 240) { r1 = 0; g1 = x; b1 = c; }
      else if (hh < 300) { r1 = x; g1 = 0; b1 = c; }
      else { r1 = c; g1 = 0; b1 = x; }

      return {
        r: Math.round((r1 + m) * 255),
        g: Math.round((g1 + m) * 255),
        b: Math.round((b1 + m) * 255)
      };
    },

    rgbToHsv(r, g, b) {
      const rr = r / 255;
      const gg = g / 255;
      const bb = b / 255;
      const max = Math.max(rr, gg, bb);
      const min = Math.min(rr, gg, bb);
      const d = max - min;
      let h = 0;

      if (d !== 0) {
        if (max === rr) h = 60 * (((gg - bb) / d) % 6);
        else if (max === gg) h = 60 * ((bb - rr) / d + 2);
        else h = 60 * ((rr - gg) / d + 4);
      }
      if (h < 0) h += 360;
      const s = max === 0 ? 0 : d / max;
      return { h, s, v: max };
    },

    rgbaCss(hex, alpha = 1) {
      const { r, g, b } = this.hexToRgb(hex);
      return `rgba(${r}, ${g}, ${b}, ${this.clamp(alpha, 0, 1)})`;
    }
  };

  /* =========================================================
     2. UTILITÁRIOS DE CANVAS E CACHE DE IMAGENS
     ========================================================= */
  const CanvasUtils = {
    _imageCache: new Map(),

    createCanvas(width, height) {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(width));
      c.height = Math.max(1, Math.round(height));
      return c;
    },

    cloneCanvas(source) {
      const copy = this.createCanvas(source.width, source.height);
      const ctx = copy.getContext("2d");
      ctx.drawImage(source, 0, 0);
      return copy;
    },

    isCanvasEmpty(canvas) {
      if (!canvas || !canvas.width || !canvas.height) return true;
      const ctx = canvas.getContext("2d");
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const buf32 = new Uint32Array(data.buffer);
      for (let i = 0; i < buf32.length; i++) {
        if (buf32[i] !== 0) return false;
      }
      return true;
    },

    loadImage(dataUrl) {
      if (!dataUrl) return Promise.resolve(null);
      const cached = this._imageCache.get(dataUrl);
      if (cached) {
        if (cached instanceof Promise) return cached;
        return Promise.resolve(cached);
      }

      const promise = new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          if (this._imageCache.size > 400) {
            const firstKey = this._imageCache.keys().next().value;
            this._imageCache.delete(firstKey);
          }
          this._imageCache.set(dataUrl, img);
          resolve(img);
        };
        img.onerror = () => {
          this._imageCache.delete(dataUrl);
          resolve(null);
        };
        img.src = dataUrl;
      });

      this._imageCache.set(dataUrl, promise);
      return promise;
    },

    getCachedImageSync(dataUrl) {
      if (!dataUrl) return null;
      const entry = this._imageCache.get(dataUrl);
      return entry && !(entry instanceof Promise) ? entry : null;
    },

    async preloadProjectImages(project) {
      const tasks = [];
      if (project?.config?.bgImage) {
        tasks.push(this.loadImage(project.config.bgImage));
      }
      for (const frame of project?.frames || []) {
        for (const celUrl of Object.values(frame.cels || {})) {
          if (celUrl) tasks.push(this.loadImage(celUrl));
        }
      }
      await Promise.all(tasks);
    },

    async resizeDataURL(dataUrl, oldW, oldH, newW, newH, mode = "crop") {
      if (!dataUrl) return null;
      const img = await this.loadImage(dataUrl);
      if (!img) return null;

      const out = this.createCanvas(newW, newH);
      const ctx = out.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      if (mode === "scale") {
        ctx.drawImage(img, 0, 0, newW, newH);
      } else {
        const dx = Math.round((newW - oldW) / 2);
        const dy = Math.round((newH - oldH) / 2);
        ctx.drawImage(img, dx, dy, oldW, oldH);
      }
      return out.toDataURL("image/png");
    },

    async renderFrameComposite(project, frame, targetCanvas, options = {}) {
      const w = targetCanvas.width;
      const h = targetCanvas.height;
      const ctx = targetCanvas.getContext("2d");
      ctx.clearRect(0, 0, w, h);

      const ignoreBg = Boolean(options.transparentBg);
      if (!ignoreBg) {
        if (!project.config.bgTransparent) {
          ctx.fillStyle = project.config.bgColor || "#ffffff";
          ctx.fillRect(0, 0, w, h);
        }
        if (project.config.bgImage) {
          const bgImg = this.getCachedImageSync(project.config.bgImage) || (await this.loadImage(project.config.bgImage));
          if (bgImg) {
            ctx.drawImage(bgImg, 0, 0, w, h);
          }
        }
      }

      for (const layer of project.layers) {
        if (!layer.visible) continue;
        const celUrl = frame?.cels?.[layer.id];
        if (!celUrl) continue;
        const img = this.getCachedImageSync(celUrl) || (await this.loadImage(celUrl));
        if (!img) continue;

        ctx.save();
        ctx.globalAlpha = Number.isFinite(layer.opacity) ? layer.opacity : 1;
        ctx.globalCompositeOperation = layer.blendMode || "source-over";
        ctx.drawImage(img, 0, 0, w, h);
        ctx.restore();
      }
    }
  };

  /* =========================================================
     3. ALGORITMOS DE DESENHO, PREENCHIMENTO E FORMAS
     ========================================================= */
  const DrawAlgorithms = {
    getSymmetryPoints(pt, width, height, symmetry) {
      const pts = [{ x: pt.x, y: pt.y }];
      if (symmetry === "vertical" || symmetry === "quad") {
        pts.push({ x: width - pt.x, y: pt.y });
      }
      if (symmetry === "horizontal" || symmetry === "quad") {
        pts.push({ x: pt.x, y: height - pt.y });
      }
      if (symmetry === "quad") {
        pts.push({ x: width - pt.x, y: height - pt.y });
      }
      return pts;
    },

    drawBrushDabSegment(ctx, p0, p1, opts) {
      const type = opts.brushType || "pen";
      const baseSize = Math.max(1, Number(opts.size) || 8);
      const color = opts.color || "#000000";
      const pressure = opts.usePressure ? (p1.pressure ?? 0.5) : 0.5;
      const widthFactor = opts.usePressure ? (0.45 + pressure * 0.9) : 1;
      const size = Math.max(1, baseSize * widthFactor);

      ctx.save();

      if (type === "pen" || type === "marker") {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = color;
        ctx.lineWidth = type === "marker" ? size * 1.35 : size;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      } else if (type === "pencil") {
        const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const step = Math.max(1, size * 0.25);
        const steps = Math.max(1, Math.ceil(dist / step));
        const rgb = ColorUtils.hexToRgb(color);
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const cx = p0.x + (p1.x - p0.x) * t;
          const cy = p0.y + (p1.y - p0.y) * t;
          const grains = Math.max(3, Math.round(size * 0.8));
          for (let g = 0; g < grains; g++) {
            const ang = Math.random() * Math.PI * 2;
            const rad = Math.random() * (size * 0.5);
            const gx = cx + Math.cos(ang) * rad;
            const gy = cy + Math.sin(ang) * rad;
            const dotR = Math.max(0.6, size * 0.14);
            ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${0.35 + Math.random() * 0.45})`;
            ctx.beginPath();
            ctx.arc(gx, gy, dotR, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (type === "brush") {
        const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const step = Math.max(1, size * 0.22);
        const steps = Math.max(1, Math.ceil(dist / step));
        const rgb = ColorUtils.hexToRgb(color);
        const radius = Math.max(1.5, size * 0.72);
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const cx = p0.x + (p1.x - p0.x) * t;
          const cy = p0.y + (p1.y - p0.y) * t;
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
          grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},0.45)`);
          grad.addColorStop(0.55, `rgba(${rgb.r},${rgb.g},${rgb.b},0.18)`);
          grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    },

    drawEraserSegment(ctx, p0, p1, size, mode = "hard") {
      ctx.save();
      if (mode === "soft") {
        const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const step = Math.max(1, size * 0.2);
        const steps = Math.max(1, Math.ceil(dist / step));
        const radius = Math.max(2, size * 0.65);
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const cx = p0.x + (p1.x - p0.x) * t;
          const cy = p0.y + (p1.y - p0.y) * t;
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
          grad.addColorStop(0, "rgba(0,0,0,1)");
          grad.addColorStop(0.6, "rgba(0,0,0,0.45)");
          grad.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = Math.max(1, size);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.restore();
    },

    drawShape(ctx, startPt, endPt, config) {
      let x0 = startPt.x;
      let y0 = startPt.y;
      let x1 = endPt.x;
      let y1 = endPt.y;

      if (config.constrain && config.type !== "line") {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        x1 = x0 + Math.sign(dx || 1) * side;
        y1 = y0 + Math.sign(dy || 1) * side;
      } else if (config.constrain && config.type === "line") {
        const angle = Math.atan2(y1 - y0, x1 - x0);
        const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(x1 - x0, y1 - y0);
        x1 = x0 + Math.cos(snapped) * len;
        y1 = y0 + Math.sin(snapped) * len;
      }

      const minX = Math.min(x0, x1);
      const minY = Math.min(y0, y1);
      const w = Math.abs(x1 - x0);
      const h = Math.abs(y1 - y0);

      ctx.save();
      ctx.globalAlpha = ColorUtils.clamp(config.opacity ?? 1, 0, 1);
      ctx.strokeStyle = config.color || "#000000";
      ctx.fillStyle = config.color || "#000000";
      ctx.lineWidth = Math.max(1, config.strokeWidth || 4);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      ctx.beginPath();
      if (config.type === "line") {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      } else {
        if (config.type === "rect") {
          ctx.rect(minX, minY, w, h);
        } else if (config.type === "ellipse") {
          ctx.ellipse(minX + w / 2, minY + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
        } else if (config.type === "triangle") {
          ctx.moveTo(minX + w / 2, minY);
          ctx.lineTo(minX + w, minY + h);
          ctx.lineTo(minX, minY + h);
          ctx.closePath();
        }

        if (config.fillMode === "fill" || config.fillMode === "both") {
          ctx.fill();
        }
        if (config.fillMode === "stroke" || config.fillMode === "both") {
          ctx.stroke();
        }
      }
      ctx.restore();
    },

    floodFill(targetCanvas, startX, startY, fillHex, fillAlpha = 1, tolerance = 32, expand = 1, referenceCanvas = null) {
      const w = targetCanvas.width;
      const h = targetCanvas.height;
      const sx = Math.floor(startX);
      const sy = Math.floor(startY);
      if (sx < 0 || sx >= w || sy < 0 || sy >= h) return false;

      const tCtx = targetCanvas.getContext("2d", { willReadFrequently: true });
      const targetImg = tCtx.getImageData(0, 0, w, h);
      const tData = targetImg.data;

      let refData = tData;
      if (referenceCanvas && referenceCanvas !== targetCanvas) {
        const rCtx = referenceCanvas.getContext("2d", { willReadFrequently: true });
        refData = rCtx.getImageData(0, 0, w, h).data;
      }

      const startPos = (sy * w + sx) * 4;
      const sr = refData[startPos];
      const sg = refData[startPos + 1];
      const sb = refData[startPos + 2];
      const sa = refData[startPos + 3];

      const fillRgb = ColorUtils.hexToRgb(fillHex);
      const fa = Math.round(ColorUtils.clamp(fillAlpha, 0, 1) * 255);

      if (
        !referenceCanvas &&
        Math.abs(sr - fillRgb.r) <= 2 &&
        Math.abs(sg - fillRgb.g) <= 2 &&
        Math.abs(sb - fillRgb.b) <= 2 &&
        Math.abs(sa - fa) <= 2
      ) {
        return false;
      }

      const tolSq = tolerance * tolerance * 4;
      const visited = new Uint8Array(w * h);

      const matches = (pixelIndex) => {
        const p = pixelIndex * 4;
        const dr = refData[p] - sr;
        const dg = refData[p + 1] - sg;
        const db = refData[p + 2] - sb;
        const da = refData[p + 3] - sa;
        return dr * dr + dg * dg + db * db + da * da <= tolSq;
      };

      const stack = [sx, sy];
      let filledCount = 0;

      while (stack.length > 0) {
        const y = stack.pop();
        let x = stack.pop();
        let idx = y * w + x;

        while (x >= 0 && !visited[idx] && matches(idx)) {
          x--;
          idx--;
        }
        x++;
        idx++;

        let spanAbove = false;
        let spanBelow = false;

        while (x < w && !visited[idx] && matches(idx)) {
          visited[idx] = 1;
          filledCount++;

          if (y > 0) {
            const upIdx = idx - w;
            const upMatch = !visited[upIdx] && matches(upIdx);
            if (!spanAbove && upMatch) {
              stack.push(x, y - 1);
              spanAbove = true;
            } else if (spanAbove && !upMatch) {
              spanAbove = false;
            }
          }

          if (y < h - 1) {
            const downIdx = idx + w;
            const downMatch = !visited[downIdx] && matches(downIdx);
            if (!spanBelow && downMatch) {
              stack.push(x, y + 1);
              spanBelow = true;
            } else if (spanBelow && !downMatch) {
              spanBelow = false;
            }
          }

          x++;
          idx++;
        }
      }

      if (filledCount === 0) return false;

      // Expansão leve para fechar halos anti-aliasing
      let finalMask = visited;
      if (expand > 0) {
        let current = visited;
        for (let step = 0; step < expand; step++) {
          const next = new Uint8Array(current);
          for (let py = 0; py < h; py++) {
            const row = py * w;
            for (let px = 0; px < w; px++) {
              const i = row + px;
              if (current[i]) continue;
              if (
                (px > 0 && current[i - 1]) ||
                (px < w - 1 && current[i + 1]) ||
                (py > 0 && current[i - w]) ||
                (py < h - 1 && current[i + w])
              ) {
                next[i] = 1;
              }
            }
          }
          current = next;
        }
        finalMask = current;
      }

      for (let i = 0; i < finalMask.length; i++) {
        if (!finalMask[i]) continue;
        const p = i * 4;
        if (fa === 255) {
          tData[p] = fillRgb.r;
          tData[p + 1] = fillRgb.g;
          tData[p + 2] = fillRgb.b;
          tData[p + 3] = 255;
        } else {
          const srcA = fa / 255;
          const dstA = tData[p + 3] / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA > 0) {
            tData[p] = Math.round((fillRgb.r * srcA + tData[p] * dstA * (1 - srcA)) / outA);
            tData[p + 1] = Math.round((fillRgb.g * srcA + tData[p + 1] * dstA * (1 - srcA)) / outA);
            tData[p + 2] = Math.round((fillRgb.b * srcA + tData[p + 2] * dstA * (1 - srcA)) / outA);
            tData[p + 3] = Math.round(outA * 255);
          }
        }
      }

      tCtx.putImageData(targetImg, 0, 0);
      return true;
    }
  };

  /* =========================================================
     4. MOTOR DE PALCO, CAMADAS, ONION SKIN, SELEÇÃO E HISTÓRICO
     ========================================================= */
  class StageEngine {
    constructor(callbacks = {}) {
      this.callbacks = callbacks;
      this.canvases = {};
      this.project = null;
      this.frameIndex = 0;
      this.activeLayerId = null;

      // Cache de canvases das camadas do quadro atual
      this.layerCanvases = new Map();

      // Estado de traço ativo
      this._strokeActive = false;
      this._strokeTool = null;
      this._strokePreLayer = null;
      this._strokeLastPt = null;
      this._strokeSmoothedPt = null;

      // Estado de forma geométrica
      this._shapeActive = false;
      this._shapeStart = null;
      this._shapeCurrent = null;
      this._shapeConfig = null;

      // Estado de seleção e transformação livre
      this._selDrawing = false;
      this._selMode = "lasso";
      this._selPoints = [];
      this._floating = null; // { canvas, x, y, width, height, rotation, flipH, flipV }
      this._clipboard = null; // { canvas, width, height }

      // Pilha Undo/Redo
      this.history = [];
      this.historyIndex = -1;
      this.maxHistory = 45;
    }

    attachCanvases(map) {
      this.canvases = map;
    }

    async setProject(project) {
      this.project = project;
      this.frameIndex = 0;
      this.activeLayerId = project?.layers?.[0]?.id || null;
      this.clearHistory();
      this._floating = null;
      this._selPoints = [];
      this._resizeStageCanvases();
      await CanvasUtils.preloadProjectImages(project);
      await this.loadFrame(0);
    }

    _resizeStageCanvases() {
      if (!this.project) return;
      const w = this.project.config.width;
      const h = this.project.config.height;
      for (const c of Object.values(this.canvases)) {
        if (c) {
          c.width = w;
          c.height = h;
        }
      }
    }

    getCurrentFrame() {
      return this.project?.frames?.[this.frameIndex] || null;
    }

    getActiveLayer() {
      if (!this.project) return null;
      let layer = this.project.layers.find((l) => l.id === this.activeLayerId);
      if (!layer && this.project.layers.length > 0) {
        layer = this.project.layers[0];
        this.activeLayerId = layer.id;
      }
      return layer || null;
    }

    setActiveLayer(layerId) {
      this.commitFloatingSelection();
      this.activeLayerId = layerId;
      this.renderComposite();
    }

    getActiveLayerCanvas() {
      const layer = this.getActiveLayer();
      if (!layer) return null;
      return this.layerCanvases.get(layer.id) || null;
    }

    async loadFrame(index) {
      if (!this.project || !this.project.frames.length) return;
      this.commitFloatingSelection(true);

      this.frameIndex = ColorUtils.clamp(index, 0, this.project.frames.length - 1);
      const frame = this.getCurrentFrame();
      const w = this.project.config.width;
      const h = this.project.config.height;

      this.layerCanvases.clear();

      for (const layer of this.project.layers) {
        const lc = CanvasUtils.createCanvas(w, h);
        const celUrl = frame?.cels?.[layer.id];
        if (celUrl) {
          const img = CanvasUtils.getCachedImageSync(celUrl) || (await CanvasUtils.loadImage(celUrl));
          if (img) {
            lc.getContext("2d").drawImage(img, 0, 0, w, h);
          }
        }
        this.layerCanvases.set(layer.id, lc);
      }

      await this.renderBackground();
      await this.renderOnionSkin();
      this.renderComposite();
      this.renderOverlay();
    }

    syncLayerCanvasToProject(layerId) {
      if (!this.project) return;
      const frame = this.getCurrentFrame();
      const lc = this.layerCanvases.get(layerId);
      if (!frame || !lc) return;

      if (CanvasUtils.isCanvasEmpty(lc)) {
        delete frame.cels[layerId];
      } else {
        const dataUrl = lc.toDataURL("image/png");
        frame.cels[layerId] = dataUrl;
        CanvasUtils.loadImage(dataUrl);
      }

      // Atualiza thumbnail do projeto se for o primeiro quadro
      if (this.frameIndex === 0) {
        this.updateProjectThumbnail();
      }
    }

    updateProjectThumbnail() {
      if (!this.project || !this.project.frames[0]) return;
      const w = this.project.config.width;
      const h = this.project.config.height;
      const maxDim = 320;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      const thumb = CanvasUtils.createCanvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
      this.renderFrameThumbnail(0, thumb).then(() => {
        if (this.project) {
          this.project.thumbnail = thumb.toDataURL("image/png");
        }
      });
    }

    async renderBackground() {
      const bg = this.canvases.bg;
      if (!bg || !this.project) return;
      const ctx = bg.getContext("2d");
      const w = bg.width;
      const h = bg.height;
      ctx.clearRect(0, 0, w, h);

      if (!this.project.config.bgTransparent) {
        ctx.fillStyle = this.project.config.bgColor || "#ffffff";
        ctx.fillRect(0, 0, w, h);
      }

      if (this.project.config.bgImage) {
        const img =
          CanvasUtils.getCachedImageSync(this.project.config.bgImage) ||
          (await CanvasUtils.loadImage(this.project.config.bgImage));
        if (img) {
          ctx.drawImage(img, 0, 0, w, h);
        }
      }
    }

    async renderOnionSkin() {
      const prevCanvas = this.canvases.onionPrev;
      const nextCanvas = this.canvases.onionNext;
      if (!prevCanvas || !nextCanvas || !this.project) return;

      const pCtx = prevCanvas.getContext("2d");
      const nCtx = nextCanvas.getContext("2d");
      const w = prevCanvas.width;
      const h = prevCanvas.height;
      pCtx.clearRect(0, 0, w, h);
      nCtx.clearRect(0, 0, w, h);

      const onion = this.project.config.onionSkin;
      if (!onion || !onion.enabled) return;

      const drawStep = async (targetCtx, dir, count, tintColor) => {
        if (count <= 0) return;
        let stepFound = 0;
        let idx = this.frameIndex + dir;
        const temp = CanvasUtils.createCanvas(w, h);
        const tCtx = temp.getContext("2d");

        while (idx >= 0 && idx < this.project.frames.length && stepFound < count) {
          const frm = this.project.frames[idx];
          const hasContent = frm && Object.keys(frm.cels || {}).length > 0;
          if (!onion.skipEmpty || hasContent) {
            stepFound++;
            if (hasContent) {
              tCtx.clearRect(0, 0, w, h);
              for (const layer of this.project.layers) {
                if (!layer.visible) continue;
                const url = frm.cels[layer.id];
                if (!url) continue;
                const img = CanvasUtils.getCachedImageSync(url) || (await CanvasUtils.loadImage(url));
                if (img) {
                  tCtx.save();
                  tCtx.globalAlpha = layer.opacity ?? 1;
                  tCtx.drawImage(img, 0, 0, w, h);
                  tCtx.restore();
                }
              }

              if (onion.tinted) {
                tCtx.save();
                tCtx.globalCompositeOperation = "source-atop";
                tCtx.fillStyle = tintColor;
                tCtx.fillRect(0, 0, w, h);
                tCtx.restore();
              }

              const falloff = (count - stepFound + 1) / count;
              targetCtx.save();
              targetCtx.globalAlpha = onion.opacity * falloff;
              targetCtx.drawImage(temp, 0, 0);
              targetCtx.restore();
            }
          }
          idx += dir;
        }
      };

      await Promise.all([
        drawStep(pCtx, -1, onion.prevCount, "#ef4444"),
        drawStep(nCtx, 1, onion.nextCount, "#22c55e")
      ]);
    }

    renderComposite() {
      const comp = this.canvases.composite;
      if (!comp || !this.project) return;
      const ctx = comp.getContext("2d");
      const w = comp.width;
      const h = comp.height;
      ctx.clearRect(0, 0, w, h);

      for (const layer of this.project.layers) {
        if (!layer.visible) continue;
        const lc = this.layerCanvases.get(layer.id);
        if (lc) {
          ctx.save();
          ctx.globalAlpha = Number.isFinite(layer.opacity) ? layer.opacity : 1;
          ctx.globalCompositeOperation = layer.blendMode || "source-over";
          ctx.drawImage(lc, 0, 0);
          ctx.restore();
        }

        // Desenha seleção flutuante na altura exata da camada ativa
        if (this._floating && layer.id === this.activeLayerId) {
          this._drawFloatingToContext(ctx, this._floating, layer.opacity ?? 1);
        }
      }
    }

    _drawFloatingToContext(ctx, fl, alpha = 1) {
      ctx.save();
      ctx.globalAlpha = alpha;
      const cx = fl.x + fl.width / 2;
      const cy = fl.y + fl.height / 2;
      ctx.translate(cx, cy);
      ctx.rotate(((fl.rotation || 0) * Math.PI) / 180);
      ctx.scale(fl.flipH ? -1 : 1, fl.flipV ? -1 : 1);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(fl.canvas, -fl.width / 2, -fl.height / 2, fl.width, fl.height);
      ctx.restore();
    }

    renderOverlay() {
      const ov = this.canvases.overlay;
      if (!ov || !this.project) return;
      const ctx = ov.getContext("2d");
      const w = ov.width;
      const h = ov.height;
      ctx.clearRect(0, 0, w, h);

      const grid = this.project.config.grid;
      if (grid) {
        if (grid.enabled) {
          const step = Math.max(8, grid.size || 32);
          ctx.save();
          ctx.strokeStyle = `rgba(125, 145, 175, ${grid.opacity ?? 0.25})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let x = step; x < w; x += step) {
            ctx.moveTo(x + 0.5, 0);
            ctx.lineTo(x + 0.5, h);
          }
          for (let y = step; y < h; y += step) {
            ctx.moveTo(0, y + 0.5);
            ctx.lineTo(w, y + 0.5);
          }
          ctx.stroke();
          ctx.restore();
        }

        if (grid.thirds) {
          ctx.save();
          ctx.strokeStyle = "rgba(56, 189, 248, 0.42)";
          ctx.lineWidth = 1;
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          ctx.moveTo(w / 3, 0); ctx.lineTo(w / 3, h);
          ctx.moveTo((w * 2) / 3, 0); ctx.lineTo((w * 2) / 3, h);
          ctx.moveTo(0, h / 3); ctx.lineTo(w, h / 3);
          ctx.moveTo(0, (h * 2) / 3); ctx.lineTo(w, (h * 2) / 3);
          ctx.stroke();
          ctx.restore();
        }

        if (grid.safezone) {
          ctx.save();
          ctx.strokeStyle = "rgba(245, 158, 11, 0.55)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([8, 5]);
          const mx = w * 0.05;
          const my = h * 0.05;
          ctx.strokeRect(mx, my, w - mx * 2, h - my * 2);
          ctx.restore();
        }

        if (grid.symmetry && grid.symmetry !== "none") {
          ctx.save();
          ctx.strokeStyle = "rgba(255, 77, 90, 0.72)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([7, 5]);
          ctx.beginPath();
          if (grid.symmetry === "vertical" || grid.symmetry === "quad") {
            ctx.moveTo(w / 2, 0);
            ctx.lineTo(w / 2, h);
          }
          if (grid.symmetry === "horizontal" || grid.symmetry === "quad") {
            ctx.moveTo(0, h / 2);
            ctx.lineTo(w, h / 2);
          }
          ctx.stroke();
          ctx.restore();
        }
      }

      // Contorno de seleção sendo desenhada
      if (this._selDrawing && this._selPoints.length > 0) {
        ctx.save();
        ctx.strokeStyle = "#38bdf8";
        ctx.fillStyle = "rgba(56, 189, 248, 0.12)";
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();

        if (this._selMode === "rect" && this._selPoints.length >= 2) {
          const p0 = this._selPoints[0];
          const p1 = this._selPoints[this._selPoints.length - 1];
          const rx = Math.min(p0.x, p1.x);
          const ry = Math.min(p0.y, p1.y);
          const rw = Math.abs(p1.x - p0.x);
          const rh = Math.abs(p1.y - p0.y);
          ctx.rect(rx, ry, rw, rh);
        } else {
          ctx.moveTo(this._selPoints[0].x, this._selPoints[0].y);
          for (let i = 1; i < this._selPoints.length; i++) {
            ctx.lineTo(this._selPoints[i].x, this._selPoints[i].y);
          }
          ctx.closePath();
        }
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    async renderFrameThumbnail(frameIndex, targetCanvas) {
      if (!this.project || !this.project.frames[frameIndex]) return;
      const frame = this.project.frames[frameIndex];
      const w = targetCanvas.width;
      const h = targetCanvas.height;
      const ctx = targetCanvas.getContext("2d");
      ctx.clearRect(0, 0, w, h);

      if (!this.project.config.bgTransparent) {
        ctx.fillStyle = this.project.config.bgColor || "#ffffff";
        ctx.fillRect(0, 0, w, h);
      }

      if (this.project.config.bgImage) {
        const bgImg =
          CanvasUtils.getCachedImageSync(this.project.config.bgImage) ||
          (await CanvasUtils.loadImage(this.project.config.bgImage));
        if (bgImg) ctx.drawImage(bgImg, 0, 0, w, h);
      }

      const useLive = frameIndex === this.frameIndex && this.layerCanvases.size > 0;
      for (const layer of this.project.layers) {
        if (!layer.visible) continue;
        let source = null;
        if (useLive) {
          source = this.layerCanvases.get(layer.id);
        } else if (frame.cels?.[layer.id]) {
          source =
            CanvasUtils.getCachedImageSync(frame.cels[layer.id]) ||
            (await CanvasUtils.loadImage(frame.cels[layer.id]));
        }
        if (!source) continue;

        ctx.save();
        ctx.globalAlpha = Number.isFinite(layer.opacity) ? layer.opacity : 1;
        ctx.globalCompositeOperation = layer.blendMode || "source-over";
        ctx.drawImage(source, 0, 0, w, h);
        ctx.restore();
      }
    }

    /* ---------- DESENHO E BORRACHA ---------- */
    beginStroke(pt, toolConfig) {
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (!layer || !lc || layer.locked) return false;

      this.commitFloatingSelection();

      this._strokeActive = true;
      this._strokeTool = { ...toolConfig };
      this._strokePreLayer = CanvasUtils.cloneCanvas(lc);
      this._strokeLastPt = { ...pt };
      this._strokeSmoothedPt = { ...pt };

      const sc = this.canvases.stroke;
      const sCtx = sc.getContext("2d");
      sCtx.clearRect(0, 0, sc.width, sc.height);
      sc.style.opacity = String(toolConfig.opacity ?? 1);

      this._drawStrokeSegment(pt, pt);
      return true;
    }

    moveStroke(pt) {
      if (!this._strokeActive || !this._strokeTool) return;
      const smooth = ColorUtils.clamp(this._strokeTool.smooth || 0, 0, 0.92);
      const factor = 1 - smooth * 0.85;
      const sx = this._strokeSmoothedPt.x + (pt.x - this._strokeSmoothedPt.x) * factor;
      const sy = this._strokeSmoothedPt.y + (pt.y - this._strokeSmoothedPt.y) * factor;
      const nextPt = { x: sx, y: sy, pressure: pt.pressure };

      this._drawStrokeSegment(this._strokeSmoothedPt, nextPt);
      this._strokeSmoothedPt = nextPt;
    }

    _drawStrokeSegment(p0, p1) {
      const symmetry = this.project?.config?.grid?.symmetry || "none";
      const w = this.project.config.width;
      const h = this.project.config.height;
      const pts0 = DrawAlgorithms.getSymmetryPoints(p0, w, h, symmetry);
      const pts1 = DrawAlgorithms.getSymmetryPoints(p1, w, h, symmetry);

      const sc = this.canvases.stroke;
      const sCtx = sc.getContext("2d");

      if (this._strokeTool.tool === "eraser") {
        // Desenha máscara de apagamento em strokeCanvas e aplica prévia na camada ativa
        for (let i = 0; i < pts0.length; i++) {
          DrawAlgorithms.drawEraserSegment(sCtx, pts0[i], pts1[i], this._strokeTool.size, this._strokeTool.eraserMode);
        }
        const lc = this.getActiveLayerCanvas();
        const lCtx = lc.getContext("2d");
        lCtx.clearRect(0, 0, lc.width, lc.height);
        lCtx.drawImage(this._strokePreLayer, 0, 0);
        lCtx.save();
        lCtx.globalCompositeOperation = "destination-out";
        lCtx.globalAlpha = ColorUtils.clamp(this._strokeTool.opacity ?? 1, 0, 1);
        lCtx.drawImage(sc, 0, 0);
        lCtx.restore();
        sc.style.opacity = "0";
        this.renderComposite();
      } else {
        for (let i = 0; i < pts0.length; i++) {
          DrawAlgorithms.drawBrushDabSegment(sCtx, pts0[i], pts1[i], this._strokeTool);
        }
      }
    }

    endStroke() {
      if (!this._strokeActive) return;
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      const sc = this.canvases.stroke;
      const sCtx = sc.getContext("2d");

      if (this._strokeTool.tool !== "eraser" && lc) {
        const lCtx = lc.getContext("2d");
        lCtx.save();
        lCtx.globalAlpha = ColorUtils.clamp(this._strokeTool.opacity ?? 1, 0, 1);
        lCtx.drawImage(sc, 0, 0);
        lCtx.restore();
      }

      sCtx.clearRect(0, 0, sc.width, sc.height);
      sc.style.opacity = "1";

      if (layer && lc && this._strokePreLayer) {
        this._pushHistory({
          frameIndex: this.frameIndex,
          layerId: layer.id,
          beforeCanvas: this._strokePreLayer,
          afterCanvas: CanvasUtils.cloneCanvas(lc)
        });
        this.syncLayerCanvasToProject(layer.id);
      }

      this._strokeActive = false;
      this._strokeTool = null;
      this._strokePreLayer = null;
      this.renderComposite();
      this.callbacks.onFrameModified?.(this.frameIndex, layer?.id);
    }

    /* ---------- FORMAS GEOMÉTRICAS ---------- */
    beginShape(pt, config) {
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (!layer || !lc || layer.locked) return false;
      this.commitFloatingSelection();

      this._shapeActive = true;
      this._shapeStart = { ...pt };
      this._shapeCurrent = { ...pt };
      this._shapeConfig = { ...config };
      return true;
    }

    moveShape(pt, shiftKey = false) {
      if (!this._shapeActive) return;
      this._shapeCurrent = { ...pt };
      const sc = this.canvases.stroke;
      const sCtx = sc.getContext("2d");
      sCtx.clearRect(0, 0, sc.width, sc.height);

      const cfg = {
        ...this._shapeConfig,
        constrain: this._shapeConfig.constrain || shiftKey
      };
      this._drawShapeWithSymmetry(sCtx, this._shapeStart, this._shapeCurrent, cfg);
    }

    _drawShapeWithSymmetry(ctx, p0, p1, cfg) {
      const sym = this.project?.config?.grid?.symmetry || "none";
      const w = this.project.config.width;
      const h = this.project.config.height;
      const starts = DrawAlgorithms.getSymmetryPoints(p0, w, h, sym);
      const ends = DrawAlgorithms.getSymmetryPoints(p1, w, h, sym);
      for (let i = 0; i < starts.length; i++) {
        DrawAlgorithms.drawShape(ctx, starts[i], ends[i], cfg);
      }
    }

    endShape(shiftKey = false) {
      if (!this._shapeActive) return;
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      const sc = this.canvases.stroke;
      sc.getContext("2d").clearRect(0, 0, sc.width, sc.height);

      const dist = Math.hypot(this._shapeCurrent.x - this._shapeStart.x, this._shapeCurrent.y - this._shapeStart.y);
      if (layer && lc && dist >= 2) {
        const before = CanvasUtils.cloneCanvas(lc);
        const cfg = {
          ...this._shapeConfig,
          constrain: this._shapeConfig.constrain || shiftKey
        };
        this._drawShapeWithSymmetry(lc.getContext("2d"), this._shapeStart, this._shapeCurrent, cfg);

        this._pushHistory({
          frameIndex: this.frameIndex,
          layerId: layer.id,
          beforeCanvas: before,
          afterCanvas: CanvasUtils.cloneCanvas(lc)
        });
        this.syncLayerCanvasToProject(layer.id);
        this.renderComposite();
        this.callbacks.onFrameModified?.(this.frameIndex, layer.id);
      }

      this._shapeActive = false;
    }

    /* ---------- BALDE DE TINTA E CONTA-GOTAS ---------- */
    applyFloodFill(pt, fillConfig) {
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (!layer || !lc || layer.locked) return false;
      this.commitFloatingSelection();

      const before = CanvasUtils.cloneCanvas(lc);
      const refCanvas = fillConfig.allLayers ? this.canvases.composite : null;
      const changed = DrawAlgorithms.floodFill(
        lc,
        pt.x,
        pt.y,
        fillConfig.color,
        fillConfig.opacity ?? 1,
        fillConfig.tolerance ?? 32,
        fillConfig.expand ?? 1,
        refCanvas
      );

      if (changed) {
        this._pushHistory({
          frameIndex: this.frameIndex,
          layerId: layer.id,
          beforeCanvas: before,
          afterCanvas: CanvasUtils.cloneCanvas(lc)
        });
        this.syncLayerCanvasToProject(layer.id);
        this.renderComposite();
        this.callbacks.onFrameModified?.(this.frameIndex, layer.id);
      }
      return changed;
    }

    pickColorAt(pt) {
      if (!this.project) return null;
      const w = this.project.config.width;
      const h = this.project.config.height;
      const x = ColorUtils.clamp(Math.floor(pt.x), 0, w - 1);
      const y = ColorUtils.clamp(Math.floor(pt.y), 0, h - 1);

      const sampleCanvas = CanvasUtils.createCanvas(1, 1);
      const sCtx = sampleCanvas.getContext("2d");
      sCtx.drawImage(this.canvases.bg, x, y, 1, 1, 0, 0, 1, 1);
      sCtx.drawImage(this.canvases.composite, x, y, 1, 1, 0, 0, 1, 1);
      const d = sCtx.getImageData(0, 0, 1, 1).data;
      if (d[3] === 0) return "#FFFFFF";
      return ColorUtils.rgbToHex(d[0], d[1], d[2]);
    }

    /* ---------- SELEÇÃO E TRANSFORMAÇÃO LIVRE ---------- */
    beginSelection(pt, mode = "lasso") {
      const layer = this.getActiveLayer();
      if (!layer || layer.locked) return false;
      this.commitFloatingSelection();
      this._selDrawing = true;
      this._selMode = mode;
      this._selPoints = [{ x: pt.x, y: pt.y }];
      this.renderOverlay();
      return true;
    }

    moveSelection(pt) {
      if (!this._selDrawing) return;
      if (this._selMode === "rect") {
        this._selPoints = [this._selPoints[0], { x: pt.x, y: pt.y }];
      } else {
        const last = this._selPoints[this._selPoints.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 3) {
          this._selPoints.push({ x: pt.x, y: pt.y });
        }
      }
      this.renderOverlay();
    }

    endSelection() {
      if (!this._selDrawing) return false;
      this._selDrawing = false;
      const points = this._selPoints.slice();
      this._selPoints = [];
      this.renderOverlay();

      const lc = this.getActiveLayerCanvas();
      if (!lc || points.length < 2) return false;

      const w = lc.width;
      const h = lc.height;
      let minX = w, minY = h, maxX = 0, maxY = 0;

      if (this._selMode === "rect") {
        const p0 = points[0];
        const p1 = points[points.length - 1];
        minX = Math.max(0, Math.floor(Math.min(p0.x, p1.x)));
        minY = Math.max(0, Math.floor(Math.min(p0.y, p1.y)));
        maxX = Math.min(w, Math.ceil(Math.max(p0.x, p1.x)));
        maxY = Math.min(h, Math.ceil(Math.max(p0.y, p1.y)));
      } else {
        if (points.length < 3) return false;
        for (const p of points) {
          if (p.x < minX) minX = Math.floor(p.x);
          if (p.y < minY) minY = Math.floor(p.y);
          if (p.x > maxX) maxX = Math.ceil(p.x);
          if (p.y > maxY) maxY = Math.ceil(p.y);
        }
        minX = Math.max(0, minX);
        minY = Math.max(0, minY);
        maxX = Math.min(w, maxX);
        maxY = Math.min(h, maxY);
      }

      const bw = maxX - minX;
      const bh = maxY - minY;
      if (bw < 3 || bh < 3) return false;

      const beforeLayer = CanvasUtils.cloneCanvas(lc);

      // Máscara da seleção
      const mask = CanvasUtils.createCanvas(w, h);
      const mCtx = mask.getContext("2d");
      mCtx.fillStyle = "#000000";
      mCtx.beginPath();
      if (this._selMode === "rect") {
        mCtx.rect(minX, minY, bw, bh);
      } else {
        mCtx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          mCtx.lineTo(points[i].x, points[i].y);
        }
        mCtx.closePath();
      }
      mCtx.fill();

      // Extrai pixels da camada para o recorte
      const extracted = CanvasUtils.createCanvas(bw, bh);
      const eCtx = extracted.getContext("2d");
      eCtx.drawImage(lc, minX, minY, bw, bh, 0, 0, bw, bh);
      eCtx.globalCompositeOperation = "destination-in";
      eCtx.drawImage(mask, minX, minY, bw, bh, 0, 0, bw, bh);

      if (CanvasUtils.isCanvasEmpty(extracted)) {
        return false;
      }

      // Remove a região recortada da camada original
      const lCtx = lc.getContext("2d");
      lCtx.save();
      lCtx.globalCompositeOperation = "destination-out";
      lCtx.drawImage(mask, 0, 0);
      lCtx.restore();

      this._floating = {
        canvas: extracted,
        x: minX,
        y: minY,
        width: bw,
        height: bh,
        rotation: 0,
        flipH: false,
        flipV: false,
        preLayerSnapshot: beforeLayer
      };

      this.renderComposite();
      this.callbacks.onSelectionChange?.(this.getFloatingTransform());
      return true;
    }

    selectAll() {
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (!layer || !lc || layer.locked || CanvasUtils.isCanvasEmpty(lc)) return false;

      this.commitFloatingSelection();
      const before = CanvasUtils.cloneCanvas(lc);
      const extracted = CanvasUtils.cloneCanvas(lc);
      lc.getContext("2d").clearRect(0, 0, lc.width, lc.height);

      this._floating = {
        canvas: extracted,
        x: 0,
        y: 0,
        width: lc.width,
        height: lc.height,
        rotation: 0,
        flipH: false,
        flipV: false,
        preLayerSnapshot: before
      };

      this.renderComposite();
      this.callbacks.onSelectionChange?.(this.getFloatingTransform());
      return true;
    }

    hasFloatingSelection() {
      return Boolean(this._floating);
    }

    getFloatingTransform() {
      if (!this._floating) return null;
      return {
        x: this._floating.x,
        y: this._floating.y,
        width: this._floating.width,
        height: this._floating.height,
        rotation: this._floating.rotation,
        flipH: this._floating.flipH,
        flipV: this._floating.flipV
      };
    }

    setFloatingTransform(partial) {
      if (!this._floating) return;
      Object.assign(this._floating, partial);
      this._floating.width = Math.max(4, this._floating.width);
      this._floating.height = Math.max(4, this._floating.height);
      this.renderComposite();
      this.callbacks.onSelectionChange?.(this.getFloatingTransform());
    }

    flipFloating(axis) {
      if (!this._floating) return;
      if (axis === "h") this._floating.flipH = !this._floating.flipH;
      else this._floating.flipV = !this._floating.flipV;
      this.renderComposite();
      this.callbacks.onSelectionChange?.(this.getFloatingTransform());
    }

    copyFloating() {
      if (!this._floating) return false;
      this._clipboard = {
        canvas: CanvasUtils.cloneCanvas(this._floating.canvas),
        width: this._floating.width,
        height: this._floating.height
      };
      return true;
    }

    cutFloating() {
      if (!this._floating) return false;
      this.copyFloating();
      return this.deleteFloating();
    }

    duplicateFloating() {
      if (!this._floating) return false;
      const dupCanvas = CanvasUtils.cloneCanvas(this._floating.canvas);
      const nextPos = {
        x: this._floating.x + 18,
        y: this._floating.y + 18,
        width: this._floating.width,
        height: this._floating.height,
        rotation: this._floating.rotation,
        flipH: this._floating.flipH,
        flipV: this._floating.flipV
      };
      this.commitFloatingSelection();
      const lc = this.getActiveLayerCanvas();
      this._floating = {
        canvas: dupCanvas,
        ...nextPos,
        preLayerSnapshot: lc ? CanvasUtils.cloneCanvas(lc) : null
      };
      this.renderComposite();
      this.callbacks.onSelectionChange?.(this.getFloatingTransform());
      return true;
    }

    pasteClipboard() {
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (!this._clipboard || !layer || !lc || layer.locked) return false;

      this.commitFloatingSelection();
      const w = this.project.config.width;
      const h = this.project.config.height;
      this._floating = {
        canvas: CanvasUtils.cloneCanvas(this._clipboard.canvas),
        x: Math.round((w - this._clipboard.width) / 2),
        y: Math.round((h - this._clipboard.height) / 2),
        width: this._clipboard.width,
        height: this._clipboard.height,
        rotation: 0,
        flipH: false,
        flipV: false,
        preLayerSnapshot: CanvasUtils.cloneCanvas(lc)
      };
      this.renderComposite();
      this.callbacks.onSelectionChange?.(this.getFloatingTransform());
      return true;
    }

    deleteFloating() {
      if (!this._floating) return false;
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      const before = this._floating.preLayerSnapshot;
      this._floating = null;

      if (layer && lc && before) {
        this._pushHistory({
          frameIndex: this.frameIndex,
          layerId: layer.id,
          beforeCanvas: before,
          afterCanvas: CanvasUtils.cloneCanvas(lc)
        });
        this.syncLayerCanvasToProject(layer.id);
        this.callbacks.onFrameModified?.(this.frameIndex, layer.id);
      }

      this.renderComposite();
      this.callbacks.onSelectionChange?.(null);
      return true;
    }

    commitFloatingSelection(silent = false) {
      if (!this._floating) return false;
      const fl = this._floating;
      this._floating = null;

      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (layer && lc) {
        const before = fl.preLayerSnapshot || CanvasUtils.cloneCanvas(lc);
        this._drawFloatingToContext(lc.getContext("2d"), fl, 1);

        if (!silent) {
          this._pushHistory({
            frameIndex: this.frameIndex,
            layerId: layer.id,
            beforeCanvas: before,
            afterCanvas: CanvasUtils.cloneCanvas(lc)
          });
        }
        this.syncLayerCanvasToProject(layer.id);
        this.renderComposite();
        if (!silent) {
          this.callbacks.onFrameModified?.(this.frameIndex, layer.id);
        }
      }

      if (!silent) {
        this.callbacks.onSelectionChange?.(null);
      }
      return true;
    }

    async importImageDataUrl(dataUrl) {
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (!layer || !lc || layer.locked) {
        throw new Error("Desbloqueie a camada ativa para importar imagens.");
      }
      const img = await CanvasUtils.loadImage(dataUrl);
      if (!img) throw new Error("Não foi possível carregar a imagem.");

      this.commitFloatingSelection();

      const cw = this.project.config.width;
      const ch = this.project.config.height;
      const fitScale = Math.min(1, (cw * 0.85) / img.naturalWidth, (ch * 0.85) / img.naturalHeight);
      const targetW = Math.max(12, Math.round(img.naturalWidth * fitScale));
      const targetH = Math.max(12, Math.round(img.naturalHeight * fitScale));

      const imgCanvas = CanvasUtils.createCanvas(targetW, targetH);
      const iCtx = imgCanvas.getContext("2d");
      iCtx.imageSmoothingEnabled = true;
      iCtx.imageSmoothingQuality = "high";
      iCtx.drawImage(img, 0, 0, targetW, targetH);

      this._floating = {
        canvas: imgCanvas,
        x: Math.round((cw - targetW) / 2),
        y: Math.round((ch - targetH) / 2),
        width: targetW,
        height: targetH,
        rotation: 0,
        flipH: false,
        flipV: false,
        preLayerSnapshot: CanvasUtils.cloneCanvas(lc)
      };

      this.renderComposite();
      this.callbacks.onSelectionChange?.(this.getFloatingTransform());
      return true;
    }

    insertTextAsSelection(textOpts) {
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (!layer || !lc || layer.locked) return false;
      const text = String(textOpts.text || "").trim();
      if (!text) return false;

      this.commitFloatingSelection();

      const fontSize = Math.max(10, Number(textOpts.fontSize) || 48);
      const fontSpec = `${textOpts.italic ? "italic " : ""}${textOpts.bold ? "bold " : ""}${fontSize}px ${textOpts.fontFamily || "sans-serif"}`;
      const lines = text.split("\n");

      const probe = CanvasUtils.createCanvas(10, 10).getContext("2d");
      probe.font = fontSpec;
      const lineHeight = Math.round(fontSize * 1.24);
      let maxWidth = 20;
      for (const line of lines) {
        maxWidth = Math.max(maxWidth, Math.ceil(probe.measureText(line || " ").width));
      }

      const pad = Math.ceil(fontSize * 0.25);
      const boxW = maxWidth + pad * 2;
      const boxH = lines.length * lineHeight + pad * 2;
      const textCanvas = CanvasUtils.createCanvas(boxW, boxH);
      const ctx = textCanvas.getContext("2d");
      ctx.font = fontSpec;
      ctx.fillStyle = textOpts.color || "#000000";
      ctx.textBaseline = "top";
      ctx.textAlign = textOpts.align || "left";

      let tx = pad;
      if (ctx.textAlign === "center") tx = boxW / 2;
      else if (ctx.textAlign === "right") tx = boxW - pad;

      lines.forEach((line, i) => {
        ctx.fillText(line, tx, pad + i * lineHeight);
      });

      const cw = this.project.config.width;
      const ch = this.project.config.height;
      this._floating = {
        canvas: textCanvas,
        x: Math.round((cw - boxW) / 2),
        y: Math.round((ch - boxH) / 2),
        width: boxW,
        height: boxH,
        rotation: 0,
        flipH: false,
        flipV: false,
        preLayerSnapshot: CanvasUtils.cloneCanvas(lc)
      };

      this.renderComposite();
      this.callbacks.onSelectionChange?.(this.getFloatingTransform());
      return true;
    }

    clearActiveLayerOnFrame() {
      const layer = this.getActiveLayer();
      const lc = this.getActiveLayerCanvas();
      if (!layer || !lc || layer.locked || CanvasUtils.isCanvasEmpty(lc)) return false;

      this.commitFloatingSelection();
      const before = CanvasUtils.cloneCanvas(lc);
      lc.getContext("2d").clearRect(0, 0, lc.width, lc.height);

      this._pushHistory({
        frameIndex: this.frameIndex,
        layerId: layer.id,
        beforeCanvas: before,
        afterCanvas: CanvasUtils.cloneCanvas(lc)
      });
      this.syncLayerCanvasToProject(layer.id);
      this.renderComposite();
      this.callbacks.onFrameModified?.(this.frameIndex, layer.id);
      return true;
    }

    /* ---------- HISTÓRICO (UNDO / REDO) ---------- */
    _pushHistory(entry) {
      if (this.historyIndex < this.history.length - 1) {
        this.history = this.history.slice(0, this.historyIndex + 1);
      }
      this.history.push(entry);
      if (this.history.length > this.maxHistory) {
        this.history.shift();
      }
      this.historyIndex = this.history.length - 1;
      this.callbacks.onHistoryStateChange?.();
    }

    clearHistory() {
      this.history = [];
      this.historyIndex = -1;
      this.callbacks.onHistoryStateChange?.();
    }

    canUndo() {
      return this.historyIndex >= 0;
    }

    canRedo() {
      return this.historyIndex < this.history.length - 1;
    }

    async undo() {
      if (!this.canUndo()) return false;
      this.commitFloatingSelection(true);
      const entry = this.history[this.historyIndex];
      this.historyIndex--;
      await this._applyHistorySnapshot(entry.frameIndex, entry.layerId, entry.beforeCanvas);
      this.callbacks.onHistoryStateChange?.();
      return true;
    }

    async redo() {
      if (!this.canRedo()) return false;
      this.commitFloatingSelection(true);
      this.historyIndex++;
      const entry = this.history[this.historyIndex];
      await this._applyHistorySnapshot(entry.frameIndex, entry.layerId, entry.afterCanvas);
      this.callbacks.onHistoryStateChange?.();
      return true;
    }

    async _applyHistorySnapshot(targetFrameIdx, layerId, snapshotCanvas) {
      if (!this.project || !this.project.frames[targetFrameIdx]) return;
      const frame = this.project.frames[targetFrameIdx];

      if (CanvasUtils.isCanvasEmpty(snapshotCanvas)) {
        delete frame.cels[layerId];
      } else {
        const url = snapshotCanvas.toDataURL("image/png");
        frame.cels[layerId] = url;
        await CanvasUtils.loadImage(url);
      }

      if (targetFrameIdx !== this.frameIndex) {
        await this.callbacks.onRequestFrameSwitch?.(targetFrameIdx);
      } else {
        const lc = this.layerCanvases.get(layerId);
        if (lc) {
          const ctx = lc.getContext("2d");
          ctx.clearRect(0, 0, lc.width, lc.height);
          ctx.drawImage(snapshotCanvas, 0, 0);
        }
        this.renderComposite();
        if (this.frameIndex === 0) this.updateProjectThumbnail();
        this.callbacks.onFrameModified?.(targetFrameIdx, layerId);
      }
    }

    async resizeProjectCanvas(newW, newH, mode = "crop") {
      if (!this.project) return;
      this.commitFloatingSelection();

      const oldW = this.project.config.width;
      const oldH = this.project.config.height;

      if (oldW !== newW || oldH !== newH) {
        if (this.project.config.bgImage) {
          this.project.config.bgImage = await CanvasUtils.resizeDataURL(
            this.project.config.bgImage,
            oldW,
            oldH,
            newW,
            newH,
            mode
          );
        }

        for (const frame of this.project.frames) {
          for (const [layerId, celUrl] of Object.entries(frame.cels || {})) {
            if (!celUrl) continue;
            frame.cels[layerId] = await CanvasUtils.resizeDataURL(celUrl, oldW, oldH, newW, newH, mode);
          }
        }

        this.project.config.width = newW;
        this.project.config.height = newH;
        this.clearHistory();
        this._resizeStageCanvases();
        await CanvasUtils.preloadProjectImages(this.project);
      }

      await this.loadFrame(this.frameIndex);
    }
  }

  /* =========================================================
     5. MOTOR DE ÁUDIO (WEB AUDIO API, WAVEFORM, MIC E SFX)
     ========================================================= */
  class AudioEngine {
    constructor() {
      this._ctx = null;
      this._bufferCache = new Map();
      this._activeNodes = [];
      this._micStream = null;
      this._micRecorder = null;
      this._micChunks = [];
    }

    getContext() {
      if (!this._ctx) {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (!AudioCtx) throw new Error("Web Audio API não suportada neste navegador.");
        this._ctx = new AudioCtx();
      }
      if (this._ctx.state === "suspended") {
        this._ctx.resume().catch(() => {});
      }
      return this._ctx;
    }

    async decodeClip(clip) {
      if (!clip?.dataUrl) return null;
      if (this._bufferCache.has(clip.dataUrl)) {
        return this._bufferCache.get(clip.dataUrl);
      }

      const ctx = this.getContext();
      const bytes = StorageUtils.dataURLToUint8Array(clip.dataUrl);
      const arrayBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const audioBuffer = await ctx.decodeAudioData(arrayBuf);
      const peaks = this.computeWaveformPeaks(audioBuffer, 240);
      const entry = {
        audioBuffer,
        durationSec: audioBuffer.duration,
        peaks
      };
      this._bufferCache.set(clip.dataUrl, entry);
      return entry;
    }

    computeWaveformPeaks(audioBuffer, bucketCount = 240) {
      const channel = audioBuffer.getChannelData(0);
      const len = channel.length;
      const step = Math.max(1, Math.floor(len / bucketCount));
      const peaks = new Float32Array(bucketCount);

      for (let i = 0; i < bucketCount; i++) {
        const start = i * step;
        const end = Math.min(len, start + step);
        let max = 0;
        for (let j = start; j < end; j++) {
          const v = Math.abs(channel[j]);
          if (v > max) max = v;
        }
        peaks[i] = max;
      }
      return peaks;
    }

    drawWaveform(canvas, peaks, color = "#38bdf8") {
      if (!canvas || !peaks) return;
      const ctx = canvas.getContext("2d");
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      ctx.fillStyle = color;
      const barW = Math.max(1, w / peaks.length);
      const midY = h / 2;

      for (let i = 0; i < peaks.length; i++) {
        const amp = Math.max(0.08, peaks[i]) * (h * 0.44);
        const x = i * barW;
        ctx.fillRect(x, midY - amp, Math.max(1, barW - 0.5), amp * 2);
      }
    }

    async startTimelineAudio(project, startTick, masterMuted = false) {
      this.stopAll();
      if (masterMuted || !project?.audioClips?.length) return;

      const ctx = this.getContext();
      const fps = Math.max(1, project.config.fps || 12);
      const startTimeSec = startTick / fps;
      const now = ctx.currentTime + 0.02;

      for (const clip of project.audioClips) {
        if (clip.muted) continue;
        const decoded = await this.decodeClip(clip).catch(() => null);
        if (!decoded) continue;

        const clipStartSec = (clip.startFrame || 0) / fps;
        const trimStart = Math.max(0, clip.trimStartSec || 0);
        const trimEnd = clip.trimEndSec != null ? Math.min(decoded.durationSec, clip.trimEndSec) : decoded.durationSec;
        const playableDur = Math.max(0, trimEnd - trimStart);
        if (playableDur <= 0.01) continue;

        const clipEndTimelineSec = clipStartSec + playableDur;
        if (clipEndTimelineSec <= startTimeSec) continue;

        const src = ctx.createBufferSource();
        src.buffer = decoded.audioBuffer;
        const gain = ctx.createGain();
        gain.gain.value = ColorUtils.clamp(clip.volume ?? 1, 0, 2);

        src.connect(gain);
        gain.connect(ctx.destination);

        if (startTimeSec <= clipStartSec) {
          const delay = clipStartSec - startTimeSec;
          src.start(now + delay, trimStart, playableDur);
        } else {
          const offsetInsideClip = startTimeSec - clipStartSec;
          src.start(now, trimStart + offsetInsideClip, playableDur - offsetInsideClip);
        }

        this._activeNodes.push(src);
      }
    }

    stopAll() {
      for (const node of this._activeNodes) {
        try {
          node.stop();
          node.disconnect();
        } catch (_) {
          // Ignora nó já encerrado
        }
      }
      this._activeNodes = [];
    }

    /* ---------- GRAVAÇÃO DE MICROFONE ---------- */
    async startMicRecording(onLevel) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("A captura de microfone não está disponível neste navegador ou protocolo.");
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this._micStream = stream;
      this._micChunks = [];

      const ctx = this.getContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      let active = true;

      const tickMeter = () => {
        if (!active) return;
        analyser.getByteFrequencyData(dataArray);
        onLevel?.(dataArray);
        requestAnimationFrame(tickMeter);
      };
      tickMeter();

      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";

      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      this._micRecorder = recorder;
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this._micChunks.push(e.data);
      };
      recorder.start(100);

      return () => {
        active = false;
        source.disconnect();
      };
    }

    stopMicRecording() {
      return new Promise((resolve, reject) => {
        if (!this._micRecorder) {
          reject(new Error("Nenhuma gravação ativa."));
          return;
        }
        const rec = this._micRecorder;
        rec.onstop = async () => {
          const blob = new Blob(this._micChunks, { type: rec.mimeType || "audio/webm" });
          if (this._micStream) {
            this._micStream.getTracks().forEach((t) => t.stop());
            this._micStream = null;
          }
          this._micRecorder = null;
          const dataUrl = await StorageUtils.blobToDataURL(blob);
          const decoded = await this.decodeClip({ dataUrl }).catch(() => null);
          resolve({
            dataUrl,
            mimeType: blob.type || "audio/webm",
            durationSec: decoded ? decoded.durationSec : 1
          });
        };
        rec.stop();
      });
    }

    /* ---------- SINTETIZADOR LOCAL DE EFEITOS SONOROS (WAV) ---------- */
    async generateSfxDataURL(presetId) {
      const sampleRate = 44100;
      const durations = {
        pop: 0.18,
        boing: 0.45,
        whoosh: 0.35,
        laser: 0.28,
        coin: 0.36,
        impact: 0.3
      };
      const dur = durations[presetId] || 0.3;
      const offline = new OfflineAudioContext(1, Math.ceil(sampleRate * dur), sampleRate);

      if (presetId === "pop") {
        const osc = offline.createOscillator();
        const gain = offline.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(220, 0);
        osc.frequency.exponentialRampToValueAtTime(760, 0.08);
        gain.gain.setValueAtTime(0.01, 0);
        gain.gain.linearRampToValueAtTime(0.7, 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, dur);
        osc.connect(gain).connect(offline.destination);
        osc.start(0);
        osc.stop(dur);
      } else if (presetId === "boing") {
        const osc = offline.createOscillator();
        const lfo = offline.createOscillator();
        const lfoGain = offline.createGain();
        const gain = offline.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(160, 0);
        osc.frequency.exponentialRampToValueAtTime(480, 0.22);
        osc.frequency.exponentialRampToValueAtTime(260, dur);
        lfo.frequency.value = 18;
        lfoGain.gain.value = 35;
        lfo.connect(lfoGain).connect(osc.frequency);
        gain.gain.setValueAtTime(0.75, 0);
        gain.gain.exponentialRampToValueAtTime(0.001, dur);
        osc.connect(gain).connect(offline.destination);
        lfo.start(0);
        osc.start(0);
        lfo.stop(dur);
        osc.stop(dur);
      } else if (presetId === "whoosh") {
        const bufSize = Math.ceil(sampleRate * dur);
        const noiseBuf = offline.createBuffer(1, bufSize, sampleRate);
        const ch = noiseBuf.getChannelData(0);
        for (let i = 0; i < bufSize; i++) ch[i] = Math.random() * 2 - 1;
        const src = offline.createBufferSource();
        src.buffer = noiseBuf;
        const filter = offline.createBiquadFilter();
        filter.type = "bandpass";
        filter.Q.value = 2.4;
        filter.frequency.setValueAtTime(250, 0);
        filter.frequency.exponentialRampToValueAtTime(2400, dur * 0.45);
        filter.frequency.exponentialRampToValueAtTime(320, dur);
        const gain = offline.createGain();
        gain.gain.setValueAtTime(0.01, 0);
        gain.gain.linearRampToValueAtTime(0.85, dur * 0.35);
        gain.gain.exponentialRampToValueAtTime(0.001, dur);
        src.connect(filter).connect(gain).connect(offline.destination);
        src.start(0);
      } else if (presetId === "laser") {
        const osc = offline.createOscillator();
        const gain = offline.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(1250, 0);
        osc.frequency.exponentialRampToValueAtTime(140, dur);
        gain.gain.setValueAtTime(0.45, 0);
        gain.gain.exponentialRampToValueAtTime(0.001, dur);
        osc.connect(gain).connect(offline.destination);
        osc.start(0);
        osc.stop(dur);
      } else if (presetId === "coin") {
        const osc = offline.createOscillator();
        const gain = offline.createGain();
        osc.type = "square";
        osc.frequency.setValueAtTime(987.77, 0);
        osc.frequency.setValueAtTime(1318.51, 0.085);
        gain.gain.setValueAtTime(0.32, 0);
        gain.gain.exponentialRampToValueAtTime(0.001, dur);
        osc.connect(gain).connect(offline.destination);
        osc.start(0);
        osc.stop(dur);
      } else {
        const osc = offline.createOscillator();
        const gain = offline.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(145, 0);
        osc.frequency.exponentialRampToValueAtTime(34, dur);
        gain.gain.setValueAtTime(0.95, 0);
        gain.gain.exponentialRampToValueAtTime(0.001, dur);
        osc.connect(gain).connect(offline.destination);
        osc.start(0);
        osc.stop(dur);
      }

      const rendered = await offline.startRendering();
      const wavBytes = this.encodeWav(rendered);
      const dataUrl = StorageUtils.uint8ArrayToDataURL(wavBytes, "audio/wav");
      return { dataUrl, mimeType: "audio/wav", durationSec: dur };
    }

    encodeWav(audioBuffer) {
      const samples = audioBuffer.getChannelData(0);
      const sampleRate = audioBuffer.sampleRate;
      const dataSize = samples.length * 2;
      const buffer = new ArrayBuffer(44 + dataSize);
      const view = new DataView(buffer);

      const writeStr = (offset, str) => {
        for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
      };

      writeStr(0, "RIFF");
      view.setUint32(4, 36 + dataSize, true);
      writeStr(8, "WAVE");
      writeStr(12, "fmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, "data");
      view.setUint32(40, dataSize, true);

      let offset = 44;
      for (let i = 0; i < samples.length; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        offset += 2;
      }

      return new Uint8Array(buffer);
    }
  }

  /* =========================================================
     6. ENCODER GIF89A PURO EM JAVASCRIPT (QUANTIZAÇÃO + LZW)
     ========================================================= */
  const GifEncoder = {
    buildPaletteMedianCut(framesImageData, maxColors = 255) {
      const sampleMap = new Map();
      for (const imgData of framesImageData) {
        const d = imgData.data;
        const step = Math.max(4, Math.floor((d.length / 4) / 6000) * 4);
        for (let i = 0; i < d.length; i += step) {
          if (d[i + 3] < 128) continue;
          const r5 = d[i] >> 3;
          const g5 = d[i + 1] >> 3;
          const b5 = d[i + 2] >> 3;
          const key = (r5 << 10) | (g5 << 5) | b5;
          sampleMap.set(key, (sampleMap.get(key) || 0) + 1);
        }
      }

      if (sampleMap.size === 0) {
        const fallback = new Uint8Array(256 * 3);
        fallback[0] = 255; fallback[1] = 255; fallback[2] = 255;
        return fallback;
      }

      const points = [];
      for (const [key, count] of sampleMap.entries()) {
        points.push({
          r: ((key >> 10) & 31) << 3,
          g: ((key >> 5) & 31) << 3,
          b: (key & 31) << 3,
          count
        });
      }

      let boxes = [points];
      while (boxes.length < maxColors) {
        let bestIdx = -1;
        let bestRange = 0;
        let splitAxis = "r";

        for (let i = 0; i < boxes.length; i++) {
          const box = boxes[i];
          if (box.length <= 1) continue;
          let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
          for (const p of box) {
            if (p.r < rMin) rMin = p.r; if (p.r > rMax) rMax = p.r;
            if (p.g < gMin) gMin = p.g; if (p.g > gMax) gMax = p.g;
            if (p.b < bMin) bMin = p.b; if (p.b > bMax) bMax = p.b;
          }
          const rr = rMax - rMin;
          const gr = gMax - gMin;
          const br = bMax - bMin;
          const maxR = Math.max(rr, gr, br);
          if (maxR > bestRange) {
            bestRange = maxR;
            bestIdx = i;
            splitAxis = maxR === rr ? "r" : maxR === gr ? "g" : "b";
          }
        }

        if (bestIdx === -1) break;
        const target = boxes.splice(bestIdx, 1)[0];
        target.sort((a, b) => a[splitAxis] - b[splitAxis]);
        const mid = Math.floor(target.length / 2);
        boxes.push(target.slice(0, mid), target.slice(mid));
      }

      const palette = new Uint8Array(256 * 3);
      for (let i = 0; i < Math.min(255, boxes.length); i++) {
        let sr = 0, sg = 0, sb = 0, total = 0;
        for (const p of boxes[i]) {
          sr += p.r * p.count;
          sg += p.g * p.count;
          sb += p.b * p.count;
          total += p.count;
        }
        palette[i * 3] = Math.round(sr / total);
        palette[i * 3 + 1] = Math.round(sg / total);
        palette[i * 3 + 2] = Math.round(sb / total);
      }
      return palette;
    },

    mapFrameToIndices(imgData, palette, lut, transparentIndex = 255, useAlpha = false) {
      const d = imgData.data;
      const total = imgData.width * imgData.height;
      const out = new Uint8Array(total);
      const palLen = 255;

      for (let i = 0; i < total; i++) {
        const p = i * 4;
        if (useAlpha && d[p + 3] < 128) {
          out[i] = transparentIndex;
          continue;
        }
        const key = ((d[p] >> 3) << 10) | ((d[p + 1] >> 3) << 5) | (d[p + 2] >> 3);
        let mapped = lut[key];
        if (mapped === -1) {
          let bestIdx = 0;
          let bestDist = Infinity;
          const r = d[p], g = d[p + 1], b = d[p + 2];
          for (let c = 0; c < palLen; c++) {
            const dr = r - palette[c * 3];
            const dg = g - palette[c * 3 + 1];
            const db = b - palette[c * 3 + 2];
            const dist = dr * dr + dg * dg + db * db;
            if (dist < bestDist) {
              bestDist = dist;
              bestIdx = c;
              if (dist === 0) break;
            }
          }
          lut[key] = bestIdx;
          mapped = bestIdx;
        }
        out[i] = mapped;
      }
      return out;
    },

    lzwEncode(indices, minCodeSize = 8) {
      const clearCode = 1 << minCodeSize;
      const eoiCode = clearCode + 1;
      const output = [];

      let codeSize = minCodeSize + 1;
      let nextCode = eoiCode + 1;
      let dict = new Map();

      let bitBuf = 0;
      let bitCnt = 0;
      let subBlock = [];

      const pushBits = (code, bits) => {
        bitBuf |= code << bitCnt;
        bitCnt += bits;
        while (bitCnt >= 8) {
          subBlock.push(bitBuf & 0xff);
          if (subBlock.length === 255) {
            output.push(255, ...subBlock);
            subBlock = [];
          }
          bitBuf >>= 8;
          bitCnt -= 8;
        }
      };

      const resetDict = () => {
        dict.clear();
        codeSize = minCodeSize + 1;
        nextCode = eoiCode + 1;
      };

      pushBits(clearCode, codeSize);
      let prefix = indices[0];

      for (let i = 1; i < indices.length; i++) {
        const k = indices[i];
        const key = (prefix << 9) | k;
        const found = dict.get(key);
        if (found !== undefined) {
          prefix = found;
        } else {
          pushBits(prefix, codeSize);
          if (nextCode < 4096) {
            dict.set(key, nextCode);
            if (nextCode === (1 << codeSize) && codeSize < 12) {
              codeSize++;
            }
            nextCode++;
          } else {
            pushBits(clearCode, codeSize);
            resetDict();
          }
          prefix = k;
        }
      }

      pushBits(prefix, codeSize);
      pushBits(eoiCode, codeSize);

      if (bitCnt > 0) {
        subBlock.push(bitBuf & 0xff);
      }
      if (subBlock.length > 0) {
        output.push(subBlock.length, ...subBlock);
      }
      output.push(0); // Terminador de sub-blocos
      return new Uint8Array(output);
    },

    encode(frames, width, height, options = {}) {
      const loop = options.loop !== false;
      const transparent = Boolean(options.transparent);
      const imageDataList = frames.map((f) => f.imageData);
      const palette = this.buildPaletteMedianCut(imageDataList, 255);
      const lut = new Int16Array(32768).fill(-1);

      const chunks = [];
      const pushBytes = (...arr) => chunks.push(new Uint8Array(arr));

      // Header GIF89a
      chunks.push(new TextEncoder().encode("GIF89a"));

      // Logical Screen Descriptor
      pushBytes(
        width & 0xff, (width >> 8) & 0xff,
        height & 0xff, (height >> 8) & 0xff,
        0xf7, // Global Color Table (256 cores)
        0,
        0
      );

      // Global Color Table (768 bytes)
      chunks.push(palette);

      // Netscape 2.0 Loop Extension
      if (loop) {
        pushBytes(
          0x21, 0xff, 0x0b,
          0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
          0x03, 0x01, 0x00, 0x00, 0x00
        );
      }

      for (let i = 0; i < frames.length; i++) {
        const delayCs = Math.max(2, Math.round(frames[i].delayMs / 10));
        const gceFlags = transparent ? 0x09 : 0x04; // Restore bg se transparente

        // Graphic Control Extension
        pushBytes(
          0x21, 0xf9, 0x04,
          gceFlags,
          delayCs & 0xff, (delayCs >> 8) & 0xff,
          255,
          0x00
        );

        // Image Descriptor
        pushBytes(
          0x2c,
          0, 0, 0, 0,
          width & 0xff, (width >> 8) & 0xff,
          height & 0xff, (height >> 8) & 0xff,
          0x00
        );

        // LZW Minimum Code Size + Dados
        pushBytes(8);
        const indices = this.mapFrameToIndices(frames[i].imageData, palette, lut, 255, transparent);
        chunks.push(this.lzwEncode(indices, 8));
        options.onProgress?.((i + 1) / frames.length);
      }

      pushBytes(0x3b); // GIF Trailer
      return new Blob(chunks, { type: "image/gif" });
    }
  };

  /* =========================================================
     7. MOTOR DE EXPORTAÇÃO FINAL (VÍDEO, GIF, PNG ZIP, SHEET)
     ========================================================= */
  const ExportEngine = {
    getSupportedVideoFormats() {
      const candidates = [
        { mime: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4", label: "MP4 (H.264 + AAC)" },
        { mime: "video/mp4", ext: "mp4", label: "MP4 Padrão" },
        { mime: "video/webm;codecs=vp9,opus", ext: "webm", label: "WebM (VP9 + Opus — Alta Qualidade)" },
        { mime: "video/webm;codecs=vp8,opus", ext: "webm", label: "WebM (VP8 + Opus)" },
        { mime: "video/webm", ext: "webm", label: "WebM Padrão" }
      ];
      if (typeof global.MediaRecorder === "undefined") return [];
      return candidates.filter((c) => MediaRecorder.isTypeSupported(c.mime));
    },

    async exportVideo(project, options = {}, onProgress) {
      const scale = Number(options.scale) || 1;
      const outW = Math.max(16, Math.round(project.config.width * scale) & ~1);
      const outH = Math.max(16, Math.round(project.config.height * scale) & ~1);
      const fps = Math.max(1, project.config.fps || 12);
      const startIdx = ColorUtils.clamp((options.startFrame || 1) - 1, 0, project.frames.length - 1);
      const endIdx = ColorUtils.clamp((options.endFrame || project.frames.length) - 1, startIdx, project.frames.length - 1);

      onProgress?.(0.05, "Pré-carregando quadros...");
      await CanvasUtils.preloadProjectImages(project);

      const renderCanvas = CanvasUtils.createCanvas(outW, outH);
      const renderedFrames = [];
      let totalTicks = 0;

      for (let i = startIdx; i <= endIdx; i++) {
        const frm = project.frames[i];
        const snap = CanvasUtils.createCanvas(outW, outH);
        await CanvasUtils.renderFrameComposite(project, frm, snap, { transparentBg: false });
        const ticks = Math.max(1, frm.duration || 1);
        renderedFrames.push({ canvas: snap, ticks });
        totalTicks += ticks;
      }

      const totalDurationMs = (totalTicks / fps) * 1000;
      const videoStream = renderCanvas.captureStream(fps);
      const tracks = [...videoStream.getVideoTracks()];

      let exportAudioCtx = null;
      const includeAudio = Boolean(options.includeAudio) && project.audioClips.length > 0;
      if (includeAudio) {
        try {
          const AudioCtx = global.AudioContext || global.webkitAudioContext;
          exportAudioCtx = new AudioCtx();
          const dest = exportAudioCtx.createMediaStreamDestination();
          let offsetTicks = 0;
          for (let i = 0; i < startIdx; i++) {
            offsetTicks += Math.max(1, project.frames[i].duration || 1);
          }
          const rangeStartSec = offsetTicks / fps;
          const rangeEndSec = rangeStartSec + totalDurationMs / 1000;
          const now = exportAudioCtx.currentTime + 0.05;

          for (const clip of project.audioClips) {
            if (clip.muted) continue;
            const bytes = StorageUtils.dataURLToUint8Array(clip.dataUrl);
            const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
            const audioBuf = await exportAudioCtx.decodeAudioData(buf);

            const clipStartSec = (clip.startFrame || 0) / fps;
            const trimStart = Math.max(0, clip.trimStartSec || 0);
            const trimEnd = clip.trimEndSec != null ? Math.min(audioBuf.duration, clip.trimEndSec) : audioBuf.duration;
            const clipDur = Math.max(0, trimEnd - trimStart);
            const clipEndSec = clipStartSec + clipDur;

            if (clipEndSec <= rangeStartSec || clipStartSec >= rangeEndSec || clipDur <= 0) continue;

            const src = exportAudioCtx.createBufferSource();
            src.buffer = audioBuf;
            const gain = exportAudioCtx.createGain();
            gain.gain.value = ColorUtils.clamp(clip.volume ?? 1, 0, 2);
            src.connect(gain).connect(dest);

            if (rangeStartSec <= clipStartSec) {
              const delay = clipStartSec - rangeStartSec;
              const maxPlay = Math.min(clipDur, rangeEndSec - clipStartSec);
              src.start(now + delay, trimStart, maxPlay);
            } else {
              const skip = rangeStartSec - clipStartSec;
              const maxPlay = Math.min(clipDur - skip, rangeEndSec - rangeStartSec);
              src.start(now, trimStart + skip, maxPlay);
            }
          }

          tracks.push(...dest.stream.getAudioTracks());
        } catch (_) {
          // Segue sem áudio caso falhe decodificação
        }
      }

      const combinedStream = new MediaStream(tracks);
      const supported = this.getSupportedVideoFormats();
      const chosenMime = options.mimeType || supported[0]?.mime || "video/webm";
      const ext = chosenMime.includes("mp4") ? "mp4" : "webm";

      const recorder = new MediaRecorder(combinedStream, {
        mimeType: MediaRecorder.isTypeSupported(chosenMime) ? chosenMime : undefined,
        videoBitsPerSecond: Math.max(1500000, Math.round(outW * outH * 4))
      });

      const recordedChunks = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recordedChunks.push(e.data);
      };

      const donePromise = new Promise((resolve) => {
        recorder.onstop = () => {
          if (exportAudioCtx) {
            exportAudioCtx.close().catch(() => {});
          }
          resolve(new Blob(recordedChunks, { type: chosenMime }));
        };
      });

      const tickMs = 1000 / fps;
      let currentTimelineIdx = 0;
      const expandedTimeline = [];
      for (const item of renderedFrames) {
        for (let t = 0; t < item.ticks; t++) expandedTimeline.push(item.canvas);
      }

      const rCtx = renderCanvas.getContext("2d");
      rCtx.drawImage(expandedTimeline[0], 0, 0);
      recorder.start(100);
      const startTime = performance.now();

      await new Promise((resolve) => {
        const step = () => {
          const elapsed = performance.now() - startTime;
          const idx = Math.floor(elapsed / tickMs);
          if (idx >= expandedTimeline.length) {
            onProgress?.(0.98, "Finalizando arquivo de vídeo...");
            recorder.stop();
            resolve();
            return;
          }
          if (idx !== currentTimelineIdx) {
            currentTimelineIdx = idx;
            rCtx.clearRect(0, 0, outW, outH);
            rCtx.drawImage(expandedTimeline[idx], 0, 0);
          }
          onProgress?.(
            0.1 + (elapsed / totalDurationMs) * 0.85,
            `Gravando vídeo (${Math.min(idx + 1, expandedTimeline.length)}/${expandedTimeline.length} ticks)...`
          );
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

      const videoBlob = await donePromise;
      const safeName = StorageUtils.sanitizeFilename(options.filename || project.name);
      StorageUtils.downloadBlob(videoBlob, `${safeName}.${ext}`);
      onProgress?.(1, "Exportação concluída!");
      return `${safeName}.${ext}`;
    },

    async exportGIF(project, options = {}, onProgress) {
      const scale = Number(options.scale) || 1;
      const outW = Math.max(16, Math.round(project.config.width * scale));
      const outH = Math.max(16, Math.round(project.config.height * scale));
      const fps = Math.max(1, project.config.fps || 12);
      const startIdx = ColorUtils.clamp((options.startFrame || 1) - 1, 0, project.frames.length - 1);
      const endIdx = ColorUtils.clamp((options.endFrame || project.frames.length) - 1, startIdx, project.frames.length - 1);

      onProgress?.(0.05, "Renderizando quadros para GIF...");
      await CanvasUtils.preloadProjectImages(project);

      const work = CanvasUtils.createCanvas(outW, outH);
      const ctx = work.getContext("2d", { willReadFrequently: true });
      const gifFrames = [];

      for (let i = startIdx; i <= endIdx; i++) {
        const frm = project.frames[i];
        await CanvasUtils.renderFrameComposite(project, frm, work, {
          transparentBg: Boolean(project.config.bgTransparent)
        });
        const imgData = ctx.getImageData(0, 0, outW, outH);
        const delayMs = Math.round(((frm.duration || 1) / fps) * 1000);
        gifFrames.push({ imageData: imgData, delayMs });
        onProgress?.(0.1 + ((i - startIdx + 1) / (endIdx - startIdx + 1)) * 0.4, `Preparando quadro ${i + 1}...`);
      }

      onProgress?.(0.55, "Codificando paleta e compressão GIF LZW...");
      await new Promise((r) => setTimeout(r, 20));

      const gifBlob = GifEncoder.encode(gifFrames, outW, outH, {
        loop: options.loop !== false,
        transparent: Boolean(project.config.bgTransparent),
        onProgress: (p) => onProgress?.(0.55 + p * 0.45, "Codificando GIF...")
      });

      const safeName = StorageUtils.sanitizeFilename(options.filename || project.name);
      StorageUtils.downloadBlob(gifBlob, `${safeName}.gif`);
      onProgress?.(1, "GIF exportado com sucesso!");
      return `${safeName}.gif`;
    },

    async exportPNGSequenceZip(project, options = {}, onProgress) {
      const scale = Number(options.scale) || 1;
      const outW = Math.max(16, Math.round(project.config.width * scale));
      const outH = Math.max(16, Math.round(project.config.height * scale));
      const startIdx = ColorUtils.clamp((options.startFrame || 1) - 1, 0, project.frames.length - 1);
      const endIdx = ColorUtils.clamp((options.endFrame || project.frames.length) - 1, startIdx, project.frames.length - 1);

      await CanvasUtils.preloadProjectImages(project);
      const work = CanvasUtils.createCanvas(outW, outH);
      const entries = [];

      for (let i = startIdx; i <= endIdx; i++) {
        await CanvasUtils.renderFrameComposite(project, project.frames[i], work, {
          transparentBg: Boolean(options.transparentBg)
        });
        const dataUrl = work.toDataURL("image/png");
        const num = String(i + 1).padStart(4, "0");
        entries.push({
          path: `frame_${num}.png`,
          data: StorageUtils.dataURLToUint8Array(dataUrl)
        });
        onProgress?.((i - startIdx + 1) / (endIdx - startIdx + 1), `Exportando quadro ${i + 1}...`);
      }

      const zipBlob = FlipStudio.ZipIO.createZipBlob(entries);
      const safeName = StorageUtils.sanitizeFilename(options.filename || project.name);
      StorageUtils.downloadBlob(zipBlob, `${safeName}_frames_png.zip`);
      onProgress?.(1, "Sequência PNG exportada!");
      return `${safeName}_frames_png.zip`;
    },

    async exportSpriteSheet(project, options = {}, onProgress) {
      const scale = Number(options.scale) || 1;
      const fw = Math.max(16, Math.round(project.config.width * scale));
      const fh = Math.max(16, Math.round(project.config.height * scale));
      const startIdx = ColorUtils.clamp((options.startFrame || 1) - 1, 0, project.frames.length - 1);
      const endIdx = ColorUtils.clamp((options.endFrame || project.frames.length) - 1, startIdx, project.frames.length - 1);
      const count = endIdx - startIdx + 1;
      const cols = Math.max(1, Math.min(count, Number(options.columns) || 4));
      const rows = Math.ceil(count / cols);

      await CanvasUtils.preloadProjectImages(project);
      const sheet = CanvasUtils.createCanvas(fw * cols, fh * rows);
      const sCtx = sheet.getContext("2d");
      const cell = CanvasUtils.createCanvas(fw, fh);
      const framesMeta = [];

      for (let idx = 0; idx < count; idx++) {
        const frameIdx = startIdx + idx;
        await CanvasUtils.renderFrameComposite(project, project.frames[frameIdx], cell, {
          transparentBg: Boolean(options.transparentBg)
        });
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = col * fw;
        const y = row * fh;
        sCtx.drawImage(cell, x, y);
        framesMeta.push({
          index: frameIdx + 1,
          x,
          y,
          width: fw,
          height: fh,
          durationTicks: project.frames[frameIdx].duration || 1
        });
        onProgress?.((idx + 1) / count, `Montando Sprite Sheet (${idx + 1}/${count})...`);
      }

      const safeName = StorageUtils.sanitizeFilename(options.filename || project.name);
      const pngBytes = StorageUtils.dataURLToUint8Array(sheet.toDataURL("image/png"));
      const jsonText = JSON.stringify(
        {
          name: project.name,
          fps: project.config.fps,
          frameWidth: fw,
          frameHeight: fh,
          columns: cols,
          rows,
          frames: framesMeta
        },
        null,
        2
      );

      const zipBlob = FlipStudio.ZipIO.createZipBlob([
        { path: `${safeName}_spritesheet.png`, data: pngBytes },
        { path: `${safeName}_spritesheet.json`, data: jsonText }
      ]);

      StorageUtils.downloadBlob(zipBlob, `${safeName}_spritesheet.zip`);
      onProgress?.(1, "Sprite Sheet exportado!");
      return `${safeName}_spritesheet.zip`;
    }
  };

  /* =========================================================
     8. GERADOR DE PROJETO DEMONSTRATIVO (BOLA QUICANDO 12 FPS)
     ========================================================= */
  const DemoGenerator = {
    async createBounceDemoProject() {
      const proj = FlipStudio.ProjectSchema.createBlank({
        name: "Demo - Bola Quicando",
        width: 800,
        height: 600,
        aspectRatio: "4:3",
        fps: 12,
        bgColor: "#f8f3e6"
      });

      const layerBg = proj.layers[0];
      layerBg.name = "Cenário";
      const layerBall = {
        id: StorageUtils.uid("lyr"),
        name: "Bola",
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: "source-over"
      };
      proj.layers.push(layerBall);

      const positions = [
        { y: 120, sx: 1, sy: 1 },
        { y: 175, sx: 0.96, sy: 1.06 },
        { y: 270, sx: 0.9, sy: 1.14 },
        { y: 400, sx: 0.85, sy: 1.22 },
        { y: 468, sx: 1.32, sy: 0.68 },
        { y: 375, sx: 0.88, sy: 1.16 },
        { y: 235, sx: 0.94, sy: 1.08 },
        { y: 145, sx: 0.99, sy: 1.02 }
      ];

      proj.frames = [];
      const cBg = CanvasUtils.createCanvas(800, 600);
      const bgCtx = cBg.getContext("2d");
      bgCtx.strokeStyle = "#334155";
      bgCtx.lineWidth = 6;
      bgCtx.lineCap = "round";
      bgCtx.beginPath();
      bgCtx.moveTo(90, 505);
      bgCtx.lineTo(710, 505);
      bgCtx.stroke();
      const groundUrl = cBg.toDataURL("image/png");

      for (let i = 0; i < positions.length; i++) {
        const pos = positions[i];
        const cBall = CanvasUtils.createCanvas(800, 600);
        const ctx = cBall.getContext("2d");

        // Sombra no chão
        const heightRatio = 1 - (pos.y - 120) / 360;
        ctx.save();
        ctx.fillStyle = `rgba(15, 23, 42, ${0.12 + (1 - heightRatio) * 0.22})`;
        ctx.beginPath();
        ctx.ellipse(400, 507, 48 + (1 - heightRatio) * 28, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Bola com squash & stretch
        ctx.save();
        ctx.translate(400, pos.y);
        ctx.scale(pos.sx, pos.sy);

        const grad = ctx.createRadialGradient(-16, -18, 6, 0, 0, 54);
        grad.addColorStop(0, "#ff8b94");
        grad.addColorStop(0.55, "#ff4d5a");
        grad.addColorStop(1, "#b91c1c");

        ctx.fillStyle = grad;
        ctx.strokeStyle = "#1e293b";
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(0, 0, 50, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Brilho
        ctx.fillStyle = "rgba(255,255,255,0.65)";
        ctx.beginPath();
        ctx.ellipse(-18, -20, 12, 7, -0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        proj.frames.push({
          id: StorageUtils.uid("frm"),
          duration: 1,
          cels: {
            [layerBg.id]: groundUrl,
            [layerBall.id]: cBall.toDataURL("image/png")
          }
        });
      }

      // Adiciona efeito boing sincronizado no impacto (quadro 5 -> startFrame 4)
      try {
        const audioEngine = new AudioEngine();
        const sfx = await audioEngine.generateSfxDataURL("boing");
        proj.audioClips.push({
          id: StorageUtils.uid("aud"),
          name: "Boing Quique.wav",
          trackIndex: 0,
          startFrame: 4,
          trimStartSec: 0,
          trimEndSec: null,
          durationSec: sfx.durationSec,
          volume: 0.85,
          muted: false,
          mimeType: sfx.mimeType,
          dataUrl: sfx.dataUrl
        });
      } catch (_) {
        // Segue sem áudio se OfflineAudioContext indisponível
      }

      // Thumbnail
      const thumb = CanvasUtils.createCanvas(320, 240);
      await CanvasUtils.renderFrameComposite(proj, proj.frames[4], thumb);
      proj.thumbnail = thumb.toDataURL("image/png");
      return proj;
    }
  };

  /* Exposição Global */
  FlipStudio.ColorUtils = ColorUtils;
  FlipStudio.CanvasUtils = CanvasUtils;
  FlipStudio.DrawAlgorithms = DrawAlgorithms;
  FlipStudio.StageEngine = StageEngine;
  FlipStudio.AudioEngine = AudioEngine;
  FlipStudio.GifEncoder = GifEncoder;
  FlipStudio.ExportEngine = ExportEngine;
  FlipStudio.DemoGenerator = DemoGenerator;
})(window);