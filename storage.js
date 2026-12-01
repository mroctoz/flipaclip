/* =========================================================
   ANIMACLIP STUDIO — STORAGE.JS
   Persistência local (IndexedDB + localStorage), schema de
   projetos, ZIP puro em JS e exportação/importação (.json / pasta)
   ========================================================= */

(function (global) {
  "use strict";

  const FlipStudio = (global.FlipStudio = global.FlipStudio || {});

  /* =========================================================
     1. UTILITÁRIOS DE ARQUIVOS, BYTES E BASE64
     ========================================================= */
  const StorageUtils = {
    uid(prefix = "id") {
      const rand = Math.random().toString(36).slice(2, 9);
      const time = Date.now().toString(36);
      return `${prefix}_${time}_${rand}`;
    },

    sanitizeFilename(name, fallback = "projeto-animaclip") {
      const cleaned = String(name || "")
        .trim()
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
        .replace(/\s+/g, "_")
        .replace(/_{2,}/g, "_")
        .replace(/^_+|_+$/g, "");
      return cleaned || fallback;
    },

    formatBytes(bytes) {
      if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
      const units = ["B", "KB", "MB", "GB"];
      let idx = 0;
      let val = bytes;
      while (val >= 1024 && idx < units.length - 1) {
        val /= 1024;
        idx++;
      }
      return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
    },

    formatDate(timestamp) {
      if (!timestamp) return "";
      try {
        return new Intl.DateTimeFormat("pt-BR", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit"
        }).format(new Date(timestamp));
      } catch (_) {
        return new Date(timestamp).toLocaleString();
      }
    },

    mimeToExt(mime) {
      const m = String(mime || "").toLowerCase().split(";")[0].trim();
      const map = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
        "image/gif": "gif",
        "image/svg+xml": "svg",
        "audio/mpeg": "mp3",
        "audio/mp3": "mp3",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/wave": "wav",
        "audio/ogg": "ogg",
        "audio/webm": "webm",
        "audio/mp4": "m4a",
        "audio/x-m4a": "m4a",
        "audio/aac": "aac"
      };
      return map[m] || "bin";
    },

    extToMime(filename) {
      const ext = String(filename || "").split(".").pop().toLowerCase();
      const map = {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        webp: "image/webp",
        gif: "image/gif",
        svg: "image/svg+xml",
        mp3: "audio/mpeg",
        wav: "audio/wav",
        ogg: "audio/ogg",
        webm: "audio/webm",
        m4a: "audio/mp4",
        aac: "audio/aac",
        json: "application/json"
      };
      return map[ext] || "application/octet-stream";
    },

    dataURLToUint8Array(dataUrl) {
      if (typeof dataUrl !== "string" || !dataUrl.includes(",")) {
        return new Uint8Array(0);
      }
      const commaIdx = dataUrl.indexOf(",");
      const header = dataUrl.slice(0, commaIdx);
      const body = dataUrl.slice(commaIdx + 1);
      if (header.includes(";base64")) {
        const binary = atob(body);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }
      const decoded = decodeURIComponent(body);
      return new TextEncoder().encode(decoded);
    },

    getDataURLMime(dataUrl, fallback = "application/octet-stream") {
      if (typeof dataUrl !== "string") return fallback;
      const match = dataUrl.match(/^data:([^;,]+)/i);
      return match ? match[1].toLowerCase() : fallback;
    },

    uint8ArrayToDataURL(bytes, mime = "application/octet-stream") {
      const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const chunkSize = 0x8000;
      const parts = [];
      for (let i = 0; i < arr.length; i += chunkSize) {
        const sub = arr.subarray(i, i + chunkSize);
        parts.push(String.fromCharCode.apply(null, sub));
      }
      const base64 = btoa(parts.join(""));
      return `data:${mime};base64,${base64}`;
    },

    blobToDataURL(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error || new Error("Falha ao ler arquivo."));
        reader.readAsDataURL(blob);
      });
    },

    blobToUint8Array(blob) {
      return blob.arrayBuffer().then((buf) => new Uint8Array(buf));
    },

    downloadBlob(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        a.remove();
      }, 2500);
    },

    deepClone(obj) {
      if (typeof structuredClone === "function") {
        try {
          return structuredClone(obj);
        } catch (_) {
          // fallback abaixo
        }
      }
      return JSON.parse(JSON.stringify(obj));
    }
  };

  /* =========================================================
     2. PREFERÊNCIAS DA UI E PALETAS (LOCALSTORAGE)
     ========================================================= */
  const PREFS_KEY = "animaclip_studio_prefs_v1";

  const DEFAULT_PALETTE = [
    "#0f172a", "#ffffff", "#ef4444", "#f97316",
    "#f59e0b", "#eab308", "#22c55e", "#10b981",
    "#06b6d4", "#3b82f6", "#6366f1", "#a855f7",
    "#ec4899", "#f43f5e", "#f5cfa0", "#8d5524"
  ];

  const DEFAULT_PREFS = {
    theme: "dark",
    recentColors: ["#0f172a", "#2563eb", "#ef4444", "#22c55e", "#f59e0b", "#ffffff"],
    paletteColors: DEFAULT_PALETTE.slice(),
    stylusOnly: false,
    inspectorOpen: true
  };

  const PrefsStore = {
    _cache: null,

    load() {
      if (this._cache) return this._cache;
      let parsed = {};
      try {
        const raw = global.localStorage.getItem(PREFS_KEY);
        if (raw) parsed = JSON.parse(raw) || {};
      } catch (_) {
        parsed = {};
      }
      this._cache = {
        ...DEFAULT_PREFS,
        ...parsed,
        recentColors: Array.isArray(parsed.recentColors) && parsed.recentColors.length
          ? parsed.recentColors.slice(0, 16)
          : DEFAULT_PREFS.recentColors.slice(),
        paletteColors: Array.isArray(parsed.paletteColors) && parsed.paletteColors.length
          ? parsed.paletteColors.slice(0, 32)
          : DEFAULT_PALETTE.slice()
      };
      return this._cache;
    },

    save(partial) {
      const next = { ...this.load(), ...partial };
      this._cache = next;
      try {
        global.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch (_) {
        // Ignora silenciosamente se localStorage estiver bloqueado
      }
      return next;
    },

    pushRecentColor(hex) {
      const color = String(hex || "").toUpperCase();
      if (!color) return this.load().recentColors;
      const prefs = this.load();
      const filtered = prefs.recentColors.filter((c) => c.toUpperCase() !== color);
      filtered.unshift(color);
      const updated = filtered.slice(0, 16);
      this.save({ recentColors: updated });
      return updated;
    },

    addPaletteColor(hex) {
      const color = String(hex || "").toUpperCase();
      const prefs = this.load();
      if (!prefs.paletteColors.some((c) => c.toUpperCase() === color)) {
        const updated = [...prefs.paletteColors, color].slice(0, 32);
        this.save({ paletteColors: updated });
        return updated;
      }
      return prefs.paletteColors;
    }
  };

  /* =========================================================
     3. SCHEMA CANÔNICO E NORMALIZAÇÃO DE PROJETOS
     ========================================================= */
  const ProjectSchema = {
    CURRENT_VERSION: 1,

    createBlank(options = {}) {
      const now = Date.now();
      const width = Math.max(64, Math.min(4096, Math.round(Number(options.width) || 1280)));
      const height = Math.max(64, Math.min(4096, Math.round(Number(options.height) || 720)));
      const fps = Math.max(1, Math.min(60, Math.round(Number(options.fps) || 12)));
      const defaultLayerId = StorageUtils.uid("lyr");

      return {
        schemaVersion: this.CURRENT_VERSION,
        id: options.id || StorageUtils.uid("proj"),
        name: String(options.name || "Minha Animação").trim() || "Minha Animação",
        createdAt: now,
        updatedAt: now,
        thumbnail: null,
        config: {
          width,
          height,
          aspectRatio: String(options.aspectRatio || "16:9"),
          lockRatio: options.lockRatio !== false,
          fps,
          bgColor: String(options.bgColor || "#ffffff"),
          bgTransparent: Boolean(options.bgTransparent),
          bgImage: options.bgImage || null,
          onionSkin: {
            enabled: true,
            prevCount: 2,
            nextCount: 1,
            opacity: 0.35,
            tinted: true,
            skipEmpty: false
          },
          grid: {
            enabled: false,
            size: 32,
            opacity: 0.25,
            thirds: false,
            safezone: false,
            symmetry: "none"
          }
        },
        layers: [
          {
            id: defaultLayerId,
            name: "Camada 1",
            visible: true,
            locked: false,
            opacity: 1,
            blendMode: "source-over"
          }
        ],
        frames: [
          {
            id: StorageUtils.uid("frm"),
            duration: 1,
            cels: {}
          }
        ],
        audioClips: []
      };
    },

    normalize(raw) {
      if (!raw || typeof raw !== "object") {
        throw new Error("Estrutura de projeto inválida.");
      }

      const base = this.createBlank({
        id: raw.id || StorageUtils.uid("proj"),
        name: raw.name || "Projeto Importado",
        width: raw.config?.width || raw.width || 1280,
        height: raw.config?.height || raw.height || 720,
        aspectRatio: raw.config?.aspectRatio || "16:9",
        lockRatio: raw.config?.lockRatio !== false,
        fps: raw.config?.fps || 12,
        bgColor: raw.config?.bgColor || "#ffffff",
        bgTransparent: Boolean(raw.config?.bgTransparent),
        bgImage: raw.config?.bgImage || null
      });

      base.createdAt = Number(raw.createdAt) || base.createdAt;
      base.updatedAt = Number(raw.updatedAt) || Date.now();
      base.thumbnail = typeof raw.thumbnail === "string" ? raw.thumbnail : null;

      if (raw.config?.onionSkin) {
        base.config.onionSkin = {
          ...base.config.onionSkin,
          ...raw.config.onionSkin,
          prevCount: Math.max(0, Math.min(5, Number(raw.config.onionSkin.prevCount ?? 2))),
          nextCount: Math.max(0, Math.min(5, Number(raw.config.onionSkin.nextCount ?? 1))),
          opacity: Math.max(0.05, Math.min(0.85, Number(raw.config.onionSkin.opacity ?? 0.35)))
        };
      }

      if (raw.config?.grid) {
        base.config.grid = {
          ...base.config.grid,
          ...raw.config.grid,
          size: Math.max(8, Math.min(256, Number(raw.config.grid.size ?? 32))),
          opacity: Math.max(0.05, Math.min(0.9, Number(raw.config.grid.opacity ?? 0.25)))
        };
      }

      if (Array.isArray(raw.layers) && raw.layers.length > 0) {
        base.layers = raw.layers.map((lyr, index) => ({
          id: String(lyr.id || StorageUtils.uid("lyr")),
          name: String(lyr.name || `Camada ${index + 1}`),
          visible: lyr.visible !== false,
          locked: Boolean(lyr.locked),
          opacity: Math.max(0, Math.min(1, Number(lyr.opacity ?? 1))),
          blendMode: String(lyr.blendMode || "source-over")
        }));
      }

      if (Array.isArray(raw.frames) && raw.frames.length > 0) {
        const validLayerIds = new Set(base.layers.map((l) => l.id));
        base.frames = raw.frames.map((frm) => {
          const cleanCels = {};
          if (frm && frm.cels && typeof frm.cels === "object") {
            for (const [layerId, celValue] of Object.entries(frm.cels)) {
              if (validLayerIds.has(layerId) && typeof celValue === "string" && celValue.length > 0) {
                cleanCels[layerId] = celValue;
              }
            }
          }
          return {
            id: String(frm?.id || StorageUtils.uid("frm")),
            duration: Math.max(1, Math.min(60, Math.round(Number(frm?.duration) || 1))),
            cels: cleanCels
          };
        });
      }

      if (Array.isArray(raw.audioClips)) {
        base.audioClips = raw.audioClips
          .filter((clip) => clip && typeof clip === "object" && typeof clip.dataUrl === "string")
          .map((clip, index) => ({
            id: String(clip.id || StorageUtils.uid("aud")),
            name: String(clip.name || `Áudio ${index + 1}`),
            trackIndex: Math.max(0, Math.round(Number(clip.trackIndex) || 0)),
            startFrame: Math.max(0, Math.round(Number(clip.startFrame) || 0)),
            trimStartSec: Math.max(0, Number(clip.trimStartSec) || 0),
            trimEndSec: clip.trimEndSec != null ? Math.max(0, Number(clip.trimEndSec)) : null,
            durationSec: Math.max(0.05, Number(clip.durationSec) || 1),
            volume: Math.max(0, Math.min(2, Number(clip.volume ?? 1))),
            muted: Boolean(clip.muted),
            mimeType: String(clip.mimeType || StorageUtils.getDataURLMime(clip.dataUrl, "audio/wav")),
            dataUrl: clip.dataUrl
          }));
      }

      return base;
    },

    getTotalTicks(project) {
      if (!project || !Array.isArray(project.frames)) return 1;
      return project.frames.reduce((acc, f) => acc + Math.max(1, Number(f.duration) || 1), 0);
    },

    getTotalDurationSec(project) {
      const fps = Math.max(1, Number(project?.config?.fps) || 12);
      return this.getTotalTicks(project) / fps;
    }
  };

  /* =========================================================
     4. BANCO DE DADOS LOCAL (INDEXEDDB + FALLBACK EM MEMÓRIA)
     ========================================================= */
  const DB_NAME = "AnimaClipStudioDB";
  const DB_VERSION = 1;
  const STORE_PROJECTS = "projects";

  const ProjectDB = {
    _db: null,
    _initPromise: null,
    _memoryFallback: new Map(),
    _useFallback: false,

    init() {
      if (this._initPromise) return this._initPromise;
      this._initPromise = new Promise((resolve) => {
        if (!global.indexedDB) {
          this._useFallback = true;
          resolve(null);
          return;
        }
        try {
          const req = global.indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
              const store = db.createObjectStore(STORE_PROJECTS, { keyPath: "id" });
              store.createIndex("updatedAt", "updatedAt", { unique: false });
            }
          };
          req.onsuccess = (event) => {
            this._db = event.target.result;
            resolve(this._db);
          };
          req.onerror = () => {
            this._useFallback = true;
            resolve(null);
          };
        } catch (_) {
          this._useFallback = true;
          resolve(null);
        }
      });
      return this._initPromise;
    },

    async listProjects() {
      await this.init();
      if (this._useFallback || !this._db) {
        return Array.from(this._memoryFallback.values())
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      }
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(STORE_PROJECTS, "readonly");
        const store = tx.objectStore(STORE_PROJECTS);
        const req = store.getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          resolve(rows);
        };
        req.onerror = () => reject(req.error || new Error("Erro ao listar projetos."));
      });
    },

    async getProject(id) {
      await this.init();
      if (this._useFallback || !this._db) {
        const item = this._memoryFallback.get(id);
        return item ? StorageUtils.deepClone(item) : null;
      }
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(STORE_PROJECTS, "readonly");
        const store = tx.objectStore(STORE_PROJECTS);
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error("Erro ao carregar projeto."));
      });
    },

    async saveProject(project, touchTimestamp = true) {
      await this.init();
      const normalized = ProjectSchema.normalize(project);
      if (touchTimestamp) {
        normalized.updatedAt = Date.now();
      }
      if (this._useFallback || !this._db) {
        this._memoryFallback.set(normalized.id, StorageUtils.deepClone(normalized));
        return normalized;
      }
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(STORE_PROJECTS, "readwrite");
        const store = tx.objectStore(STORE_PROJECTS);
        const req = store.put(normalized);
        req.onsuccess = () => resolve(normalized);
        req.onerror = () => reject(req.error || new Error("Erro ao salvar projeto no IndexedDB."));
      });
    },

    async deleteProject(id) {
      await this.init();
      if (this._useFallback || !this._db) {
        this._memoryFallback.delete(id);
        return true;
      }
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(STORE_PROJECTS, "readwrite");
        const store = tx.objectStore(STORE_PROJECTS);
        const req = store.delete(id);
        req.onsuccess = () => resolve(true);
        req.onerror = () => reject(req.error || new Error("Erro ao excluir projeto."));
      });
    },

    async duplicateProject(id) {
      const original = await this.getProject(id);
      if (!original) throw new Error("Projeto não encontrado.");
      const copy = StorageUtils.deepClone(original);
      const now = Date.now();
      copy.id = StorageUtils.uid("proj");
      copy.name = `${original.name} (Cópia)`;
      copy.createdAt = now;
      copy.updatedAt = now;
      return this.saveProject(copy, false);
    },

    async getStorageUsageText() {
      try {
        if (navigator.storage && typeof navigator.storage.estimate === "function") {
          const est = await navigator.storage.estimate();
          if (est && typeof est.usage === "number") {
            return `${StorageUtils.formatBytes(est.usage)} em uso local`;
          }
        }
      } catch (_) {
        // fallback abaixo
      }
      try {
        const projects = await this.listProjects();
        let bytes = 0;
        for (const p of projects) {
          bytes += JSON.stringify(p).length;
        }
        return `~${StorageUtils.formatBytes(bytes)} em ${projects.length} projeto(s)`;
      } catch (_) {
        return "Armazenamento local ativo";
      }
    }
  };

  /* =========================================================
     5. EMPACOTADOR E LEITOR ZIP PURO EM JAVASCRIPT (PKZIP)
     ========================================================= */
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function toDosDateTime(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    const dosTime =
      ((date.getHours() & 0x1f) << 11) |
      ((date.getMinutes() & 0x3f) << 5) |
      ((date.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((date.getMonth() + 1) & 0x0f) << 5) |
      (date.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  const ZipIO = {
    /**
     * entries: Array de { path: string, data: Uint8Array | string }
     * Retorna Blob application/zip
     */
    createZipBlob(entries) {
      const encoder = new TextEncoder();
      const { dosTime, dosDate } = toDosDateTime(new Date());
      const localParts = [];
      const centralParts = [];
      let offset = 0;

      for (const entry of entries) {
        const cleanPath = String(entry.path || "").replace(/^\/+/, "");
        if (!cleanPath) continue;
        const nameBytes = encoder.encode(cleanPath);
        const dataBytes =
          typeof entry.data === "string"
            ? encoder.encode(entry.data)
            : entry.data instanceof Uint8Array
            ? entry.data
            : new Uint8Array(entry.data || 0);

        const crc = crc32(dataBytes);
        const size = dataBytes.length;

        // Local File Header (30 bytes)
        const lfh = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(lfh.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true); // UTF-8
        lv.setUint16(8, 0, true); // Store (sem compressão)
        lv.setUint16(10, dosTime, true);
        lv.setUint16(12, dosDate, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, size, true);
        lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);
        lfh.set(nameBytes, 30);

        localParts.push(lfh, dataBytes);

        // Central Directory File Header (46 bytes)
        const cdh = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(cdh.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true); // UTF-8
        cv.setUint16(10, 0, true);
        cv.setUint16(12, dosTime, true);
        cv.setUint16(14, dosDate, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);
        cv.setUint16(32, 0, true);
        cv.setUint16(34, 0, true);
        cv.setUint16(36, 0, true);
        cv.setUint32(38, 0, true);
        cv.setUint32(42, offset, true);
        cdh.set(nameBytes, 46);

        centralParts.push(cdh);
        offset += lfh.length + size;
      }

      const cdSize = centralParts.reduce((acc, part) => acc + part.length, 0);
      const eocd = new Uint8Array(22);
      const ev = new DataView(eocd.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true);
      ev.setUint16(6, 0, true);
      ev.setUint16(8, centralParts.length, true);
      ev.setUint16(10, centralParts.length, true);
      ev.setUint32(12, cdSize, true);
      ev.setUint32(16, offset, true);
      ev.setUint16(20, 0, true);

      return new Blob([...localParts, ...centralParts, eocd], {
        type: "application/zip"
      });
    },

    async parseZip(arrayBuffer) {
      const bytes = new Uint8Array(arrayBuffer);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const decoder = new TextDecoder("utf-8");

      // Localiza End of Central Directory (0x06054b50)
      const minOffset = Math.max(0, bytes.length - 65557);
      let eocdOffset = -1;
      for (let i = bytes.length - 22; i >= minOffset; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
          eocdOffset = i;
          break;
        }
      }
      if (eocdOffset === -1) {
        throw new Error("Arquivo ZIP inválido ou corrompido.");
      }

      const totalEntries = view.getUint16(eocdOffset + 10, true);
      let cdOffset = view.getUint32(eocdOffset + 16, true);
      const files = new Map();

      for (let idx = 0; idx < totalEntries; idx++) {
        if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) {
          throw new Error("Diretório central do ZIP inválido.");
        }

        const method = view.getUint16(cdOffset + 10, true);
        const compSize = view.getUint32(cdOffset + 20, true);
        const nameLen = view.getUint16(cdOffset + 28, true);
        const extraLen = view.getUint16(cdOffset + 30, true);
        const commentLen = view.getUint16(cdOffset + 32, true);
        const localOffset = view.getUint32(cdOffset + 42, true);

        const rawName = bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen);
        const filename = decoder.decode(rawName);
        cdOffset += 46 + nameLen + extraLen + commentLen;

        if (!filename || filename.endsWith("/")) continue;

        if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
          throw new Error(`Cabeçalho local inválido no ZIP para: ${filename}`);
        }
        const lfhNameLen = view.getUint16(localOffset + 26, true);
        const lfhExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
        const compressedBytes = bytes.subarray(dataStart, dataStart + compSize);

        let uncompressedBytes;
        if (method === 0) {
          uncompressedBytes = compressedBytes.slice();
        } else if (method === 8) {
          if (typeof global.DecompressionStream !== "function") {
            throw new Error("Seu navegador não suporta descompressão Deflate neste arquivo ZIP.");
          }
          const ds = new global.DecompressionStream("deflate-raw");
          const stream = new Blob([compressedBytes]).stream().pipeThrough(ds);
          const buf = await new Response(stream).arrayBuffer();
          uncompressedBytes = new Uint8Array(buf);
        } else {
          throw new Error(`Método de compressão ZIP (${method}) não suportado para ${filename}.`);
        }

        files.set(filename, uncompressedBytes);
      }

      return files;
    }
  };

  /* =========================================================
     6. RENDERIZADOR AUXILIAR DE QUADRO COMPOSTO (OFFSCREEN)
     ========================================================= */
  function loadImageFromDataURL(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Falha ao decodificar imagem."));
      img.src = dataUrl;
    });
  }

  async function renderFrameCompositeDataURL(project, frame) {
    const w = project.config.width;
    const h = project.config.height;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");

    if (!project.config.bgTransparent) {
      ctx.fillStyle = project.config.bgColor || "#ffffff";
      ctx.fillRect(0, 0, w, h);
    }

    if (project.config.bgImage) {
      try {
        const bgImg = await loadImageFromDataURL(project.config.bgImage);
        ctx.drawImage(bgImg, 0, 0, w, h);
      } catch (_) {
        // Ignora bgImage inválido
      }
    }

    for (const layer of project.layers) {
      if (!layer.visible) continue;
      const celUrl = frame?.cels?.[layer.id];
      if (!celUrl) continue;
      try {
        const img = await loadImageFromDataURL(celUrl);
        ctx.save();
        ctx.globalAlpha = Number.isFinite(layer.opacity) ? layer.opacity : 1;
        ctx.globalCompositeOperation = layer.blendMode || "source-over";
        ctx.drawImage(img, 0, 0, w, h);
        ctx.restore();
      } catch (_) {
        // Ignora cel inválido
      }
    }

    return canvas.toDataURL("image/png");
  }

  /* =========================================================
     7. EXPORTAÇÃO E IMPORTAÇÃO DE PROJETOS (.JSON E PASTA)
     ========================================================= */
  const ProjectTransfer = {
    hasNativeDirectorySupport() {
      return typeof global.showDirectoryPicker === "function";
    },

    /* ---------- EXPORTAR .JSON ---------- */
    exportProjectAsJSON(project) {
      const cleanProject = ProjectSchema.normalize(project);
      const payload = {
        format: "animaclip-studio-project",
        schemaVersion: ProjectSchema.CURRENT_VERSION,
        exportedAt: new Date().toISOString(),
        project: cleanProject
      };
      const jsonText = JSON.stringify(payload, null, 2);
      const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
      const filename = `${StorageUtils.sanitizeFilename(cleanProject.name)}.json`;
      StorageUtils.downloadBlob(blob, filename);
      return filename;
    },

    /* ---------- CONSTRUIR ÁRVORE DE ARQUIVOS DE PASTA ---------- */
    async buildFolderEntries(project, options = {}) {
      const clean = ProjectSchema.normalize(project);
      const folderReady = StorageUtils.deepClone(clean);
      const entries = [];
      const includeComposites = options.includeComposites !== false;

      // Thumbnail
      let thumbUrl = clean.thumbnail;
      if (!thumbUrl && clean.frames[0]) {
        thumbUrl = await renderFrameCompositeDataURL(clean, clean.frames[0]);
      }
      if (thumbUrl) {
        entries.push({
          path: "thumbnail.png",
          data: StorageUtils.dataURLToUint8Array(thumbUrl)
        });
        folderReady.thumbnail = "thumbnail.png";
      }

      // Imagem de fundo estática
      if (clean.config.bgImage) {
        const bgMime = StorageUtils.getDataURLMime(clean.config.bgImage, "image/png");
        const bgExt = StorageUtils.mimeToExt(bgMime);
        const bgPath = `assets/background.${bgExt}`;
        entries.push({
          path: bgPath,
          data: StorageUtils.dataURLToUint8Array(clean.config.bgImage)
        });
        folderReady.config.bgImage = bgPath;
      }

      // Quadros e Cels por Camada
      for (let fIdx = 0; fIdx < clean.frames.length; fIdx++) {
        const frame = clean.frames[fIdx];
        const padFrame = String(fIdx + 1).padStart(4, "0");
        const folderFrame = folderReady.frames[fIdx];

        for (let lIdx = 0; lIdx < clean.layers.length; lIdx++) {
          const layer = clean.layers[lIdx];
          const celUrl = frame.cels?.[layer.id];
          if (!celUrl) continue;

          const celMime = StorageUtils.getDataURLMime(celUrl, "image/png");
          const celExt = StorageUtils.mimeToExt(celMime);
          const relPath = `frames/frame_${padFrame}_layer_${lIdx + 1}_${StorageUtils.sanitizeFilename(layer.name, "layer")}.${celExt}`;
          entries.push({
            path: relPath,
            data: StorageUtils.dataURLToUint8Array(celUrl)
          });
          folderFrame.cels[layer.id] = relPath;
        }

        if (includeComposites) {
          const compositeUrl = await renderFrameCompositeDataURL(clean, frame);
          entries.push({
            path: `frames/composite_${padFrame}.png`,
            data: StorageUtils.dataURLToUint8Array(compositeUrl)
          });
        }
      }

      // Clipes de Áudio
      for (let aIdx = 0; aIdx < clean.audioClips.length; aIdx++) {
        const clip = clean.audioClips[aIdx];
        const ext = StorageUtils.mimeToExt(clip.mimeType);
        const safeClipName = StorageUtils.sanitizeFilename(clip.name.replace(/\.[^.]+$/, ""), `audio_${aIdx + 1}`);
        const relPath = `audio/clip_${String(aIdx + 1).padStart(2, "0")}_${safeClipName}.${ext}`;
        entries.push({
          path: relPath,
          data: StorageUtils.dataURLToUint8Array(clip.dataUrl)
        });
        folderReady.audioClips[aIdx].dataUrl = relPath;
      }

      const manifest = {
        format: "animaclip-studio-folder",
        schemaVersion: ProjectSchema.CURRENT_VERSION,
        exportedAt: new Date().toISOString(),
        project: folderReady
      };

      entries.unshift({
        path: "project.json",
        data: JSON.stringify(manifest, null, 2)
      });

      return entries;
    },

    /* ---------- EXPORTAR PASTA COMO .ZIP ---------- */
    async exportProjectAsZip(project, options = {}) {
      const folderName = StorageUtils.sanitizeFilename(project.name);
      const rawEntries = await this.buildFolderEntries(project, options);
      const wrappedEntries = rawEntries.map((item) => ({
        path: `${folderName}/${item.path}`,
        data: item.data
      }));
      const zipBlob = ZipIO.createZipBlob(wrappedEntries);
      const filename = `${folderName}.zip`;
      StorageUtils.downloadBlob(zipBlob, filename);
      return filename;
    },

    /* ---------- EXPORTAR PASTA NATIVA NO DISCO (FILE SYSTEM ACCESS API) ---------- */
    async exportProjectToNativeFolder(project, options = {}) {
      if (!this.hasNativeDirectorySupport()) {
        const err = new Error("NATIVE_DIR_UNSUPPORTED");
        err.code = "NATIVE_DIR_UNSUPPORTED";
        throw err;
      }

      let parentHandle;
      try {
        parentHandle = await global.showDirectoryPicker({ mode: "readwrite" });
      } catch (err) {
        if (err && err.name === "AbortError") {
          return { cancelled: true };
        }
        throw err;
      }

      const folderName = StorageUtils.sanitizeFilename(project.name);
      const projectDir = await parentHandle.getDirectoryHandle(folderName, { create: true });
      const entries = await this.buildFolderEntries(project, options);

      for (const entry of entries) {
        const segments = entry.path.split("/").filter(Boolean);
        const fileName = segments.pop();
        let targetDir = projectDir;
        for (const dirName of segments) {
          targetDir = await targetDir.getDirectoryHandle(dirName, { create: true });
        }
        const fileHandle = await targetDir.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(entry.data);
        await writable.close();
      }

      return { cancelled: false, folderName };
    },

    /* ---------- BACKUP GERAL DE TODOS OS PROJETOS ---------- */
    async exportAllProjectsBackup(projects) {
      if (!Array.isArray(projects) || projects.length === 0) {
        throw new Error("Não há projetos salvos para exportar.");
      }

      const allEntries = [];
      const usedFolders = new Set();

      for (let i = 0; i < projects.length; i++) {
        const proj = projects[i];
        let baseFolder = StorageUtils.sanitizeFilename(proj.name, `projeto_${i + 1}`);
        if (usedFolders.has(baseFolder)) {
          baseFolder = `${baseFolder}_${i + 1}`;
        }
        usedFolders.add(baseFolder);

        const entries = await this.buildFolderEntries(proj, { includeComposites: false });
        for (const entry of entries) {
          allEntries.push({
            path: `${baseFolder}/${entry.path}`,
            data: entry.data
          });
        }
      }

      allEntries.unshift({
        path: "backup-manifest.json",
        data: JSON.stringify(
          {
            format: "animaclip-studio-backup",
            exportedAt: new Date().toISOString(),
            projectCount: projects.length,
            folders: Array.from(usedFolders)
          },
          null,
          2
        )
      });

      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `animaclip_backup_${stamp}.zip`;
      const zipBlob = ZipIO.createZipBlob(allEntries);
      StorageUtils.downloadBlob(zipBlob, filename);
      return filename;
    },

    /* ---------- HIDRATAR PROJETO A PARTIR DE MAPA DE ARQUIVOS ---------- */
    async _hydrateFromVirtualFolder(fileMap, basePrefix = "") {
      const jsonPath = basePrefix ? `${basePrefix}project.json` : "project.json";
      const jsonBytes = fileMap.get(jsonPath);
      if (!jsonBytes) {
        throw new Error("Não foi encontrado o arquivo project.json dentro da pasta selecionada.");
      }

      const text = new TextDecoder("utf-8").decode(jsonBytes);
      const parsed = JSON.parse(text);
      const rawProj = parsed.project || parsed;

      const resolveAsset = (relPath, fallbackMime) => {
        if (!relPath || typeof relPath !== "string") return null;
        if (relPath.startsWith("data:")) return relPath;
        const normalizedRel = relPath.replace(/^\.\//, "");
        const fullKey = `${basePrefix}${normalizedRel}`;
        const bytes = fileMap.get(fullKey) || fileMap.get(normalizedRel);
        if (!bytes) return null;
        const mime = StorageUtils.extToMime(normalizedRel) || fallbackMime;
        return StorageUtils.uint8ArrayToDataURL(bytes, mime);
      };

      if (rawProj.thumbnail) {
        rawProj.thumbnail = resolveAsset(rawProj.thumbnail, "image/png");
      }
      if (rawProj.config?.bgImage) {
        rawProj.config.bgImage = resolveAsset(rawProj.config.bgImage, "image/png");
      }
      if (Array.isArray(rawProj.frames)) {
        for (const frame of rawProj.frames) {
          if (!frame?.cels) continue;
          for (const [layerId, celRef] of Object.entries(frame.cels)) {
            const resolved = resolveAsset(celRef, "image/png");
            if (resolved) frame.cels[layerId] = resolved;
            else delete frame.cels[layerId];
          }
        }
      }
      if (Array.isArray(rawProj.audioClips)) {
        for (const clip of rawProj.audioClips) {
          const resolved = resolveAsset(clip.dataUrl, clip.mimeType || "audio/wav");
          if (resolved) clip.dataUrl = resolved;
        }
      }

      return ProjectSchema.normalize(rawProj);
    },

    /* ---------- IMPORTAR ARQUIVO (.JSON OU .ZIP) ---------- */
    async importFromFile(file) {
      if (!file) throw new Error("Nenhum arquivo selecionado.");
      const name = String(file.name || "").toLowerCase();

      if (name.endsWith(".json")) {
        const text = await file.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (_) {
          throw new Error("O arquivo .json está malformado.");
        }

        // Suporta backup múltiplo em JSON caso exista array projects
        if (Array.isArray(parsed.projects)) {
          return parsed.projects.map((p) => ProjectSchema.normalize(p));
        }
        const rawProj = parsed.project || parsed;
        return [ProjectSchema.normalize(rawProj)];
      }

      if (name.endsWith(".zip")) {
        const buffer = await file.arrayBuffer();
        const fileMap = await ZipIO.parseZip(buffer);
        const projectJsonPaths = Array.from(fileMap.keys()).filter(
          (k) => k === "project.json" || k.endsWith("/project.json")
        );

        if (projectJsonPaths.length === 0) {
          throw new Error("Nenhum project.json encontrado dentro do arquivo .zip.");
        }

        const imported = [];
        for (const jp of projectJsonPaths) {
          const prefix = jp === "project.json" ? "" : jp.slice(0, -"project.json".length);
          const proj = await this._hydrateFromVirtualFolder(fileMap, prefix);
          imported.push(proj);
        }
        return imported;
      }

      throw new Error("Formato não suportado. Selecione um arquivo .json, .zip ou uma pasta.");
    },

    /* ---------- IMPORTAR PASTA VIA <input webkitdirectory> ---------- */
    async importFromFileList(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) throw new Error("A pasta selecionada está vazia.");

      const fileMap = new Map();
      for (const file of files) {
        const rel = (file.webkitRelativePath || file.name).replace(/\\/g, "/");
        const buf = await file.arrayBuffer();
        fileMap.set(rel, new Uint8Array(buf));
      }

      const projectJsonPaths = Array.from(fileMap.keys()).filter(
        (k) => k === "project.json" || k.endsWith("/project.json")
      );

      if (projectJsonPaths.length === 0) {
        throw new Error("Não foi encontrado project.json na pasta selecionada.");
      }

      const imported = [];
      for (const jp of projectJsonPaths) {
        const prefix = jp === "project.json" ? "" : jp.slice(0, -"project.json".length);
        const proj = await this._hydrateFromVirtualFolder(fileMap, prefix);
        imported.push(proj);
      }
      return imported;
    },

    /* ---------- IMPORTAR PASTA VIA FILE SYSTEM ACCESS API ---------- */
    async importFromNativeDirectory() {
      if (!this.hasNativeDirectorySupport()) {
        const err = new Error("NATIVE_DIR_UNSUPPORTED");
        err.code = "NATIVE_DIR_UNSUPPORTED";
        throw err;
      }

      let rootHandle;
      try {
        rootHandle = await global.showDirectoryPicker({ mode: "read" });
      } catch (err) {
        if (err && err.name === "AbortError") {
          return null;
        }
        throw err;
      }

      const fileMap = new Map();

      async function walkDir(dirHandle, prefix = "") {
        for await (const [name, handle] of dirHandle.entries()) {
          const path = prefix ? `${prefix}/${name}` : name;
          if (handle.kind === "directory") {
            await walkDir(handle, path);
          } else if (handle.kind === "file") {
            const file = await handle.getFile();
            const buf = await file.arrayBuffer();
            fileMap.set(path, new Uint8Array(buf));
          }
        }
      }

      await walkDir(rootHandle);

      const projectJsonPaths = Array.from(fileMap.keys()).filter(
        (k) => k === "project.json" || k.endsWith("/project.json")
      );

      if (projectJsonPaths.length === 0) {
        throw new Error("A pasta selecionada não contém um project.json válido.");
      }

      const imported = [];
      for (const jp of projectJsonPaths) {
        const prefix = jp === "project.json" ? "" : jp.slice(0, -"project.json".length);
        const proj = await this._hydrateFromVirtualFolder(fileMap, prefix);
        imported.push(proj);
      }
      return imported;
    },

    /* ---------- PERSISTIR PROJETOS IMPORTADOS SEM SOBRESCREVER ---------- */
    async saveImportedProjects(importedProjects) {
      const existing = await ProjectDB.listProjects();
      const existingIds = new Set(existing.map((p) => p.id));
      const saved = [];

      for (const proj of importedProjects) {
        const item = StorageUtils.deepClone(proj);
        if (existingIds.has(item.id)) {
          item.id = StorageUtils.uid("proj");
          item.name = `${item.name} (Importado)`;
        }
        existingIds.add(item.id);
        const persisted = await ProjectDB.saveProject(item, true);
        saved.push(persisted);
      }
      return saved;
    }
  };

  /* Exposição no Namespace Global */
  FlipStudio.StorageUtils = StorageUtils;
  FlipStudio.PrefsStore = PrefsStore;
  FlipStudio.ProjectSchema = ProjectSchema;
  FlipStudio.ProjectDB = ProjectDB;
  FlipStudio.ZipIO = ZipIO;
  FlipStudio.ProjectTransfer = ProjectTransfer;
})(window);