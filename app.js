/* =========================================================
   ANIMACLIP STUDIO — APP.JS
   Controlador principal da UI, eventos de ponteiro/teclado,
   timeline de quadros e áudio, popovers e modais
   ========================================================= */

(function (global) {
  "use strict";

  const {
    StorageUtils,
    PrefsStore,
    ProjectSchema,
    ProjectDB,
    ProjectTransfer,
    ColorUtils,
    CanvasUtils,
    StageEngine,
    AudioEngine,
    ExportEngine,
    DemoGenerator
  } = global.FlipStudio;

  const ASPECT_RATIOS = {
    "16:9": 16 / 9,
    "9:16": 9 / 16,
    "1:1": 1,
    "4:3": 4 / 3,
    "3:4": 3 / 4,
    "21:9": 21 / 9
  };

  const PRESET_TO_RATIO = {
    "1280x720": "16:9",
    "1920x1080": "16:9",
    "1080x1920": "9:16",
    "1080x1080": "1:1",
    "800x600": "4:3",
    "640x640": "1:1"
  };

  const TIMELINE_SLOT_PX = 112;

  /* =========================================================
     UTILITÁRIOS DOM E FORMATAÇÃO
     ========================================================= */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTimecode(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    const mins = Math.floor(s / 60);
    const secs = Math.floor(s % 60);
    const cs = Math.floor((s % 1) * 100);
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
  }

  /* =========================================================
     ESTADO PRINCIPAL DA APLICAÇÃO
     ========================================================= */
  const stage = new StageEngine({
    onFrameModified: (frameIdx) => {
      scheduleSave();
      updateFrameThumbAt(frameIdx);
      renderLayersList();
    },
    onHistoryStateChange: () => {
      updateHistoryButtons();
    },
    onSelectionChange: (tf) => {
      syncTransformBoxUI(tf);
    },
    onRequestFrameSwitch: async (targetIdx) => {
      await switchToFrame(targetIdx);
    }
  });

  const audioEngine = new AudioEngine();

  const state = {
    projects: [],
    activeProject: null,
    transferProjectTarget: null,
    configMode: "create", // 'create' | 'edit'
    configTargetProjectId: null,

    // Navegação de Palco
    zoom: 1,
    panX: 0,
    panY: 0,
    rotation: 0,
    spacePressed: false,
    stylusOnly: false,

    // Ferramentas e Opções Ativas
    tool: "brush",
    brushType: "pen",
    brushSize: 8,
    brushOpacity: 1,
    brushSmooth: 0.35,
    brushPressure: true,

    eraserMode: "hard",
    eraserSize: 24,
    eraserOpacity: 1,

    fillTolerance: 32,
    fillExpand: 1,
    fillAllLayers: false,

    selectMode: "lasso",

    shapeType: "line",
    shapeFillMode: "stroke",
    shapeStrokeWidth: 6,
    shapeOpacity: 1,
    shapeConstrain: false,

    textOpts: {
      fontFamily: "sans-serif",
      fontSize: 48,
      bold: false,
      italic: false,
      align: "left"
    },

    color: "#2563EB",
    prevColor: "#2563EB",
    hsv: { h: 221, s: 0.84, v: 0.92 },

    // Reprodução e Áudio
    isPlaying: false,
    loopPlayback: true,
    playRafId: null,
    playStartTime: 0,
    playStartTick: 0,
    playTickMap: [],
    masterMuted: false,
    audioDrawerOpen: false,
    selectedAudioClipId: null,

    // Cópia de Quadro
    copiedFrameCels: null,

    // Gravação Mic
    micStopMeter: null,
    micTimerId: null,
    micStartMs: 0,
    micLastRecording: null,

    // Exportação
    exportFormat: "video",
    isExporting: false,

    // Autosave
    saveTimer: null,
    isDirty: false
  };

  /* =========================================================
     NOTIFICAÇÕES TOAST E DIÁLOGO DE CONFIRMAÇÃO
     ========================================================= */
  function showToast(message, type = "info", duration = 3200) {
    const container = $("#toast-container");
    const icons = {
      success: "fa-circle-check",
      error: "fa-circle-exclamation",
      warning: "fa-triangle-exclamation",
      info: "fa-circle-info"
    };
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
      <i class="fa-solid ${icons[type] || icons.info}"></i>
      <span>${escapeHtml(message)}</span>
    `;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      toast.style.transition = "opacity 0.2s, transform 0.2s";
      setTimeout(() => toast.remove(), 220);
    }, duration);
  }

  function showConfirm({ title = "Confirmar Ação", message = "Deseja continuar?", acceptText = "Confirmar", danger = true } = {}) {
    return new Promise((resolve) => {
      const modal = $("#modal-confirm");
      $("#confirm-title").innerHTML = `<i class="fa-solid fa-circle-info"></i> ${escapeHtml(title)}`;
      $("#confirm-message").textContent = message;
      const btnAccept = $("#btn-confirm-accept");
      const btnCancel = $("#btn-confirm-cancel");
      btnAccept.textContent = acceptText;
      btnAccept.className = danger ? "btn btn-danger" : "btn btn-primary";

      const cleanup = (result) => {
        modal.classList.add("hidden");
        btnAccept.removeEventListener("click", onYes);
        btnCancel.removeEventListener("click", onNo);
        resolve(result);
      };

      const onYes = () => cleanup(true);
      const onNo = () => cleanup(false);

      btnAccept.addEventListener("click", onYes);
      btnCancel.addEventListener("click", onNo);
      modal.classList.remove("hidden");
    });
  }

  /* =========================================================
     TEMA CLARO / ESCURO
     ========================================================= */
  function applyTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.body.dataset.theme = t;
    PrefsStore.save({ theme: t });

    const iconClass = t === "dark" ? "fa-solid fa-sun" : "fa-solid fa-moon";
    const hBtn = $("#btn-toggle-theme-home i");
    const sBtn = $("#btn-toggle-theme-studio i");
    if (hBtn) hBtn.className = iconClass;
    if (sBtn) sBtn.className = iconClass;
  }

  function toggleTheme() {
    applyTheme(document.body.dataset.theme === "dark" ? "light" : "dark");
  }

  /* =========================================================
     TELA 1: HUB / GALERIA DE PROJETOS
     ========================================================= */
  async function refreshProjectsGallery() {
    state.projects = await ProjectDB.listProjects();
    renderProjectsGrid();
    $("#storage-usage-badge span").textContent = await ProjectDB.getStorageUsageText();
  }

  function renderProjectsGrid() {
    const query = ($("#project-search").value || "").trim().toLowerCase();
    const sortBy = $("#project-sort").value || "updated-desc";

    let list = state.projects.filter((p) => p.name.toLowerCase().includes(query));

    list.sort((a, b) => {
      if (sortBy === "updated-asc") return (a.updatedAt || 0) - (b.updatedAt || 0);
      if (sortBy === "name-asc") return a.name.localeCompare(b.name, "pt-BR");
      if (sortBy === "fps-desc") return (b.config?.fps || 12) - (a.config?.fps || 12);
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    $("#projects-count").textContent = `${state.projects.length} projeto${state.projects.length === 1 ? "" : "s"}`;

    const grid = $("#projects-grid");
    const empty = $("#projects-empty-state");
    grid.innerHTML = "";

    if (list.length === 0) {
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    for (const proj of list) {
      const card = document.createElement("article");
      card.className = "project-card";
      card.dataset.projectId = proj.id;

      const frameCount = proj.frames?.length || 1;
      const durSec = ProjectSchema.getTotalDurationSec(proj).toFixed(1);
      const fps = proj.config?.fps || 12;
      const ratio = proj.config?.aspectRatio || "16:9";
      const dims = `${proj.config?.width || 1280}x${proj.config?.height || 720}`;
      const thumbSrc = proj.thumbnail || "";

      card.innerHTML = `
        <div class="project-thumb-wrap" data-action="open" title="Abrir ${escapeHtml(proj.name)}">
          ${
            thumbSrc
              ? `<img class="project-thumb" src="${thumbSrc}" alt="${escapeHtml(proj.name)}">`
              : `<div class="project-thumb" style="width:100%;height:100%;background:${proj.config?.bgTransparent ? "transparent" : escapeHtml(proj.config?.bgColor || "#ffffff")}"></div>`
          }
          <div class="project-badges">
            <span class="project-badge">${fps} FPS</span>
            <span class="project-badge">${escapeHtml(ratio)}</span>
          </div>
          <div class="project-hover-play">
            <i class="fa-solid fa-play"></i>
          </div>
        </div>
        <div class="project-card-body">
          <div class="project-card-top">
            <h3 class="project-card-title" title="${escapeHtml(proj.name)}">${escapeHtml(proj.name)}</h3>
          </div>
          <div class="project-card-meta">
            <span><i class="fa-solid fa-film"></i> ${frameCount} quadro(s)</span>
            <span><i class="fa-solid fa-expand"></i> ${dims}</span>
            <span><i class="fa-solid fa-clock"></i> ${durSec}s</span>
          </div>
          <div class="project-card-actions">
            <button type="button" class="btn btn-xs btn-primary" data-action="open">
              <i class="fa-solid fa-pen-nib"></i> Abrir
            </button>
            <div class="project-card-actions-right">
              <button type="button" class="btn btn-icon btn-xs btn-ghost" data-action="config" title="Configurações do projeto">
                <i class="fa-solid fa-sliders"></i>
              </button>
              <button type="button" class="btn btn-icon btn-xs btn-ghost" data-action="duplicate" title="Duplicar projeto">
                <i class="fa-solid fa-clone"></i>
              </button>
              <button type="button" class="btn btn-icon btn-xs btn-ghost" data-action="transfer" title="Exportar (.json ou Pasta)">
                <i class="fa-solid fa-file-export"></i>
              </button>
              <button type="button" class="btn btn-icon btn-xs btn-ghost btn-danger-hover" data-action="delete" title="Excluir projeto">
                <i class="fa-solid fa-trash-can"></i>
              </button>
            </div>
          </div>
        </div>
      `;

      // Preview animado ao passar o mouse se houver mais de 1 quadro
      const thumbWrap = $(".project-thumb-wrap", card);
      let hoverTimer = null;
      if (proj.frames && proj.frames.length > 1) {
        thumbWrap.addEventListener("mouseenter", () => {
          const imgEl = $(".project-thumb", thumbWrap);
          if (!imgEl || imgEl.tagName !== "IMG") return;
          let idx = 0;
          const work = CanvasUtils.createCanvas(240, Math.max(80, Math.round((240 * proj.config.height) / proj.config.width)));
          hoverTimer = setInterval(async () => {
            idx = (idx + 1) % proj.frames.length;
            await CanvasUtils.renderFrameComposite(proj, proj.frames[idx], work);
            if (hoverTimer) imgEl.src = work.toDataURL("image/png");
          }, Math.max(60, Math.round(1000 / fps)));
        });
        thumbWrap.addEventListener("mouseleave", () => {
          if (hoverTimer) {
            clearInterval(hoverTimer);
            hoverTimer = null;
          }
          const imgEl = $(".project-thumb", thumbWrap);
          if (imgEl && imgEl.tagName === "IMG" && proj.thumbnail) {
            imgEl.src = proj.thumbnail;
          }
        });
      }

      card.addEventListener("click", async (e) => {
        const trigger = e.target.closest("[data-action]");
        if (!trigger) return;
        const action = trigger.dataset.action;

        if (action === "open") {
          openProjectInStudio(proj.id);
        } else if (action === "config") {
          openProjectConfigModal("edit", proj);
        } else if (action === "duplicate") {
          await ProjectDB.duplicateProject(proj.id);
          await refreshProjectsGallery();
          showToast("Projeto duplicado!", "success");
        } else if (action === "transfer") {
          openTransferModal(proj);
        } else if (action === "delete") {
          const ok = await showConfirm({
            title: "Excluir Projeto",
            message: `Deseja excluir permanentemente "${proj.name}"? Essa ação não pode ser desfeita.`,
            acceptText: "Excluir",
            danger: true
          });
          if (ok) {
            await ProjectDB.deleteProject(proj.id);
            await refreshProjectsGallery();
            showToast("Projeto excluído.", "info");
          }
        }
      });

      grid.appendChild(card);
    }
  }

  /* =========================================================
     ABRIR PROJETO NO ESTÚDIO / VOLTAR PARA HOME
     ========================================================= */
  async function openProjectInStudio(projectOrId) {
    const project = typeof projectOrId === "string" ? await ProjectDB.getProject(projectOrId) : projectOrId;
    if (!project) {
      showToast("Não foi possível carregar o projeto.", "error");
      return;
    }

    state.activeProject = ProjectSchema.normalize(project);
    $("#home-view").classList.add("hidden");
    $("#studio-view").classList.remove("hidden");

    await stage.setProject(state.activeProject);

    syncStudioHeaderAndBadges();
    renderLayersList();
    renderFramesTimeline();
    await renderAudioTimeline();
    updateHistoryButtons();
    fitStageToViewport();
    updateBrushCursorStyle();
    setSaveStatus("saved");
  }

  async function exitStudioToHome() {
    stopPlayback();
    stage.commitFloatingSelection();
    await flushSave();
    audioEngine.stopAll();
    state.activeProject = null;
    closeAllPopovers();
    $("#studio-view").classList.add("hidden");
    $("#home-view").classList.remove("hidden");
    await refreshProjectsGallery();
  }

  /* =========================================================
     AUTO-SAVE LOCAL (INDEXEDDB)
     ========================================================= */
  function setSaveStatus(mode) {
    const btn = $("#btn-save-now");
    const icon = $("#save-status-icon");
    const text = $("#save-status-text");
    if (!btn || !icon || !text) return;

    if (mode === "saving") {
      btn.classList.add("is-saving");
      icon.className = "fa-solid fa-rotate";
      text.textContent = "Salvando...";
    } else {
      btn.classList.remove("is-saving");
      icon.className = "fa-solid fa-circle-check";
      text.textContent = "Salvo";
    }
  }

  function scheduleSave() {
    if (!state.activeProject) return;
    state.isDirty = true;
    setSaveStatus("saving");
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      flushSave();
    }, 800);
  }

  async function flushSave() {
    clearTimeout(state.saveTimer);
    if (!state.activeProject) return;
    try {
      await ProjectDB.saveProject(state.activeProject, state.isDirty);
      state.isDirty = false;
      setSaveStatus("saved");
    } catch (err) {
      showToast(err.message || "Falha ao salvar localmente.", "error");
    }
  }

  /* =========================================================
     SINCRONIZAÇÃO DE CABEÇALHO E CONFIGURAÇÕES DO ESTÚDIO
     ========================================================= */
  function syncStudioHeaderAndBadges() {
    const p = state.activeProject;
    if (!p) return;

    $("#project-title-input").value = p.name;
    $("#hud-dimensions").textContent = `${p.config.width} x ${p.config.height} · ${p.config.aspectRatio} · ${p.config.fps} FPS`;
    $("#timeline-fps-text").textContent = `${p.config.fps} FPS`;

    // Onion Skin UI
    const onion = p.config.onionSkin;
    $("#btn-toggle-onion").classList.toggle("active", Boolean(onion.enabled));
    $("#onion-enabled").checked = Boolean(onion.enabled);
    $("#onion-prev-count").value = onion.prevCount;
    $("#onion-prev-label").textContent = onion.prevCount;
    $("#onion-next-count").value = onion.nextCount;
    $("#onion-next-label").textContent = onion.nextCount;
    $("#onion-opacity").value = Math.round(onion.opacity * 100);
    $("#onion-opacity-label").textContent = `${Math.round(onion.opacity * 100)}%`;
    $("#onion-tinted").checked = Boolean(onion.tinted);
    $("#onion-skip-empty").checked = Boolean(onion.skipEmpty);

    // Grid & Simetria UI
    const grid = p.config.grid;
    $("#btn-toggle-grid").classList.toggle("active", Boolean(grid.enabled || grid.thirds || grid.safezone));
    $("#btn-toggle-symmetry").classList.toggle("active", grid.symmetry !== "none");
    $("#grid-enabled").checked = Boolean(grid.enabled);
    $("#grid-size").value = grid.size;
    $("#grid-size-label").textContent = `${grid.size} px`;
    $("#grid-opacity").value = Math.round(grid.opacity * 100);
    $("#grid-opacity-label").textContent = `${Math.round(grid.opacity * 100)}%`;
    $("#guides-thirds").checked = Boolean(grid.thirds);
    $("#guides-safezone").checked = Boolean(grid.safezone);
    $("#symmetry-mode-select").value = grid.symmetry || "none";

    // Fundo Rápido
    $("#quick-bg-color").value = p.config.bgColor || "#ffffff";
    $("#quick-bg-transparent").checked = Boolean(p.config.bgTransparent);
    $("#btn-clear-bg-image").classList.toggle("hidden", !p.config.bgImage);

    // Dimensões CSS do stack do canvas
    const stack = $("#stage-canvas-stack");
    stack.style.width = `${p.config.width}px`;
    stack.style.height = `${p.config.height}px`;

    updateTimelineReadout();
    updateAudioCountBadge();
  }

  function updateHistoryButtons() {
    $("#btn-undo").disabled = !stage.canUndo();
    $("#btn-redo").disabled = !stage.canRedo();
  }

  /* =========================================================
     NAVEGAÇÃO NO PALCO (ZOOM, PAN, ROTAÇÃO E CONVERSÃO COORD.)
     ========================================================= */
  function applyStageTransform() {
    const wrapper = $("#stage-transform-wrapper");
    wrapper.style.transform = `translate(${state.panX}px, ${state.panY}px) rotate(${state.rotation}deg) scale(${state.zoom})`;
    $("#zoom-display").textContent = `${Math.round(state.zoom * 100)}%`;
    $("#rotation-display").textContent = `${Math.round(state.rotation)}°`;
    updateBrushCursorStyle();
  }

  function fitStageToViewport() {
    if (!state.activeProject) return;
    const vp = $("#stage-viewport");
    const rect = vp.getBoundingClientRect();
    const pad = 64;
    const scaleX = Math.max(0.1, (rect.width - pad) / state.activeProject.config.width);
    const scaleY = Math.max(0.1, (rect.height - pad) / state.activeProject.config.height);
    state.zoom = Math.min(1.5, Math.max(0.1, Math.min(scaleX, scaleY)));
    state.panX = 0;
    state.panY = 0;
    state.rotation = 0;
    applyStageTransform();
  }

  function setZoom(nextZoom, focalClientX = null, focalClientY = null) {
    const clamped = ColorUtils.clamp(nextZoom, 0.1, 8);
    if (focalClientX !== null && focalClientY !== null) {
      const vpRect = $("#stage-viewport").getBoundingClientRect();
      const cx = vpRect.left + vpRect.width / 2;
      const cy = vpRect.top + vpRect.height / 2;
      const ratio = clamped / state.zoom;
      state.panX = focalClientX - cx - (focalClientX - cx - state.panX) * ratio;
      state.panY = focalClientY - cy - (focalClientY - cy - state.panY) * ratio;
    }
    state.zoom = clamped;
    applyStageTransform();
  }

  function screenToCanvas(clientX, clientY) {
    const p = state.activeProject;
    if (!p) return { x: 0, y: 0 };
    const vpRect = $("#stage-viewport").getBoundingClientRect();
    const vx = clientX - (vpRect.left + vpRect.width / 2) - state.panX;
    const vy = clientY - (vpRect.top + vpRect.height / 2) - state.panY;

    const rad = (state.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    const ux = vx * cos + vy * sin;
    const uy = -vx * sin + vy * cos;

    return {
      x: ux / state.zoom + p.config.width / 2,
      y: uy / state.zoom + p.config.height / 2
    };
  }

  /* =========================================================
     FERRAMENTAS, POPOVERS E SELETOR DE CORES
     ========================================================= */
  function closeAllPopovers() {
    $$(".tool-popover").forEach((pop) => pop.classList.add("hidden"));
  }

  function togglePopover(popoverId) {
    const target = document.getElementById(popoverId);
    if (!target) return;
    const wasHidden = target.classList.contains("hidden");
    closeAllPopovers();
    if (wasHidden) {
      target.classList.remove("hidden");
      if (popoverId === "popover-color") {
        state.prevColor = state.color;
        updateColorPickerUI();
      }
    }
  }

  function selectTool(toolName, togglePop = true) {
    const previous = state.tool;
    if (toolName !== "select" && stage.hasFloatingSelection()) {
      stage.commitFloatingSelection();
    }

    state.tool = toolName;
    $$(".tool-btn[data-tool]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tool === toolName);
    });

    const activeBtn = $(`.tool-btn[data-tool="${toolName}"]`);
    const popId = activeBtn?.dataset.popover;

    if (popId && togglePop && previous === toolName) {
      togglePopover(popId);
    } else if (popId && toolName === "text") {
      closeAllPopovers();
      $("#popover-text").classList.remove("hidden");
    } else {
      closeAllPopovers();
    }

    syncQuickSizeControl();
    updateStageCursorAndHint();
  }

  function syncQuickSizeControl() {
    const slider = $("#quick-size-slider");
    const label = $("#quick-size-value");
    const preview = $("#quick-brush-preview");

    let size = state.brushSize;
    if (state.tool === "eraser") size = state.eraserSize;
    else if (state.tool === "shape") size = state.shapeStrokeWidth;

    slider.value = size;
    label.textContent = `${size}px`;
    const dotSize = Math.max(3, Math.min(26, Math.round(size * 0.35)));
    preview.style.width = `${dotSize}px`;
    preview.style.height = `${dotSize}px`;
    preview.style.background = state.tool === "eraser" ? "transparent" : state.color;
  }

  function updateStageCursorAndHint() {
    const stack = $("#stage-canvas-stack");
    const hint = $("#hud-tool-hint");
    const hints = {
      brush: "Pincel ativo · Espaço + arrastar move o palco",
      eraser: "Borracha ativa · Ajuste tamanho em [ ou ]",
      fill: "Balde de Tinta · Clique em uma área fechada para preencher",
      select: "Seleção · Contorne ou arraste para mover e transformar",
      shape: "Formas · Arraste no canvas (segure Shift para proporção 1:1)",
      text: "Texto · Digite no painel lateral e clique em Inserir",
      eyedropper: "Conta-gotas · Clique no palco para capturar a cor",
      hand: "Mover Palco · Arraste para navegar pela área de desenho"
    };
    hint.textContent = hints[state.tool] || "";

    if (state.spacePressed || state.tool === "hand") {
      stack.style.cursor = "grab";
    } else if (state.tool === "eyedropper" || state.tool === "fill" || state.tool === "select" || state.tool === "shape") {
      stack.style.cursor = "crosshair";
    } else {
      stack.style.cursor = "none";
    }
    updateBrushCursorStyle();
  }

  function updateBrushCursorStyle() {
    const cursor = $("#brush-cursor");
    const showRing = (state.tool === "brush" || state.tool === "eraser") && !state.spacePressed && !state.isPlaying;
    if (!showRing) {
      cursor.classList.add("hidden");
      return;
    }
    const baseSize = state.tool === "eraser" ? state.eraserSize : state.brushSize;
    const screenSize = Math.max(6, baseSize * state.zoom);
    cursor.style.width = `${screenSize}px`;
    cursor.style.height = `${screenSize}px`;
  }

  /* ---------- SELETOR DE CORES HSV ---------- */
  function drawColorSVCanvas() {
    const canvas = $("#color-sv-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    const hueRgb = ColorUtils.hsvToRgb(state.hsv.h, 1, 1);

    ctx.fillStyle = ColorUtils.rgbToHex(hueRgb.r, hueRgb.g, hueRgb.b);
    ctx.fillRect(0, 0, w, h);

    const whiteGrad = ctx.createLinearGradient(0, 0, w, 0);
    whiteGrad.addColorStop(0, "rgba(255,255,255,1)");
    whiteGrad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = whiteGrad;
    ctx.fillRect(0, 0, w, h);

    const blackGrad = ctx.createLinearGradient(0, 0, 0, h);
    blackGrad.addColorStop(0, "rgba(0,0,0,0)");
    blackGrad.addColorStop(1, "rgba(0,0,0,1)");
    ctx.fillStyle = blackGrad;
    ctx.fillRect(0, 0, w, h);
  }

  function setActiveColor(hex, fromHsv = false) {
    const rgb = ColorUtils.hexToRgb(hex);
    const cleanHex = ColorUtils.rgbToHex(rgb.r, rgb.g, rgb.b);
    state.color = cleanHex;
    if (!fromHsv) {
      state.hsv = ColorUtils.rgbToHsv(rgb.r, rgb.g, rgb.b);
    }
    updateColorPickerUI();
    syncQuickSizeControl();
  }

  function updateColorPickerUI() {
    const rgb = ColorUtils.hexToRgb(state.color);
    $("#current-color-dot").style.background = state.color;
    $("#color-curr-preview").style.background = state.color;
    $("#color-prev-preview").style.background = state.prevColor;
    $("#color-hex-input").value = state.color;
    $("#color-r-input").value = rgb.r;
    $("#color-g-input").value = rgb.g;
    $("#color-b-input").value = rgb.b;
    $("#color-hue-slider").value = Math.round(state.hsv.h);
    $("#color-alpha-slider").value = Math.round(state.brushOpacity * 100);

    drawColorSVCanvas();
    const svCursor = $("#color-sv-cursor");
    svCursor.style.left = `${state.hsv.s * 100}%`;
    svCursor.style.top = `${(1 - state.hsv.v) * 100}%`;

    renderColorSwatches();
  }

  function renderColorSwatches() {
    const prefs = PrefsStore.load();
    const renderList = (containerId, colors) => {
      const container = $(containerId);
      if (!container) return;
      container.innerHTML = "";
      for (const hex of colors) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `swatch-item${hex.toUpperCase() === state.color.toUpperCase() ? " active" : ""}`;
        btn.style.background = hex;
        btn.title = hex;
        btn.addEventListener("click", () => {
          setActiveColor(hex);
          PrefsStore.pushRecentColor(hex);
        });
        container.appendChild(btn);
      }
    };
    renderList("#recent-colors-list", prefs.recentColors);
    renderList("#palette-colors-list", prefs.paletteColors);
  }

  /* =========================================================
     CAIXA DE TRANSFORMAÇÃO LIVRE (SELEÇÃO / IMAGEM / TEXTO)
     ========================================================= */
  function syncTransformBoxUI(tf) {
    const box = $("#transform-box");
    if (!tf) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    box.style.left = `${tf.x}px`;
    box.style.top = `${tf.y}px`;
    box.style.width = `${tf.width}px`;
    box.style.height = `${tf.height}px`;
    box.style.transform = `rotate(${tf.rotation || 0}deg)`;
  }

  function bindTransformBoxEvents() {
    const box = $("#transform-box");
    let dragMode = null;
    let startPt = null;
    let startTf = null;

    const onDown = (e) => {
      if (e.target.closest("#transform-actions-bar")) return;
      const tf = stage.getFloatingTransform();
      if (!tf) return;

      e.stopPropagation();
      e.preventDefault();
      const handleEl = e.target.closest("[data-handle]");
      dragMode = handleEl ? handleEl.dataset.handle : "move";
      startPt = screenToCanvas(e.clientX, e.clientY);
      startTf = { ...tf };
      box.setPointerCapture?.(e.pointerId);
    };

    const onMove = (e) => {
      if (!dragMode || !startTf) return;
      const currPt = screenToCanvas(e.clientX, e.clientY);

      if (dragMode === "move") {
        stage.setFloatingTransform({
          x: startTf.x + (currPt.x - startPt.x),
          y: startTf.y + (currPt.y - startPt.y)
        });
      } else if (dragMode === "rot") {
        const cx = startTf.x + startTf.width / 2;
        const cy = startTf.y + startTf.height / 2;
        let deg = (Math.atan2(currPt.y - cy, currPt.x - cx) * 180) / Math.PI + 90;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        stage.setFloatingTransform({ rotation: deg });
      } else {
        // Redimensionamento no referencial rotacionado da caixa
        const rad = ((startTf.rotation || 0) * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const dxGlobal = currPt.x - startPt.x;
        const dyGlobal = currPt.y - startPt.y;
        const dx = dxGlobal * cos + dyGlobal * sin;
        const dy = -dxGlobal * sin + dyGlobal * cos;

        let { x, y, width, height } = startTf;
        const aspect = startTf.width / Math.max(1, startTf.height);

        if (dragMode.includes("e")) width = Math.max(10, startTf.width + dx);
        if (dragMode.includes("s")) height = Math.max(10, startTf.height + dy);
        if (dragMode.includes("w")) {
          const nw = Math.max(10, startTf.width - dx);
          x += startTf.width - nw;
          width = nw;
        }
        if (dragMode.includes("n")) {
          const nh = Math.max(10, startTf.height - dy);
          y += startTf.height - nh;
          height = nh;
        }

        if (e.shiftKey && dragMode.length === 2) {
          height = Math.max(10, width / aspect);
        }

        stage.setFloatingTransform({ x, y, width, height });
      }
    };

    const onUp = () => {
      dragMode = null;
      startTf = null;
    };

    box.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);

    $("#btn-tf-commit").addEventListener("click", () => stage.commitFloatingSelection());
    $("#btn-tf-flip-h").addEventListener("click", () => stage.flipFloating("h"));
    $("#btn-tf-flip-v").addEventListener("click", () => stage.flipFloating("v"));
    $("#btn-tf-duplicate").addEventListener("click", () => stage.duplicateFloating());
    $("#btn-tf-delete").addEventListener("click", () => stage.deleteFloating());
  }

  /* =========================================================
     INTERAÇÃO DE PONTEIRO NO PALCO (DESENHO, PAN, PINÇA)
     ========================================================= */
  function bindStagePointerEvents() {
    const vp = $("#stage-viewport");
    const activePointers = new Map();
    let mode = null; // 'draw' | 'shape' | 'select' | 'pan' | 'pinch'
    let panStart = null;
    let pinchLast = null;

    const getToolConfig = () => {
      if (state.tool === "eraser") {
        return {
          tool: "eraser",
          eraserMode: state.eraserMode,
          size: state.eraserSize,
          opacity: state.eraserOpacity,
          smooth: 0.15
        };
      }
      return {
        tool: "brush",
        brushType: state.brushType,
        size: state.brushSize,
        opacity: state.brushType === "marker" ? Math.min(0.65, state.brushOpacity) : state.brushOpacity,
        smooth: state.brushSmooth,
        usePressure: state.brushPressure,
        color: state.color
      };
    };

    vp.addEventListener("pointerdown", (e) => {
      if (!state.activeProject || state.isPlaying) return;
      if (e.target.closest("#transform-box")) return;

      closeAllPopovers();
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      vp.setPointerCapture?.(e.pointerId);

      // Gesto de dois dedos (Pan + Zoom pinça)
      if (activePointers.size === 2) {
        if (mode === "draw") stage.endStroke();
        mode = "pinch";
        const pts = Array.from(activePointers.values());
        pinchLast = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2
        };
        return;
      }

      if (e.button === 1 || state.spacePressed || state.tool === "hand") {
        mode = "pan";
        panStart = { x: e.clientX - state.panX, y: e.clientY - state.panY };
        $("#stage-canvas-stack").style.cursor = "grabbing";
        return;
      }

      if (e.button !== 0) return;
      if (state.stylusOnly && e.pointerType === "touch") return;

      // Se há seleção flutuante e clicou fora dela (com outra ferramenta ou seleção) -> confirma
      if (stage.hasFloatingSelection() && state.tool !== "eyedropper") {
        stage.commitFloatingSelection();
      }

      const pt = screenToCanvas(e.clientX, e.clientY);
      pt.pressure = e.pointerType === "pen" && e.pressure > 0 ? e.pressure : 0.5;

      if (state.tool === "brush" || state.tool === "eraser") {
        const layer = stage.getActiveLayer();
        if (layer?.locked) {
          showToast("A camada ativa está bloqueada.", "warning");
          return;
        }
        if (state.tool === "brush") PrefsStore.pushRecentColor(state.color);
        if (stage.beginStroke(pt, getToolConfig())) {
          mode = "draw";
        }
      } else if (state.tool === "shape") {
        const layer = stage.getActiveLayer();
        if (layer?.locked) {
          showToast("A camada ativa está bloqueada.", "warning");
          return;
        }
        PrefsStore.pushRecentColor(state.color);
        stage.beginShape(pt, {
          type: state.shapeType,
          fillMode: state.shapeFillMode,
          strokeWidth: state.shapeStrokeWidth,
          opacity: state.shapeOpacity,
          constrain: state.shapeConstrain,
          color: state.color
        });
        mode = "shape";
      } else if (state.tool === "select") {
        const layer = stage.getActiveLayer();
        if (layer?.locked) {
          showToast("A camada ativa está bloqueada.", "warning");
          return;
        }
        stage.beginSelection(pt, state.selectMode);
        mode = "select";
      } else if (state.tool === "fill") {
        const layer = stage.getActiveLayer();
        if (layer?.locked) {
          showToast("A camada ativa está bloqueada.", "warning");
          return;
        }
        PrefsStore.pushRecentColor(state.color);
        stage.applyFloodFill(pt, {
          color: state.color,
          opacity: state.brushOpacity,
          tolerance: state.fillTolerance,
          expand: state.fillExpand,
          allLayers: state.fillAllLayers
        });
      } else if (state.tool === "eyedropper") {
        const picked = stage.pickColorAt(pt);
        if (picked) {
          setActiveColor(picked);
          PrefsStore.pushRecentColor(picked);
          showToast(`Cor capturada: ${picked}`, "info", 1500);
          selectTool("brush", false);
        }
      }
    });

    vp.addEventListener("pointermove", (e) => {
      if (!state.activeProject) return;

      // Atualiza cursor visual do pincel
      const cursor = $("#brush-cursor");
      if (!cursor.classList.contains("hidden")) {
        cursor.style.left = `${e.clientX}px`;
        cursor.style.top = `${e.clientY}px`;
      }

      const pt = screenToCanvas(e.clientX, e.clientY);
      $("#hud-cursor-coords").textContent = `X: ${Math.round(pt.x)}, Y: ${Math.round(pt.y)}`;

      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      }

      if (mode === "pinch" && activePointers.size === 2 && pinchLast) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;

        state.panX += midX - pinchLast.midX;
        state.panY += midY - pinchLast.midY;
        if (pinchLast.dist > 5) {
          setZoom(state.zoom * (dist / pinchLast.dist), midX, midY);
        } else {
          applyStageTransform();
        }
        pinchLast = { dist, midX, midY };
        return;
      }

      if (mode === "pan" && panStart) {
        state.panX = e.clientX - panStart.x;
        state.panY = e.clientY - panStart.y;
        applyStageTransform();
        return;
      }

      if (mode === "draw") {
        const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
        for (const ce of events) {
          const cpt = screenToCanvas(ce.clientX, ce.clientY);
          cpt.pressure = ce.pointerType === "pen" && ce.pressure > 0 ? ce.pressure : 0.5;
          stage.moveStroke(cpt);
        }
      } else if (mode === "shape") {
        stage.moveShape(pt, e.shiftKey);
      } else if (mode === "select") {
        stage.moveSelection(pt);
      }
    });

    const endPointer = (e) => {
      activePointers.delete(e.pointerId);
      if (mode === "pinch" && activePointers.size < 2) {
        mode = null;
        pinchLast = null;
        return;
      }
      if (mode === "pan") {
        mode = null;
        panStart = null;
        updateStageCursorAndHint();
      } else if (mode === "draw") {
        mode = null;
        stage.endStroke();
      } else if (mode === "shape") {
        mode = null;
        stage.endShape(e.shiftKey);
      } else if (mode === "select") {
        mode = null;
        stage.endSelection();
      }
    };

    vp.addEventListener("pointerup", endPointer);
    vp.addEventListener("pointercancel", endPointer);

    // Zoom suave com roda do mouse
    vp.addEventListener(
      "wheel",
      (e) => {
        if (!state.activeProject) return;
        e.preventDefault();
        if (e.altKey) {
          state.rotation = (state.rotation + (e.deltaY > 0 ? 5 : -5)) % 360;
          applyStageTransform();
        } else {
          const factor = e.deltaY < 0 ? 1.12 : 0.89;
          setZoom(state.zoom * factor, e.clientX, e.clientY);
        }
      },
      { passive: false }
    );
  }

  /* =========================================================
     PAINEL DE CAMADAS (LAYERS)
     ========================================================= */
  function renderLayersList() {
    const p = state.activeProject;
    const listEl = $("#layers-list");
    if (!p || !listEl) return;

    const activeLayer = stage.getActiveLayer();
    if (activeLayer) {
      const pct = Math.round((activeLayer.opacity ?? 1) * 100);
      $("#layer-opacity-slider").value = pct;
      $("#layer-opacity-label").textContent = `${pct}%`;
      $("#layer-blend-select").value = activeLayer.blendMode || "source-over";
    }

    listEl.innerHTML = "";
    const frame = stage.getCurrentFrame();

    // Renderiza de cima para baixo (topo visual = último índice)
    for (let i = p.layers.length - 1; i >= 0; i--) {
      const layer = p.layers[i];
      const item = document.createElement("div");
      item.className = "layer-item";
      if (layer.id === activeLayer?.id) item.classList.add("active");
      if (!layer.visible) item.classList.add("is-hidden");
      item.draggable = true;
      item.dataset.layerId = layer.id;

      const celUrl = frame?.cels?.[layer.id] || "";
      item.innerHTML = `
        ${celUrl ? `<img class="layer-thumb" src="${celUrl}" alt="">` : `<div class="layer-thumb"></div>`}
        <div class="layer-info">
          <span class="layer-name" title="Duplo clique para renomear">${escapeHtml(layer.name)}</span>
          <span class="layer-meta">${Math.round((layer.opacity ?? 1) * 100)}%</span>
        </div>
        <div class="layer-actions">
          <button type="button" class="layer-action-btn ${layer.locked ? "is-locked" : ""}" data-layer-act="lock" title="${layer.locked ? "Desbloquear" : "Bloquear"}">
            <i class="fa-solid ${layer.locked ? "fa-lock" : "fa-lock-open"}"></i>
          </button>
          <button type="button" class="layer-action-btn" data-layer-act="vis" title="${layer.visible ? "Ocultar" : "Mostrar"}">
            <i class="fa-solid ${layer.visible ? "fa-eye" : "fa-eye-slash"}"></i>
          </button>
        </div>
      `;

      item.addEventListener("click", (e) => {
        const actBtn = e.target.closest("[data-layer-act]");
        if (actBtn) {
          const act = actBtn.dataset.layerAct;
          if (act === "vis") {
            layer.visible = !layer.visible;
            stage.renderComposite();
            stage.renderOnionSkin();
            updateFrameThumbAt(stage.frameIndex);
            renderLayersList();
            scheduleSave();
          } else if (act === "lock") {
            layer.locked = !layer.locked;
            renderLayersList();
            scheduleSave();
          }
          return;
        }
        stage.setActiveLayer(layer.id);
        renderLayersList();
      });

      item.addEventListener("dblclick", (e) => {
        if (e.target.closest(".layer-actions")) return;
        const nameEl = $(".layer-name", item);
        const input = document.createElement("input");
        input.type = "text";
        input.value = layer.name;
        input.style.padding = "2px 5px";
        input.style.fontSize = "12px";
        nameEl.replaceWith(input);
        input.focus();
        input.select();

        const finishRename = () => {
          const val = input.value.trim();
          if (val) layer.name = val;
          renderLayersList();
          scheduleSave();
        };
        input.addEventListener("blur", finishRename);
        input.addEventListener("keydown", (ke) => {
          if (ke.key === "Enter") input.blur();
          if (ke.key === "Escape") {
            input.value = layer.name;
            input.blur();
          }
        });
      });

      // Drag-and-drop para reordenar camadas
      item.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/layer-id", layer.id);
      });
      item.addEventListener("dragover", (e) => {
        e.preventDefault();
        item.classList.add("drag-over");
      });
      item.addEventListener("dragleave", () => item.classList.remove("drag-over"));
      item.addEventListener("drop", async (e) => {
        e.preventDefault();
        item.classList.remove("drag-over");
        const draggedId = e.dataTransfer.getData("text/layer-id");
        if (!draggedId || draggedId === layer.id) return;
        const fromIdx = p.layers.findIndex((l) => l.id === draggedId);
        const toIdx = p.layers.findIndex((l) => l.id === layer.id);
        if (fromIdx === -1 || toIdx === -1) return;
        const [moved] = p.layers.splice(fromIdx, 1);
        p.layers.splice(toIdx, 0, moved);
        stage.renderComposite();
        updateFrameThumbAt(stage.frameIndex);
        renderLayersList();
        scheduleSave();
      });

      listEl.appendChild(item);
    }

    const activeIdx = p.layers.findIndex((l) => l.id === activeLayer?.id);
    $("#btn-layer-up").disabled = activeIdx >= p.layers.length - 1;
    $("#btn-layer-down").disabled = activeIdx <= 0;
    $("#btn-merge-layer-down").disabled = activeIdx <= 0;
    $("#btn-delete-layer").disabled = p.layers.length <= 1;
  }

  /* =========================================================
     TIMELINE DE QUADROS (FILMSTRIP)
     ========================================================= */
  async function switchToFrame(index) {
    if (!state.activeProject) return;
    await stage.loadFrame(index);
    renderFramesTimelineSelection();
    renderLayersList();
    updateTimelineReadout();
  }

  function updateTimelineReadout() {
    const p = state.activeProject;
    if (!p) return;
    const total = p.frames.length;
    const cur = stage.frameIndex;
    const frame = stage.getCurrentFrame();

    $("#timeline-frame-counter").textContent = `${cur + 1} / ${total}`;
    let ticksBefore = 0;
    for (let i = 0; i < cur; i++) {
      ticksBefore += Math.max(1, p.frames[i].duration || 1);
    }
    $("#timeline-timecode").textContent = formatTimecode(ticksBefore / (p.config.fps || 12));
    $("#frame-hold-display").textContent = `${frame?.duration || 1}x`;
    $("#btn-paste-frame").disabled = !state.copiedFrameCels;
    $("#btn-delete-frame").disabled = total <= 1;
  }

  function renderFramesTimelineSelection() {
    $$(".frame-card", $("#frames-list")).forEach((card, idx) => {
      card.classList.toggle("active", idx === stage.frameIndex);
      if (idx === stage.frameIndex) {
        card.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
      }
    });
  }

  function updateFrameThumbAt(frameIdx) {
    const card = $(`.frame-card[data-frame-index="${frameIdx}"]`, $("#frames-list"));
    if (!card) return;
    const canvas = $(".frame-thumb-canvas", card);
    if (canvas) stage.renderFrameThumbnail(frameIdx, canvas);
  }

  function renderFramesTimeline() {
    const p = state.activeProject;
    const listEl = $("#frames-list");
    if (!p || !listEl) return;

    listEl.innerHTML = "";
    const ratio = p.config.width / p.config.height;
    const thumbH = 70;
    const thumbW = Math.max(36, Math.min(124, Math.round(thumbH * ratio)));

    p.frames.forEach((frame, idx) => {
      const card = document.createElement("div");
      card.className = `frame-card${idx === stage.frameIndex ? " active" : ""}`;
      card.dataset.frameIndex = String(idx);
      card.draggable = true;

      card.innerHTML = `
        <span class="frame-card-number">${idx + 1}</span>
        ${frame.duration > 1 ? `<span class="frame-hold-badge">${frame.duration}x</span>` : ""}
        <div class="frame-thumb-wrap">
          <canvas class="frame-thumb-canvas" width="${thumbW}" height="${thumbH}"></canvas>
        </div>
      `;

      const thumbCanvas = $(".frame-thumb-canvas", card);
      stage.renderFrameThumbnail(idx, thumbCanvas);

      card.addEventListener("click", () => {
        if (state.isPlaying) stopPlayback();
        switchToFrame(idx);
      });

      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        switchToFrame(idx).then(() => openFrameContextMenu(e.clientX, e.clientY, idx));
      });

      // Reordenar quadros por arraste
      card.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/frame-index", String(idx));
      });
      card.addEventListener("dragover", (e) => {
        e.preventDefault();
        card.classList.add("drag-over");
      });
      card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
      card.addEventListener("drop", async (e) => {
        e.preventDefault();
        card.classList.remove("drag-over");
        const fromIdx = Number(e.dataTransfer.getData("text/frame-index"));
        if (!Number.isInteger(fromIdx) || fromIdx === idx) return;
        const [moved] = p.frames.splice(fromIdx, 1);
        p.frames.splice(idx, 0, moved);
        renderFramesTimeline();
        await switchToFrame(idx);
        scheduleSave();
      });

      listEl.appendChild(card);
    });

    updateTimelineReadout();
  }

  async function addFrame(afterCurrent = true) {
    const p = state.activeProject;
    if (!p) return;
    stopPlayback();
    stage.commitFloatingSelection();

    const insertIdx = afterCurrent ? stage.frameIndex + 1 : p.frames.length;
    p.frames.splice(insertIdx, 0, {
      id: StorageUtils.uid("frm"),
      duration: 1,
      cels: {}
    });
    renderFramesTimeline();
    await switchToFrame(insertIdx);
    scheduleSave();
  }

  async function duplicateFrame(idx = stage.frameIndex) {
    const p = state.activeProject;
    if (!p || !p.frames[idx]) return;
    stopPlayback();
    stage.commitFloatingSelection();

    const src = p.frames[idx];
    const copy = {
      id: StorageUtils.uid("frm"),
      duration: src.duration || 1,
      cels: { ...(src.cels || {}) }
    };
    p.frames.splice(idx + 1, 0, copy);
    renderFramesTimeline();
    await switchToFrame(idx + 1);
    scheduleSave();
  }

  async function deleteFrame(idx = stage.frameIndex) {
    const p = state.activeProject;
    if (!p || p.frames.length <= 1) return;
    stopPlayback();
    stage.commitFloatingSelection(true);

    p.frames.splice(idx, 1);
    const nextIdx = Math.min(idx, p.frames.length - 1);
    stage.clearHistory();
    renderFramesTimeline();
    await switchToFrame(nextIdx);
    scheduleSave();
  }

  function openFrameContextMenu(x, y, frameIdx) {
    const menu = $("#context-menu");
    menu.innerHTML = `
      <button type="button" class="context-menu-item" data-ctx="add-after"><i class="fa-solid fa-plus"></i> Novo quadro após</button>
      <button type="button" class="context-menu-item" data-ctx="duplicate"><i class="fa-solid fa-clone"></i> Duplicar quadro</button>
      <button type="button" class="context-menu-item" data-ctx="copy"><i class="fa-solid fa-copy"></i> Copiar quadro</button>
      <button type="button" class="context-menu-item" data-ctx="paste" ${state.copiedFrameCels ? "" : "disabled"}><i class="fa-solid fa-paste"></i> Colar aqui</button>
      <div class="context-menu-divider"></div>
      <button type="button" class="context-menu-item danger" data-ctx="delete" ${state.activeProject.frames.length <= 1 ? "disabled" : ""}><i class="fa-solid fa-trash-can"></i> Excluir quadro</button>
    `;
    menu.style.left = `${Math.min(window.innerWidth - 205, x)}px`;
    menu.style.top = `${Math.min(window.innerHeight - 210, y)}px`;
    menu.classList.remove("hidden");

    const onClick = async (ev) => {
      const btn = ev.target.closest("[data-ctx]");
      if (!btn) return;
      const act = btn.dataset.ctx;
      menu.classList.add("hidden");
      menu.removeEventListener("click", onClick);

      if (act === "add-after") await addFrame(true);
      else if (act === "duplicate") await duplicateFrame(frameIdx);
      else if (act === "copy") {
        state.copiedFrameCels = { ...(state.activeProject.frames[frameIdx].cels || {}) };
        updateTimelineReadout();
        showToast("Quadro copiado.", "info", 1500);
      } else if (act === "paste" && state.copiedFrameCels) {
        state.activeProject.frames[frameIdx].cels = { ...state.copiedFrameCels };
        await stage.loadFrame(frameIdx);
        updateFrameThumbAt(frameIdx);
        renderLayersList();
        scheduleSave();
      } else if (act === "delete") await deleteFrame(frameIdx);
    };
    menu.addEventListener("click", onClick);
  }

  /* =========================================================
     REPRODUÇÃO EM TEMPO REAL (PLAY / PAUSE COM ÁUDIO)
     ========================================================= */
  function buildTickMap(project) {
    const map = [];
    for (let i = 0; i < project.frames.length; i++) {
      const ticks = Math.max(1, project.frames[i].duration || 1);
      for (let t = 0; t < ticks; t++) map.push(i);
    }
    return map;
  }

  async function togglePlayback() {
    if (state.isPlaying) {
      stopPlayback();
    } else {
      await startPlayback();
    }
  }

  async function startPlayback() {
    const p = state.activeProject;
    if (!p || !p.frames.length) return;
    stage.commitFloatingSelection();
    closeAllPopovers();

    await CanvasUtils.preloadProjectImages(p);
    state.isPlaying = true;
    $("#btn-play-pause").classList.add("is-playing");
    $("#play-pause-icon").className = "fa-solid fa-pause";
    updateBrushCursorStyle();

    // Limpa onion skin durante reprodução para visualização limpa
    stage.canvases.onionPrev.getContext("2d").clearRect(0, 0, p.config.width, p.config.height);
    stage.canvases.onionNext.getContext("2d").clearRect(0, 0, p.config.width, p.config.height);

    state.playTickMap = buildTickMap(p);
    let startTick = 0;
    for (let i = 0; i < stage.frameIndex; i++) {
      startTick += Math.max(1, p.frames[i].duration || 1);
    }
    if (startTick >= state.playTickMap.length - 1) {
      startTick = 0;
    }

    state.playStartTick = startTick;
    state.playStartTime = performance.now();
    await audioEngine.startTimelineAudio(p, startTick, state.masterMuted);

    const fps = Math.max(1, p.config.fps || 12);
    let lastRenderedFrame = -1;

    const step = async (now) => {
      if (!state.isPlaying) return;
      const elapsedSec = (now - state.playStartTime) / 1000;
      let tick = state.playStartTick + Math.floor(elapsedSec * fps);

      if (tick >= state.playTickMap.length) {
        if (state.loopPlayback) {
          state.playStartTick = 0;
          state.playStartTime = now;
          tick = 0;
          audioEngine.startTimelineAudio(p, 0, state.masterMuted);
        } else {
          stopPlayback();
          return;
        }
      }

      const targetFrameIdx = state.playTickMap[tick];
      if (targetFrameIdx !== lastRenderedFrame) {
        lastRenderedFrame = targetFrameIdx;
        stage.frameIndex = targetFrameIdx;
        await CanvasUtils.renderFrameComposite(p, p.frames[targetFrameIdx], stage.canvases.composite, {
          transparentBg: true
        });
        renderFramesTimelineSelection();
        updateTimelineReadout();
      }

      state.playRafId = requestAnimationFrame(step);
    };

    state.playRafId = requestAnimationFrame(step);
  }

  function stopPlayback() {
    if (!state.isPlaying) return;
    state.isPlaying = false;
    if (state.playRafId) {
      cancelAnimationFrame(state.playRafId);
      state.playRafId = null;
    }
    audioEngine.stopAll();
    $("#btn-play-pause").classList.remove("is-playing");
    $("#play-pause-icon").className = "fa-solid fa-play";
    updateBrushCursorStyle();
    if (state.activeProject) {
      stage.loadFrame(stage.frameIndex);
      renderLayersList();
    }
  }

  /* =========================================================
     TIMELINE DE ÁUDIO E ESTÚDIO DE GRAVAÇÃO / SFX
     ========================================================= */
  function updateAudioCountBadge() {
    const count = state.activeProject?.audioClips?.length || 0;
    $("#audio-count-badge").textContent = String(count);
  }

  async function renderAudioTimeline() {
    const p = state.activeProject;
    const container = $("#audio-clips-container");
    const emptyHint = $("#audio-empty-hint");
    if (!p || !container) return;

    updateAudioCountBadge();
    container.querySelectorAll(".audio-track-row").forEach((n) => n.remove());

    if (!p.audioClips.length) {
      emptyHint.classList.remove("hidden");
      $("#selected-audio-bar").classList.add("hidden");
      state.selectedAudioClipId = null;
      return;
    }

    emptyHint.classList.add("hidden");
    const fps = Math.max(1, p.config.fps || 12);
    const minWidth = Math.max(600, p.frames.length * TIMELINE_SLOT_PX + 240);
    container.style.width = `${minWidth}px`;

    for (const clip of p.audioClips) {
      const row = document.createElement("div");
      row.className = "audio-track-row";

      const decoded = await audioEngine.decodeClip(clip).catch(() => null);
      const totalDur = decoded ? decoded.durationSec : clip.durationSec || 1;
      const trimStart = clip.trimStartSec || 0;
      const trimEnd = clip.trimEndSec != null ? clip.trimEndSec : totalDur;
      const playableDur = Math.max(0.1, trimEnd - trimStart);

      const leftPx = (clip.startFrame || 0) * TIMELINE_SLOT_PX;
      const widthPx = Math.max(54, Math.round(playableDur * fps * TIMELINE_SLOT_PX));

      const clipEl = document.createElement("div");
      clipEl.className = `audio-clip${clip.id === state.selectedAudioClipId ? " selected" : ""}${clip.muted ? " is-muted" : ""}`;
      clipEl.style.left = `${leftPx}px`;
      clipEl.style.width = `${widthPx}px`;

      clipEl.innerHTML = `
        <div class="audio-clip-header">
          <span class="audio-clip-title">${escapeHtml(clip.name)}</span>
          <span>${playableDur.toFixed(1)}s</span>
        </div>
        <canvas class="waveform-canvas" width="${Math.min(900, widthPx)}" height="38"></canvas>
      `;

      if (decoded?.peaks) {
        audioEngine.drawWaveform($(".waveform-canvas", clipEl), decoded.peaks);
      }

      // Arrastar horizontalmente com snap aos quadros
      let dragging = false;
      let dragStartX = 0;
      let startFrameOrig = clip.startFrame || 0;

      clipEl.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        state.selectedAudioClipId = clip.id;
        syncSelectedAudioBar();
        $$(".audio-clip", container).forEach((el) => el.classList.toggle("selected", el === clipEl));

        dragging = true;
        dragStartX = e.clientX;
        startFrameOrig = clip.startFrame || 0;
        clipEl.setPointerCapture?.(e.pointerId);
      });

      clipEl.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dx = e.clientX - dragStartX;
        const deltaFrames = Math.round(dx / TIMELINE_SLOT_PX);
        const nextFrame = Math.max(0, startFrameOrig + deltaFrames);
        clip.startFrame = nextFrame;
        clipEl.style.left = `${nextFrame * TIMELINE_SLOT_PX}px`;
        if (state.selectedAudioClipId === clip.id) {
          $("#sel-audio-start-frame").value = String(nextFrame + 1);
        }
      });

      clipEl.addEventListener("pointerup", () => {
        if (dragging) {
          dragging = false;
          scheduleSave();
        }
      });

      row.appendChild(clipEl);
      container.appendChild(row);
    }

    syncSelectedAudioBar();
  }

  function syncSelectedAudioBar() {
    const p = state.activeProject;
    const bar = $("#selected-audio-bar");
    const clip = p?.audioClips?.find((c) => c.id === state.selectedAudioClipId);
    if (!clip) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    $("#sel-audio-name").textContent = clip.name;
    $("#sel-audio-start-frame").value = String((clip.startFrame || 0) + 1);
    const volPct = Math.round((clip.volume ?? 1) * 100);
    $("#sel-audio-volume").value = String(volPct);
    $("#sel-audio-volume-val").textContent = `${volPct}%`;
    $("#btn-sel-audio-mute").classList.toggle("active", Boolean(clip.muted));
  }

  async function addAudioClipToProject({ name, dataUrl, mimeType, durationSec, startFrame }) {
    if (!state.activeProject) return;
    const clip = {
      id: StorageUtils.uid("aud"),
      name: name || "Áudio",
      trackIndex: state.activeProject.audioClips.length,
      startFrame: Math.max(0, startFrame ?? stage.frameIndex),
      trimStartSec: 0,
      trimEndSec: null,
      durationSec: durationSec || 1,
      volume: 1,
      muted: false,
      mimeType: mimeType || "audio/wav",
      dataUrl
    };
    const decoded = await audioEngine.decodeClip(clip).catch(() => null);
    if (decoded) clip.durationSec = decoded.durationSec;

    state.activeProject.audioClips.push(clip);
    state.selectedAudioClipId = clip.id;

    // Abre a gaveta de áudio automaticamente para mostrar o clipe inserido
    if (!state.audioDrawerOpen) {
      state.audioDrawerOpen = true;
      $("#audio-timeline-drawer").classList.remove("hidden");
      $("#btn-toggle-audio-lane").classList.add("active");
    }

    await renderAudioTimeline();
    scheduleSave();
  }

  /* =========================================================
     MODAL DE NOVO PROJETO E CONFIGURAÇÕES DO CANVAS
     ========================================================= */
  function updateConfigPreview() {
    const w = Math.max(64, Math.min(4096, Number($("#cfg-width").value) || 1280));
    const h = Math.max(64, Math.min(4096, Number($("#cfg-height").value) || 720));
    const fps = Math.max(1, Math.min(60, Number($("#cfg-fps-input").value) || 12));
    const bg = $("#cfg-bg-color").value;
    const transparent = $("#cfg-bg-transparent").checked;

    const preview = $("#cfg-canvas-preview");
    const maxW = 240;
    const maxH = 200;
    const scale = Math.min(maxW / w, maxH / h);
    preview.style.width = `${Math.max(40, Math.round(w * scale))}px`;
    preview.style.height = `${Math.max(40, Math.round(h * scale))}px`;
    preview.classList.toggle("is-transparent", transparent);
    if (!transparent) preview.style.backgroundColor = bg;

    const activeRatioBtn = $("#cfg-aspect-pills .pill-btn.active");
    const ratioText = activeRatioBtn ? activeRatioBtn.dataset.ratio : "custom";
    $("#cfg-preview-label").textContent = `${w} x ${h}`;
    $("#cfg-preview-ratio").textContent = `${ratioText === "custom" ? "Livre" : ratioText} · ${fps} FPS`;

    const fpsDesc = fps <= 8 ? "Estilo Stop-motion" : fps <= 15 ? "Padrão FlipaClip / Tradicional" : fps <= 24 ? "Cinema / Fluido" : "Alta Fluidez";
    $("#cfg-fps-desc").textContent = `${fps} FPS — ${fpsDesc}`;
  }

  function openProjectConfigModal(mode = "create", projectObj = null) {
    state.configMode = mode;
    state.configTargetProjectId = projectObj?.id || null;

    const modal = $("#modal-project-config");
    const isEdit = mode === "edit" && projectObj;

    $("#modal-config-title").innerHTML = isEdit
      ? `<i class="fa-solid fa-sliders"></i> Configurações do Projeto`
      : `<i class="fa-solid fa-clapperboard"></i> Novo Projeto`;
    $("#btn-cfg-submit-text").textContent = isEdit ? "Aplicar Alterações" : "Criar Projeto";
    $("#cfg-resize-options").classList.toggle("hidden", !isEdit);

    const cfg = isEdit ? projectObj.config : {
      width: 1280,
      height: 720,
      aspectRatio: "16:9",
      lockRatio: true,
      fps: 12,
      bgColor: "#ffffff",
      bgTransparent: false
    };

    $("#cfg-project-name").value = isEdit ? projectObj.name : "Minha Animação";
    $("#cfg-width").value = cfg.width;
    $("#cfg-height").value = cfg.height;
    $("#cfg-lock-ratio").checked = cfg.lockRatio !== false;
    $("#cfg-fps-slider").value = cfg.fps;
    $("#cfg-fps-input").value = cfg.fps;
    $("#cfg-bg-color").value = cfg.bgColor || "#ffffff";
    $("#cfg-bg-transparent").checked = Boolean(cfg.bgTransparent);

    $$("#cfg-aspect-pills .pill-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.ratio === (cfg.aspectRatio || "16:9"));
    });
    $$("#cfg-fps-pills .pill-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.fps) === cfg.fps);
    });

    const presetKey = `${cfg.width}x${cfg.height}`;
    const presetSel = $("#cfg-size-preset");
    presetSel.value = Array.from(presetSel.options).some((o) => o.value === presetKey) ? presetKey : "custom";

    $$("#cfg-bg-swatches .mini-swatch").forEach((sw) => {
      sw.classList.toggle("active", sw.dataset.bg.toLowerCase() === (cfg.bgColor || "#ffffff").toLowerCase());
    });

    updateConfigPreview();
    modal.classList.remove("hidden");
  }

  /* =========================================================
     MODAIS: EXPORTAR ANIMAÇÃO E TRANSFERÊNCIA (.JSON / PASTA)
     ========================================================= */
  function openExportAnimationModal() {
    const p = state.activeProject;
    if (!p) return;
    stopPlayback();
    stage.commitFloatingSelection();

    const modal = $("#modal-export-animation");
    $("#exp-filename").value = StorageUtils.sanitizeFilename(p.name);
    $("#exp-range-start").value = 1;
    $("#exp-range-start").max = p.frames.length;
    $("#exp-range-end").value = p.frames.length;
    $("#exp-range-end").max = p.frames.length;
    $("#exp-transparent-bg").checked = Boolean(p.config.bgTransparent);
    $("#exp-progress-wrap").classList.add("hidden");
    $("#btn-start-export").disabled = false;

    const mimeSelect = $("#exp-video-mime");
    mimeSelect.innerHTML = "";
    const formats = ExportEngine.getSupportedVideoFormats();
    if (formats.length === 0) {
      mimeSelect.innerHTML = `<option value="video/webm">WebM Padrão</option>`;
    } else {
      for (const fmt of formats) {
        const opt = document.createElement("option");
        opt.value = fmt.mime;
        opt.textContent = fmt.label;
        mimeSelect.appendChild(opt);
      }
    }

    syncExportResolvedDims();
    selectExportFormat(state.exportFormat);
    modal.classList.remove("hidden");
  }

  function syncExportResolvedDims() {
    const p = state.activeProject;
    if (!p) return;
    const scale = Number($("#exp-scale").value) || 1;
    const w = Math.max(16, Math.round(p.config.width * scale));
    const h = Math.max(16, Math.round(p.config.height * scale));
    $("#exp-resolved-dims").textContent = `Saída: ${w} x ${h} px`;
  }

  function selectExportFormat(fmt) {
    state.exportFormat = fmt;
    $$(".format-card[data-export-format]").forEach((c) => {
      c.classList.toggle("active", c.dataset.exportFormat === fmt);
    });
    $("#exp-video-options").classList.toggle("hidden", fmt !== "video");
    $("#exp-gif-options").classList.toggle("hidden", fmt !== "gif");
    $("#exp-png-options").classList.toggle("hidden", fmt !== "png-zip" && fmt !== "spritesheet");
    $("#exp-sheet-options").classList.toggle("hidden", fmt !== "spritesheet");
  }

  function openTransferModal(projectForExport = null) {
    state.transferProjectTarget = projectForExport;
    $("#transfer-export-panel").classList.toggle("hidden", !projectForExport);
    $("#modal-project-transfer").classList.remove("hidden");
  }

  /* =========================================================
     IMPORTAÇÃO DE IMAGENS E PROJETOS (DRAG & DROP / INPUTS)
     ========================================================= */
  async function handleImageFilesImport(files) {
    const imgs = Array.from(files || []).filter((f) => f.type.startsWith("image/"));
    if (!imgs.length || !state.activeProject) return;

    if (imgs.length === 1) {
      const url = await StorageUtils.blobToDataURL(imgs[0]);
      await stage.importImageDataUrl(url);
      selectTool("select", false);
      showToast("Imagem importada! Ajuste tamanho/posição e clique em Aplicar.", "success");
      return;
    }

    const asSequence = await showConfirm({
      title: "Importar Múltiplas Imagens",
      message: `Você selecionou ${imgs.length} imagens. Deseja criar um quadro novo para cada imagem (sequência)? Clique em Cancelar para empilhar todas no quadro atual.`,
      acceptText: "Criar Sequência",
      danger: false
    });

    if (asSequence) {
      for (let i = 0; i < imgs.length; i++) {
        const url = await StorageUtils.blobToDataURL(imgs[i]);
        if (i > 0) await addFrame(true);
        await stage.importImageDataUrl(url);
        stage.commitFloatingSelection();
      }
      renderFramesTimeline();
      showToast(`${imgs.length} quadros criados com as imagens!`, "success");
    } else {
      for (const file of imgs) {
        const url = await StorageUtils.blobToDataURL(file);
        await stage.importImageDataUrl(url);
        stage.commitFloatingSelection();
      }
      showToast(`${imgs.length} imagens adicionadas ao quadro atual.`, "success");
    }
  }

  async function handleImportedProjects(importedList) {
    if (!importedList || !importedList.length) return;
    const saved = await ProjectTransfer.saveImportedProjects(importedList);
    await refreshProjectsGallery();
    $("#modal-project-transfer").classList.add("hidden");
    showToast(`${saved.length} projeto(s) importado(s) com sucesso!`, "success");
  }

  /* =========================================================
     BINDING GERAL DE TODOS OS CONTROLES DA INTERFACE
     ========================================================= */
  function bindAllEvents() {
    // Fechamento de modais e popovers
    $$("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const modal = btn.closest(".modal-backdrop");
        if (modal) {
          if (modal.id === "modal-audio-studio") stopMicPreviewAndRecording();
          modal.classList.add("hidden");
        }
      });
    });

    $$(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) {
          if (backdrop.id === "modal-audio-studio") stopMicPreviewAndRecording();
          backdrop.classList.add("hidden");
        }
      });
    });

    $$("[data-close-popover]").forEach((btn) => {
      btn.addEventListener("click", closeAllPopovers);
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#context-menu")) {
        $("#context-menu").classList.add("hidden");
      }
      if (
        !e.target.closest(".tool-popover") &&
        !e.target.closest("#tool-dock") &&
        !e.target.closest("#btn-onion-settings") &&
        !e.target.closest("#btn-toggle-grid")
      ) {
        closeAllPopovers();
      }
    });

    // Tema
    $("#btn-toggle-theme-home").addEventListener("click", toggleTheme);
    $("#btn-toggle-theme-studio").addEventListener("click", toggleTheme);

    // Home: Busca, Ordenação, Novo, Importar, Backup
    $("#project-search").addEventListener("input", renderProjectsGrid);
    $("#project-sort").addEventListener("change", renderProjectsGrid);
    $("#btn-new-project-home").addEventListener("click", () => openProjectConfigModal("create"));
    $("#btn-empty-new").addEventListener("click", () => openProjectConfigModal("create"));
    $("#btn-import-project-home").addEventListener("click", () => openTransferModal(null));
    $("#btn-empty-import").addEventListener("click", () => openTransferModal(null));

    $("#btn-backup-all").addEventListener("click", async () => {
      try {
        const all = await ProjectDB.listProjects();
        const file = await ProjectTransfer.exportAllProjectsBackup(all);
        showToast(`Backup geral gerado: ${file}`, "success");
      } catch (err) {
        showToast(err.message || "Erro ao gerar backup.", "error");
      }
    });

    // Templates da Home
    $$(".template-card[data-template]").forEach((card) => {
      card.addEventListener("click", async () => {
        const tpl = card.dataset.template;
        let project;
        if (tpl === "demo-bounce") {
          project = await DemoGenerator.createBounceDemoProject();
        } else if (tpl === "reels-vertical") {
          project = ProjectSchema.createBlank({
            name: "Reels / Shorts 9:16",
            width: 1080,
            height: 1920,
            aspectRatio: "9:16",
            fps: 24
          });
        } else if (tpl === "square-gif") {
          project = ProjectSchema.createBlank({
            name: "Animação Quadrada 1:1",
            width: 1080,
            height: 1080,
            aspectRatio: "1:1",
            fps: 12
          });
        } else {
          project = ProjectSchema.createBlank({
            name: "Animação HD 16:9",
            width: 1280,
            height: 720,
            aspectRatio: "16:9",
            fps: 12
          });
        }
        await ProjectDB.saveProject(project);
        await openProjectInStudio(project);
      });
    });

    // Drag & Drop de projetos na Home
    const homeView = $("#home-view");
    const homeDrop = $("#home-dropzone");
    homeView.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        homeDrop.classList.remove("hidden");
      }
    });
    homeDrop.addEventListener("dragleave", () => homeDrop.classList.add("hidden"));
    homeDrop.addEventListener("drop", async (e) => {
      e.preventDefault();
      homeDrop.classList.add("hidden");
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      try {
        const imported = await ProjectTransfer.importFromFile(file);
        await handleImportedProjects(imported);
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // Topbar do Estúdio
    $("#btn-back-home").addEventListener("click", exitStudioToHome);
    $("#btn-save-now").addEventListener("click", async () => {
      await flushSave();
      showToast("Projeto salvo localmente!", "success", 1800);
    });
    $("#project-title-input").addEventListener("input", (e) => {
      if (!state.activeProject) return;
      state.activeProject.name = e.target.value.trim() || "Sem Título";
      scheduleSave();
    });

    $("#btn-undo").addEventListener("click", () => stage.undo());
    $("#btn-redo").addEventListener("click", () => stage.redo());

    $("#btn-zoom-in").addEventListener("click", () => setZoom(state.zoom * 1.2));
    $("#btn-zoom-out").addEventListener("click", () => setZoom(state.zoom / 1.2));
    $("#zoom-display").addEventListener("click", () => setZoom(1));
    $("#btn-fit-stage").addEventListener("click", fitStageToViewport);

    $("#btn-rotate-left").addEventListener("click", () => {
      state.rotation = (state.rotation - 15) % 360;
      applyStageTransform();
    });
    $("#btn-rotate-right").addEventListener("click", () => {
      state.rotation = (state.rotation + 15) % 360;
      applyStageTransform();
    });
    $("#rotation-display").addEventListener("click", () => {
      state.rotation = 0;
      applyStageTransform();
    });

    $("#btn-toggle-onion").addEventListener("click", async () => {
      if (!state.activeProject) return;
      state.activeProject.config.onionSkin.enabled = !state.activeProject.config.onionSkin.enabled;
      syncStudioHeaderAndBadges();
      await stage.renderOnionSkin();
      scheduleSave();
    });
    $("#btn-onion-settings").addEventListener("click", () => togglePopover("popover-onion"));
    $("#btn-toggle-grid").addEventListener("click", () => togglePopover("popover-grid"));
    $("#btn-toggle-symmetry").addEventListener("click", () => {
      if (!state.activeProject) return;
      const cur = state.activeProject.config.grid.symmetry;
      state.activeProject.config.grid.symmetry = cur === "none" ? "vertical" : "none";
      syncStudioHeaderAndBadges();
      stage.renderOverlay();
      scheduleSave();
    });
    $("#btn-toggle-stylus-only").addEventListener("click", () => {
      state.stylusOnly = !state.stylusOnly;
      PrefsStore.save({ stylusOnly: state.stylusOnly });
      $("#btn-toggle-stylus-only").classList.toggle("active", state.stylusOnly);
      showToast(state.stylusOnly ? "Modo Apenas Caneta ativado" : "Toque para desenhar ativado", "info", 1800);
    });

    $("#btn-project-settings").addEventListener("click", () => {
      if (state.activeProject) openProjectConfigModal("edit", state.activeProject);
    });
    $("#btn-project-transfer").addEventListener("click", async () => {
      await flushSave();
      openTransferModal(state.activeProject);
    });
    $("#btn-export-animation").addEventListener("click", openExportAnimationModal);
    $("#btn-toggle-inspector").addEventListener("click", () => {
      const panel = $("#inspector-panel");
      panel.classList.toggle("collapsed");
      const isOpen = !panel.classList.contains("collapsed");
      $("#btn-toggle-inspector").classList.toggle("active", isOpen);
      PrefsStore.save({ inspectorOpen: isOpen });
    });
    $("#btn-shortcuts-modal").addEventListener("click", () => {
      $("#modal-shortcuts").classList.remove("hidden");
    });

    // Dock Esquerdo de Ferramentas
    $$(".tool-btn[data-tool]").forEach((btn) => {
      btn.addEventListener("click", () => selectTool(btn.dataset.tool, true));
    });
    $("#btn-color-picker").addEventListener("click", () => togglePopover("popover-color"));
    $("#btn-import-image").addEventListener("click", () => $("#input-import-image").click());

    $("#quick-size-slider").addEventListener("input", (e) => {
      const val = Number(e.target.value) || 8;
      if (state.tool === "eraser") {
        state.eraserSize = val;
        $("#eraser-size").value = val;
        $("#eraser-size-label").textContent = `${val} px`;
      } else if (state.tool === "shape") {
        state.shapeStrokeWidth = val;
        $("#shape-stroke-width").value = val;
        $("#shape-stroke-label").textContent = `${val} px`;
      } else {
        state.brushSize = val;
        $("#brush-size").value = val;
        $("#brush-size-label").textContent = `${val} px`;
      }
      syncQuickSizeControl();
      updateBrushCursorStyle();
    });

    // Popover Pincel
    $$(".brush-preset-btn[data-brush-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.brushType = btn.dataset.brushType;
        $$(".brush-preset-btn").forEach((b) => b.classList.toggle("active", b === btn));
        const icons = {
          pen: "fa-pen-nib",
          pencil: "fa-pencil",
          brush: "fa-paintbrush",
          marker: "fa-highlighter"
        };
        $("#active-brush-icon").className = `fa-solid ${icons[state.brushType] || "fa-pen-nib"}`;
      });
    });

    $("#brush-size").addEventListener("input", (e) => {
      state.brushSize = Number(e.target.value);
      $("#brush-size-label").textContent = `${state.brushSize} px`;
      syncQuickSizeControl();
      updateBrushCursorStyle();
    });
    $("#brush-opacity").addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      state.brushOpacity = pct / 100;
      $("#brush-opacity-label").textContent = `${pct}%`;
    });
    $("#brush-smooth").addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      state.brushSmooth = pct / 100;
      $("#brush-smooth-label").textContent = `${pct}%`;
    });
    $("#brush-pressure-toggle").addEventListener("change", (e) => {
      state.brushPressure = e.target.checked;
    });

    // Popover Borracha
    $$("[data-eraser-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.eraserMode = btn.dataset.eraserMode;
        $$("[data-eraser-mode]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    $("#eraser-size").addEventListener("input", (e) => {
      state.eraserSize = Number(e.target.value);
      $("#eraser-size-label").textContent = `${state.eraserSize} px`;
      syncQuickSizeControl();
      updateBrushCursorStyle();
    });
    $("#eraser-opacity").addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      state.eraserOpacity = pct / 100;
      $("#eraser-opacity-label").textContent = `${pct}%`;
    });
    $("#btn-clear-active-layer").addEventListener("click", () => {
      if (stage.clearActiveLayerOnFrame()) {
        closeAllPopovers();
        showToast("Camada limpa neste quadro.", "info", 1600);
      }
    });

    // Popover Balde de Tinta
    $("#fill-tolerance").addEventListener("input", (e) => {
      state.fillTolerance = Number(e.target.value);
      $("#fill-tolerance-label").textContent = String(state.fillTolerance);
    });
    $("#fill-expand").addEventListener("input", (e) => {
      state.fillExpand = Number(e.target.value);
      $("#fill-expand-label").textContent = `${state.fillExpand} px`;
    });
    $("#fill-all-layers").addEventListener("change", (e) => {
      state.fillAllLayers = e.target.checked;
    });

    // Popover Seleção
    $$("[data-select-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectMode = btn.dataset.selectMode;
        $$("[data-select-mode]").forEach((b) => b.classList.toggle("active", b === btn));
        $("#active-select-icon").className = `fa-solid ${state.selectMode === "rect" ? "fa-vector-square" : "fa-draw-polygon"}`;
      });
    });
    $("#btn-select-all").addEventListener("click", () => {
      selectTool("select", false);
      stage.selectAll();
    });
    $("#btn-sel-cut").addEventListener("click", () => stage.cutFloating());
    $("#btn-sel-copy").addEventListener("click", () => {
      if (stage.copyFloating()) showToast("Seleção copiada!", "info", 1500);
    });
    $("#btn-sel-paste").addEventListener("click", () => {
      selectTool("select", false);
      stage.pasteClipboard();
    });
    $("#btn-sel-flip-h").addEventListener("click", () => stage.flipFloating("h"));
    $("#btn-sel-flip-v").addEventListener("click", () => stage.flipFloating("v"));

    // Popover Formas
    $$(".shape-preset-btn[data-shape-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.shapeType = btn.dataset.shapeType;
        $$(".shape-preset-btn").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    $("#shape-fill-mode").addEventListener("change", (e) => {
      state.shapeFillMode = e.target.value;
    });
    $("#shape-stroke-width").addEventListener("input", (e) => {
      state.shapeStrokeWidth = Number(e.target.value);
      $("#shape-stroke-label").textContent = `${state.shapeStrokeWidth} px`;
      syncQuickSizeControl();
    });
    $("#shape-opacity").addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      state.shapeOpacity = pct / 100;
      $("#shape-opacity-label").textContent = `${pct}%`;
    });
    $("#shape-constrain-ratio").addEventListener("change", (e) => {
      state.shapeConstrain = e.target.checked;
    });

    // Popover Texto
    $("#text-font-family").addEventListener("change", (e) => {
      state.textOpts.fontFamily = e.target.value;
    });
    $("#text-font-size").addEventListener("input", (e) => {
      state.textOpts.fontSize = Number(e.target.value);
      $("#text-size-label").textContent = `${state.textOpts.fontSize} px`;
    });
    $("#text-bold").addEventListener("click", (e) => {
      state.textOpts.bold = !state.textOpts.bold;
      e.currentTarget.classList.toggle("active", state.textOpts.bold);
    });
    $("#text-italic").addEventListener("click", (e) => {
      state.textOpts.italic = !state.textOpts.italic;
      e.currentTarget.classList.toggle("active", state.textOpts.italic);
    });
    $$("[data-text-align]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.textOpts.align = btn.dataset.textAlign;
        $$("[data-text-align]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    $("#btn-apply-text").addEventListener("click", () => {
      const txt = $("#text-tool-input").value;
      if (!txt.trim()) {
        showToast("Digite um texto antes de inserir.", "warning");
        return;
      }
      if (stage.insertTextAsSelection({ ...state.textOpts, text: txt, color: state.color })) {
        closeAllPopovers();
        showToast("Texto inserido! Posicione no palco e clique em Aplicar.", "info", 2400);
      }
    });

    // Popover Seletor de Cores
    const svCanvas = $("#color-sv-canvas");
    let svPicking = false;
    const pickSV = (clientX, clientY) => {
      const rect = svCanvas.getBoundingClientRect();
      state.hsv.s = ColorUtils.clamp((clientX - rect.left) / rect.width, 0, 1);
      state.hsv.v = 1 - ColorUtils.clamp((clientY - rect.top) / rect.height, 0, 1);
      const rgb = ColorUtils.hsvToRgb(state.hsv.h, state.hsv.s, state.hsv.v);
      setActiveColor(ColorUtils.rgbToHex(rgb.r, rgb.g, rgb.b), true);
    };
    svCanvas.addEventListener("pointerdown", (e) => {
      svPicking = true;
      svCanvas.setPointerCapture?.(e.pointerId);
      pickSV(e.clientX, e.clientY);
    });
    svCanvas.addEventListener("pointermove", (e) => {
      if (svPicking) pickSV(e.clientX, e.clientY);
    });
    svCanvas.addEventListener("pointerup", () => {
      svPicking = false;
    });

    $("#color-hue-slider").addEventListener("input", (e) => {
      state.hsv.h = Number(e.target.value);
      const rgb = ColorUtils.hsvToRgb(state.hsv.h, state.hsv.s, state.hsv.v);
      setActiveColor(ColorUtils.rgbToHex(rgb.r, rgb.g, rgb.b), true);
    });
    $("#color-alpha-slider").addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      state.brushOpacity = Math.max(0.05, pct / 100);
      $("#brush-opacity").value = Math.round(state.brushOpacity * 100);
      $("#brush-opacity-label").textContent = `${Math.round(state.brushOpacity * 100)}%`;
    });
    $("#color-hex-input").addEventListener("change", (e) => {
      setActiveColor(e.target.value);
    });
    ["#color-r-input", "#color-g-input", "#color-b-input"].forEach((id) => {
      $(id).addEventListener("change", () => {
        const hex = ColorUtils.rgbToHex(
          Number($("#color-r-input").value),
          Number($("#color-g-input").value),
          Number($("#color-b-input").value)
        );
        setActiveColor(hex);
      });
    });
    $("#btn-add-palette-color").addEventListener("click", () => {
      PrefsStore.addPaletteColor(state.color);
      renderColorSwatches();
      showToast(`Cor ${state.color} salva na paleta.`, "success", 1500);
    });

    // Popover Onion Skin
    const updateOnion = async (fn) => {
      if (!state.activeProject) return;
      fn(state.activeProject.config.onionSkin);
      syncStudioHeaderAndBadges();
      await stage.renderOnionSkin();
      scheduleSave();
    };
    $("#onion-enabled").addEventListener("change", (e) => updateOnion((o) => (o.enabled = e.target.checked)));
    $("#onion-prev-count").addEventListener("input", (e) => updateOnion((o) => (o.prevCount = Number(e.target.value))));
    $("#onion-next-count").addEventListener("input", (e) => updateOnion((o) => (o.nextCount = Number(e.target.value))));
    $("#onion-opacity").addEventListener("input", (e) => updateOnion((o) => (o.opacity = Number(e.target.value) / 100)));
    $("#onion-tinted").addEventListener("change", (e) => updateOnion((o) => (o.tinted = e.target.checked)));
    $("#onion-skip-empty").addEventListener("change", (e) => updateOnion((o) => (o.skipEmpty = e.target.checked)));

    // Popover Grade, Guias e Simetria
    const updateGrid = (fn) => {
      if (!state.activeProject) return;
      fn(state.activeProject.config.grid);
      syncStudioHeaderAndBadges();
      stage.renderOverlay();
      scheduleSave();
    };
    $("#grid-enabled").addEventListener("change", (e) => updateGrid((g) => (g.enabled = e.target.checked)));
    $("#grid-size").addEventListener("input", (e) => updateGrid((g) => (g.size = Number(e.target.value))));
    $("#grid-opacity").addEventListener("input", (e) => updateGrid((g) => (g.opacity = Number(e.target.value) / 100)));
    $("#guides-thirds").addEventListener("change", (e) => updateGrid((g) => (g.thirds = e.target.checked)));
    $("#guides-safezone").addEventListener("change", (e) => updateGrid((g) => (g.safezone = e.target.checked)));
    $("#symmetry-mode-select").addEventListener("change", (e) => updateGrid((g) => (g.symmetry = e.target.value)));

    // Camadas e Fundo Rápido
    $("#btn-add-layer").addEventListener("click", async () => {
      const p = state.activeProject;
      if (!p) return;
      const newLayer = {
        id: StorageUtils.uid("lyr"),
        name: `Camada ${p.layers.length + 1}`,
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: "source-over"
      };
      p.layers.push(newLayer);
      stage.activeLayerId = newLayer.id;
      await stage.loadFrame(stage.frameIndex);
      renderLayersList();
      scheduleSave();
    });

    $("#layer-opacity-slider").addEventListener("input", (e) => {
      const layer = stage.getActiveLayer();
      if (!layer) return;
      const pct = Number(e.target.value);
      layer.opacity = pct / 100;
      $("#layer-opacity-label").textContent = `${pct}%`;
      stage.renderComposite();
      updateFrameThumbAt(stage.frameIndex);
      scheduleSave();
    });

    $("#layer-blend-select").addEventListener("change", (e) => {
      const layer = stage.getActiveLayer();
      if (!layer) return;
      layer.blendMode = e.target.value;
      stage.renderComposite();
      updateFrameThumbAt(stage.frameIndex);
      scheduleSave();
    });

    const moveActiveLayer = async (dir) => {
      const p = state.activeProject;
      const active = stage.getActiveLayer();
      if (!p || !active) return;
      const idx = p.layers.findIndex((l) => l.id === active.id);
      const target = idx + dir;
      if (target < 0 || target >= p.layers.length) return;
      const [item] = p.layers.splice(idx, 1);
      p.layers.splice(target, 0, item);
      stage.renderComposite();
      updateFrameThumbAt(stage.frameIndex);
      renderLayersList();
      scheduleSave();
    };

    $("#btn-layer-up").addEventListener("click", () => moveActiveLayer(1));
    $("#btn-layer-down").addEventListener("click", () => moveActiveLayer(-1));

    $("#btn-duplicate-layer").addEventListener("click", async () => {
      const p = state.activeProject;
      const active = stage.getActiveLayer();
      if (!p || !active) return;
      stage.commitFloatingSelection();
      const idx = p.layers.findIndex((l) => l.id === active.id);
      const copyLayer = {
        ...active,
        id: StorageUtils.uid("lyr"),
        name: `${active.name} (Cópia)`
      };
      p.layers.splice(idx + 1, 0, copyLayer);
      for (const frm of p.frames) {
        if (frm.cels?.[active.id]) {
          frm.cels[copyLayer.id] = frm.cels[active.id];
        }
      }
      stage.activeLayerId = copyLayer.id;
      await stage.loadFrame(stage.frameIndex);
      renderLayersList();
      scheduleSave();
    });

    $("#btn-merge-layer-down").addEventListener("click", async () => {
      const p = state.activeProject;
      const active = stage.getActiveLayer();
      if (!p || !active) return;
      const idx = p.layers.findIndex((l) => l.id === active.id);
      if (idx <= 0) return;
      stage.commitFloatingSelection();

      const lower = p.layers[idx - 1];
      const w = p.config.width;
      const h = p.config.height;

      for (const frm of p.frames) {
        const topUrl = frm.cels?.[active.id];
        const lowUrl = frm.cels?.[lower.id];
        if (!topUrl && !lowUrl) continue;

        const work = CanvasUtils.createCanvas(w, h);
        const ctx = work.getContext("2d");
        if (lowUrl) {
          const lowImg = await CanvasUtils.loadImage(lowUrl);
          if (lowImg) ctx.drawImage(lowImg, 0, 0, w, h);
        }
        if (topUrl) {
          const topImg = await CanvasUtils.loadImage(topUrl);
          if (topImg) {
            ctx.save();
            ctx.globalAlpha = active.opacity ?? 1;
            ctx.globalCompositeOperation = active.blendMode || "source-over";
            ctx.drawImage(topImg, 0, 0, w, h);
            ctx.restore();
          }
        }
        if (!CanvasUtils.isCanvasEmpty(work)) {
          frm.cels[lower.id] = work.toDataURL("image/png");
        }
        delete frm.cels?.[active.id];
      }

      p.layers.splice(idx, 1);
      stage.activeLayerId = lower.id;
      stage.clearHistory();
      await stage.loadFrame(stage.frameIndex);
      renderLayersList();
      renderFramesTimeline();
      scheduleSave();
      showToast("Camadas mescladas.", "info", 1600);
    });

    $("#btn-delete-layer").addEventListener("click", async () => {
      const p = state.activeProject;
      const active = stage.getActiveLayer();
      if (!p || !active || p.layers.length <= 1) return;
      const ok = await showConfirm({
        title: "Excluir Camada",
        message: `Remover a camada "${active.name}" de todos os quadros?`,
        acceptText: "Excluir",
        danger: true
      });
      if (!ok) return;

      p.layers = p.layers.filter((l) => l.id !== active.id);
      for (const frm of p.frames) {
        if (frm.cels) delete frm.cels[active.id];
      }
      stage.activeLayerId = p.layers[0].id;
      stage.clearHistory();
      await stage.loadFrame(stage.frameIndex);
      renderLayersList();
      renderFramesTimeline();
      scheduleSave();
    });

    // Fundo Rápido
    $("#quick-bg-color").addEventListener("input", (e) => {
      if (!state.activeProject) return;
      state.activeProject.config.bgColor = e.target.value;
      state.activeProject.config.bgTransparent = false;
      $("#quick-bg-transparent").checked = false;
      stage.renderBackground();
      renderFramesTimeline();
      scheduleSave();
    });

    $("#quick-bg-transparent").addEventListener("change", (e) => {
      if (!state.activeProject) return;
      state.activeProject.config.bgTransparent = e.target.checked;
      stage.renderBackground();
      renderFramesTimeline();
      scheduleSave();
    });

    $("#btn-set-bg-image").addEventListener("click", () => $("#input-import-bg-image").click());
    $("#btn-clear-bg-image").addEventListener("click", async () => {
      if (!state.activeProject) return;
      state.activeProject.config.bgImage = null;
      syncStudioHeaderAndBadges();
      await stage.renderBackground();
      renderFramesTimeline();
      scheduleSave();
    });

    // Timeline Controles e Reprodução
    $("#timeline-fps-badge").addEventListener("click", () => {
      if (state.activeProject) {
        openProjectConfigModal("edit", state.activeProject);
        setTimeout(() => $("#cfg-fps-input").focus(), 60);
      }
    });

    $("#btn-first-frame").addEventListener("click", () => {
      stopPlayback();
      switchToFrame(0);
    });
    $("#btn-last-frame").addEventListener("click", () => {
      if (!state.activeProject) return;
      stopPlayback();
      switchToFrame(state.activeProject.frames.length - 1);
    });
    $("#btn-prev-frame").addEventListener("click", () => {
      stopPlayback();
      if (stage.frameIndex > 0) switchToFrame(stage.frameIndex - 1);
    });
    $("#btn-next-frame").addEventListener("click", () => {
      if (!state.activeProject) return;
      stopPlayback();
      if (stage.frameIndex < state.activeProject.frames.length - 1) switchToFrame(stage.frameIndex + 1);
    });
    $("#btn-play-pause").addEventListener("click", togglePlayback);
    $("#btn-toggle-loop").addEventListener("click", (e) => {
      state.loopPlayback = !state.loopPlayback;
      e.currentTarget.classList.toggle("active", state.loopPlayback);
    });

    $("#btn-add-frame").addEventListener("click", () => addFrame(true));
    $("#btn-append-frame-end").addEventListener("click", () => addFrame(false));
    $("#btn-duplicate-frame").addEventListener("click", () => duplicateFrame(stage.frameIndex));
    $("#btn-delete-frame").addEventListener("click", () => deleteFrame(stage.frameIndex));

    $("#btn-copy-frame").addEventListener("click", () => {
      const frm = stage.getCurrentFrame();
      if (!frm) return;
      stage.commitFloatingSelection();
      state.copiedFrameCels = { ...(frm.cels || {}) };
      updateTimelineReadout();
      showToast("Quadro copiado!", "info", 1400);
    });

    $("#btn-paste-frame").addEventListener("click", async () => {
      const frm = stage.getCurrentFrame();
      if (!frm || !state.copiedFrameCels) return;
      frm.cels = { ...state.copiedFrameCels };
      await stage.loadFrame(stage.frameIndex);
      updateFrameThumbAt(stage.frameIndex);
      renderLayersList();
      scheduleSave();
      showToast("Conteúdo colado no quadro atual!", "success", 1500);
    });

    const changeFrameHold = (delta) => {
      const frm = stage.getCurrentFrame();
      if (!frm) return;
      frm.duration = ColorUtils.clamp((frm.duration || 1) + delta, 1, 30);
      renderFramesTimeline();
      scheduleSave();
    };
    $("#btn-frame-hold-dec").addEventListener("click", () => changeFrameHold(-1));
    $("#btn-frame-hold-inc").addEventListener("click", () => changeFrameHold(1));

    // Sincroniza rolagem horizontal entre quadros e áudio
    $("#frames-timeline-scroll").addEventListener("scroll", (e) => {
      const audioScroll = $("#audio-tracks-scroll");
      if (audioScroll && state.audioDrawerOpen) {
        audioScroll.scrollLeft = e.currentTarget.scrollLeft;
      }
    });

    // Áudio Timeline Controls
    $("#btn-toggle-audio-lane").addEventListener("click", () => {
      state.audioDrawerOpen = !state.audioDrawerOpen;
      $("#audio-timeline-drawer").classList.toggle("hidden", !state.audioDrawerOpen);
      $("#btn-toggle-audio-lane").classList.toggle("active", state.audioDrawerOpen);
      if (state.audioDrawerOpen) renderAudioTimeline();
    });
    $("#btn-import-audio").addEventListener("click", () => $("#input-import-audio").click());
    $("#btn-open-audio-studio").addEventListener("click", () => {
      $("#modal-audio-studio").classList.remove("hidden");
    });
    $("#btn-master-mute").addEventListener("click", () => {
      state.masterMuted = !state.masterMuted;
      $("#master-mute-icon").className = `fa-solid ${state.masterMuted ? "fa-volume-xmark" : "fa-volume-high"}`;
      $("#btn-master-mute span").textContent = state.masterMuted ? "Mutado" : "Som Ativo";
      if (state.masterMuted) audioEngine.stopAll();
    });

    $("#sel-audio-start-frame").addEventListener("change", (e) => {
      const clip = state.activeProject?.audioClips?.find((c) => c.id === state.selectedAudioClipId);
      if (!clip) return;
      clip.startFrame = Math.max(0, Math.round(Number(e.target.value) || 1) - 1);
      renderAudioTimeline();
      scheduleSave();
    });

    $("#sel-audio-volume").addEventListener("input", (e) => {
      const clip = state.activeProject?.audioClips?.find((c) => c.id === state.selectedAudioClipId);
      if (!clip) return;
      const pct = Number(e.target.value);
      clip.volume = pct / 100;
      $("#sel-audio-volume-val").textContent = `${pct}%`;
      scheduleSave();
    });

    $("#btn-sel-audio-mute").addEventListener("click", () => {
      const clip = state.activeProject?.audioClips?.find((c) => c.id === state.selectedAudioClipId);
      if (!clip) return;
      clip.muted = !clip.muted;
      renderAudioTimeline();
      scheduleSave();
    });

    $("#btn-sel-audio-delete").addEventListener("click", () => {
      const p = state.activeProject;
      if (!p || !state.selectedAudioClipId) return;
      p.audioClips = p.audioClips.filter((c) => c.id !== state.selectedAudioClipId);
      state.selectedAudioClipId = null;
      renderAudioTimeline();
      scheduleSave();
    });

    // Inputs Ocultos de Arquivos Locais
    $("#input-import-image").addEventListener("change", async (e) => {
      await handleImageFilesImport(e.target.files);
      e.target.value = "";
    });

    $("#input-import-bg-image").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || !state.activeProject) return;
      state.activeProject.config.bgImage = await StorageUtils.blobToDataURL(file);
      syncStudioHeaderAndBadges();
      await stage.renderBackground();
      renderFramesTimeline();
      scheduleSave();
      showToast("Imagem de cenário aplicada!", "success");
    });

    $("#input-import-audio").addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      for (const file of files) {
        try {
          const dataUrl = await StorageUtils.blobToDataURL(file);
          await addAudioClipToProject({
            name: file.name,
            dataUrl,
            mimeType: file.type || StorageUtils.extToMime(file.name),
            startFrame: stage.frameIndex
          });
          showToast(`Áudio "${file.name}" adicionado!`, "success");
        } catch (err) {
          showToast(`Erro ao carregar áudio: ${err.message}`, "error");
        }
      }
    });

    $("#input-import-project-file").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        const imported = await ProjectTransfer.importFromFile(file);
        await handleImportedProjects(imported);
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#input-import-project-folder").addEventListener("change", async (e) => {
      const files = e.target.files;
      if (!files || !files.length) return;
      try {
        const imported = await ProjectTransfer.importFromFileList(files);
        await handleImportedProjects(imported);
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        e.target.value = "";
      }
    });

    // Drag & Drop de Imagens/Áudios no Palco do Estúdio
    const stageVp = $("#stage-viewport");
    const stageDrop = $("#stage-drop-overlay");
    stageVp.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        stageDrop.classList.remove("hidden");
      }
    });
    stageDrop.addEventListener("dragleave", () => stageDrop.classList.add("hidden"));
    stageDrop.addEventListener("drop", async (e) => {
      e.preventDefault();
      stageDrop.classList.add("hidden");
      const files = Array.from(e.dataTransfer?.files || []);
      const imgs = files.filter((f) => f.type.startsWith("image/"));
      const auds = files.filter((f) => f.type.startsWith("audio/"));
      if (imgs.length) await handleImageFilesImport(imgs);
      for (const af of auds) {
        const dataUrl = await StorageUtils.blobToDataURL(af);
        await addAudioClipToProject({ name: af.name, dataUrl, mimeType: af.type, startFrame: stage.frameIndex });
      }
    });

    // Modal Novo Projeto / Config
    bindProjectConfigModalEvents();

    // Modal Exportar Animação
    bindExportModalEvents();

    // Modal Transferência (.json / Pasta)
    bindTransferModalEvents();

    // Modal Áudio Studio (Microfone / SFX)
    bindAudioStudioModalEvents();

    // Colar Imagem Externa ou Seleção (Ctrl+V)
    window.addEventListener("paste", async (e) => {
      if (!state.activeProject) return;
      if (e.target.matches("input, textarea, select")) return;

      const items = Array.from(e.clipboardData?.items || []);
      const imageItem = items.find((item) => item.type.startsWith("image/"));
      if (imageItem) {
        e.preventDefault();
        const blob = imageItem.getAsFile();
        if (blob) {
          const url = await StorageUtils.blobToDataURL(blob);
          await stage.importImageDataUrl(url);
          selectTool("select", false);
          showToast("Imagem colada no quadro!", "success");
        }
        return;
      }

      if (stage.pasteClipboard()) {
        selectTool("select", false);
      }
    });
  }

  /* =========================================================
     EVENTOS DO MODAL DE CONFIGURAÇÃO DO PROJETO
     ========================================================= */
  function bindProjectConfigModalEvents() {
    const syncWidthFromRatio = () => {
      if (!$("#cfg-lock-ratio").checked) return;
      const activeRatio = $("#cfg-aspect-pills .pill-btn.active")?.dataset.ratio;
      const ratioVal = ASPECT_RATIOS[activeRatio];
      if (!ratioVal) return;
      const w = Math.max(64, Number($("#cfg-width").value) || 1280);
      $("#cfg-height").value = Math.max(64, Math.min(4096, Math.round(w / ratioVal)));
    };

    const syncHeightFromRatio = () => {
      if (!$("#cfg-lock-ratio").checked) return;
      const activeRatio = $("#cfg-aspect-pills .pill-btn.active")?.dataset.ratio;
      const ratioVal = ASPECT_RATIOS[activeRatio];
      if (!ratioVal) return;
      const h = Math.max(64, Number($("#cfg-height").value) || 720);
      $("#cfg-width").value = Math.max(64, Math.min(4096, Math.round(h * ratioVal)));
    };

    $$("#cfg-aspect-pills .pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#cfg-aspect-pills .pill-btn").forEach((b) => b.classList.toggle("active", b === btn));
        const r = btn.dataset.ratio;
        if (ASPECT_RATIOS[r]) {
          $("#cfg-lock-ratio").checked = true;
          syncWidthFromRatio();
          $("#cfg-size-preset").value = "custom";
        }
        updateConfigPreview();
      });
    });

    $("#cfg-size-preset").addEventListener("change", (e) => {
      const val = e.target.value;
      if (val === "custom") {
        updateConfigPreview();
        return;
      }
      const [w, h] = val.split("x").map(Number);
      $("#cfg-width").value = w;
      $("#cfg-height").value = h;
      const r = PRESET_TO_RATIO[val] || "custom";
      $$("#cfg-aspect-pills .pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.ratio === r));
      updateConfigPreview();
    });

    $("#cfg-width").addEventListener("input", () => {
      syncWidthFromRatio();
      $("#cfg-size-preset").value = "custom";
      updateConfigPreview();
    });

    $("#cfg-height").addEventListener("input", () => {
      syncHeightFromRatio();
      $("#cfg-size-preset").value = "custom";
      updateConfigPreview();
    });

    $("#cfg-fps-slider").addEventListener("input", (e) => {
      $("#cfg-fps-input").value = e.target.value;
      $$("#cfg-fps-pills .pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.fps === e.target.value));
      updateConfigPreview();
    });

    $("#cfg-fps-input").addEventListener("input", (e) => {
      const v = ColorUtils.clamp(Number(e.target.value) || 12, 1, 60);
      $("#cfg-fps-slider").value = v;
      $$("#cfg-fps-pills .pill-btn").forEach((b) => b.classList.toggle("active", Number(b.dataset.fps) === v));
      updateConfigPreview();
    });

    $$("#cfg-fps-pills .pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("#cfg-fps-slider").value = btn.dataset.fps;
        $("#cfg-fps-input").value = btn.dataset.fps;
        $$("#cfg-fps-pills .pill-btn").forEach((b) => b.classList.toggle("active", b === btn));
        updateConfigPreview();
      });
    });

    $("#cfg-bg-color").addEventListener("input", (e) => {
      $("#cfg-bg-transparent").checked = false;
      $$("#cfg-bg-swatches .mini-swatch").forEach((sw) => {
        sw.classList.toggle("active", sw.dataset.bg.toLowerCase() === e.target.value.toLowerCase());
      });
      updateConfigPreview();
    });

    $$("#cfg-bg-swatches .mini-swatch").forEach((sw) => {
      sw.addEventListener("click", () => {
        $("#cfg-bg-color").value = sw.dataset.bg;
        $("#cfg-bg-transparent").checked = false;
        $$("#cfg-bg-swatches .mini-swatch").forEach((b) => b.classList.toggle("active", b === sw));
        updateConfigPreview();
      });
    });

    $("#cfg-bg-transparent").addEventListener("change", updateConfigPreview);

    $("#form-project-config").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("#cfg-project-name").value.trim() || "Minha Animação";
      const width = Math.max(64, Math.min(4096, Math.round(Number($("#cfg-width").value) || 1280)));
      const height = Math.max(64, Math.min(4096, Math.round(Number($("#cfg-height").value) || 720)));
      const aspectRatio = $("#cfg-aspect-pills .pill-btn.active")?.dataset.ratio || "custom";
      const lockRatio = $("#cfg-lock-ratio").checked;
      const fps = Math.max(1, Math.min(60, Math.round(Number($("#cfg-fps-input").value) || 12)));
      const bgColor = $("#cfg-bg-color").value || "#ffffff";
      const bgTransparent = $("#cfg-bg-transparent").checked;

      $("#modal-project-config").classList.add("hidden");

      if (state.configMode === "create") {
        const proj = ProjectSchema.createBlank({
          name,
          width,
          height,
          aspectRatio,
          lockRatio,
          fps,
          bgColor,
          bgTransparent
        });
        await ProjectDB.saveProject(proj);
        await openProjectInStudio(proj);
        showToast("Projeto criado!", "success");
      } else {
        const resizeMode = $("#cfg-resize-mode").value || "crop";
        const isCurrentlyOpen = state.activeProject && state.activeProject.id === state.configTargetProjectId;

        if (isCurrentlyOpen) {
          const p = state.activeProject;
          p.name = name;
          p.config.aspectRatio = aspectRatio;
          p.config.lockRatio = lockRatio;
          p.config.fps = fps;
          p.config.bgColor = bgColor;
          p.config.bgTransparent = bgTransparent;
          await stage.resizeProjectCanvas(width, height, resizeMode);
          syncStudioHeaderAndBadges();
          renderFramesTimeline();
          await renderAudioTimeline();
          fitStageToViewport();
          await flushSave();
          showToast("Configurações do projeto atualizadas!", "success");
        } else if (state.configTargetProjectId) {
          const p = await ProjectDB.getProject(state.configTargetProjectId);
          if (p) {
            const oldW = p.config.width;
            const oldH = p.config.height;
            p.name = name;
            p.config.aspectRatio = aspectRatio;
            p.config.lockRatio = lockRatio;
            p.config.fps = fps;
            p.config.bgColor = bgColor;
            p.config.bgTransparent = bgTransparent;
            if (oldW !== width || oldH !== height) {
              for (const frm of p.frames) {
                for (const [lid, url] of Object.entries(frm.cels || {})) {
                  frm.cels[lid] = await CanvasUtils.resizeDataURL(url, oldW, oldH, width, height, resizeMode);
                }
              }
              p.config.width = width;
              p.config.height = height;
            }
            await ProjectDB.saveProject(p);
            await refreshProjectsGallery();
            showToast("Projeto atualizado!", "success");
          }
        }
      }
    });
  }

  /* =========================================================
     EVENTOS DO MODAL DE EXPORTAÇÃO DA ANIMAÇÃO
     ========================================================= */
  function bindExportModalEvents() {
    $$(".format-card[data-export-format]").forEach((card) => {
      card.addEventListener("click", () => selectExportFormat(card.dataset.exportFormat));
    });
    $("#exp-scale").addEventListener("change", syncExportResolvedDims);

    $("#btn-start-export").addEventListener("click", async () => {
      const p = state.activeProject;
      if (!p || state.isExporting) return;

      state.isExporting = true;
      const btn = $("#btn-start-export");
      btn.disabled = true;
      $("#exp-progress-wrap").classList.remove("hidden");

      const opts = {
        filename: $("#exp-filename").value.trim() || p.name,
        scale: Number($("#exp-scale").value) || 1,
        startFrame: Number($("#exp-range-start").value) || 1,
        endFrame: Number($("#exp-range-end").value) || p.frames.length,
        mimeType: $("#exp-video-mime").value,
        includeAudio: $("#exp-include-audio").checked,
        loop: $("#exp-gif-loop").checked,
        transparentBg: $("#exp-transparent-bg").checked,
        columns: Number($("#exp-sheet-cols").value) || 4
      };

      const onProgress = (ratio, msg) => {
        $("#exp-progress-bar").style.width = `${Math.round(ColorUtils.clamp(ratio, 0, 1) * 100)}%`;
        $("#exp-progress-label").textContent = msg || "";
      };

      try {
        let outName = "";
        if (state.exportFormat === "video") {
          outName = await ExportEngine.exportVideo(p, opts, onProgress);
        } else if (state.exportFormat === "gif") {
          outName = await ExportEngine.exportGIF(p, opts, onProgress);
        } else if (state.exportFormat === "png-zip") {
          outName = await ExportEngine.exportPNGSequenceZip(p, opts, onProgress);
        } else if (state.exportFormat === "spritesheet") {
          outName = await ExportEngine.exportSpriteSheet(p, opts, onProgress);
        }
        showToast(`Arquivo exportado: ${outName}`, "success");
      } catch (err) {
        showToast(err.message || "Falha ao exportar animação.", "error");
      } finally {
        state.isExporting = false;
        btn.disabled = false;
      }
    });
  }

  /* =========================================================
     EVENTOS DO MODAL DE EXPORTAR / IMPORTAR (.JSON OU PASTA)
     ========================================================= */
  function bindTransferModalEvents() {
    $("#btn-do-export-json").addEventListener("click", () => {
      const proj = state.transferProjectTarget || state.activeProject;
      if (!proj) return;
      const filename = ProjectTransfer.exportProjectAsJSON(proj);
      showToast(`Projeto exportado em JSON: ${filename}`, "success");
    });

    $("#btn-do-export-zip").addEventListener("click", async () => {
      const proj = state.transferProjectTarget || state.activeProject;
      if (!proj) return;
      try {
        const includeComposites = $("#exp-folder-include-composites").checked;
        const filename = await ProjectTransfer.exportProjectAsZip(proj, { includeComposites });
        showToast(`Pasta compactada exportada: ${filename}`, "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#btn-do-export-folder").addEventListener("click", async () => {
      const proj = state.transferProjectTarget || state.activeProject;
      if (!proj) return;
      const includeComposites = $("#exp-folder-include-composites").checked;

      try {
        const res = await ProjectTransfer.exportProjectToNativeFolder(proj, { includeComposites });
        if (!res.cancelled) {
          showToast(`Pasta "${res.folderName}" gravada no diretório escolhido!`, "success");
        }
      } catch (err) {
        // Fallback automático para .zip caso o navegador/file:// bloqueie showDirectoryPicker
        const filename = await ProjectTransfer.exportProjectAsZip(proj, { includeComposites });
        showToast(`Pasta direta indisponível neste modo; exportada como ${filename}.`, "info", 4200);
      }
    });

    $("#btn-do-import-file").addEventListener("click", () => {
      $("#input-import-project-file").click();
    });

    $("#btn-do-import-folder").addEventListener("click", async () => {
      if (ProjectTransfer.hasNativeDirectorySupport() && window.location.protocol !== "file:") {
        try {
          const imported = await ProjectTransfer.importFromNativeDirectory();
          if (imported) await handleImportedProjects(imported);
          return;
        } catch (_) {
          // Segue para fallback webkitdirectory
        }
      }
      $("#input-import-project-folder").click();
    });
  }

  /* =========================================================
     EVENTOS DO ESTÚDIO DE ÁUDIO (MICROFONE + SFX)
     ========================================================= */
  function stopMicPreviewAndRecording() {
    clearInterval(state.micTimerId);
    state.micStopMeter?.();
    state.micStopMeter = null;
    if (audioEngine._micRecorder && audioEngine._micRecorder.state !== "inactive") {
      audioEngine.stopMicRecording().catch(() => {});
    }
    $("#btn-mic-record").classList.remove("hidden");
    $("#btn-mic-stop").classList.add("hidden");
    $("#mic-countdown-badge").classList.add("hidden");
  }

  function bindAudioStudioModalEvents() {
    $$(".tab-btn[data-audio-tab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.audioTab;
        $$(".tab-btn[data-audio-tab]").forEach((t) => t.classList.toggle("active", t === tab));
        $("#audio-tab-mic").classList.toggle("hidden", target !== "mic");
        $("#audio-tab-sfx").classList.toggle("hidden", target !== "sfx");
      });
    });

    const drawMicMeter = (freqArray) => {
      const c = $("#mic-level-canvas");
      const ctx = c.getContext("2d");
      ctx.clearRect(0, 0, c.width, c.height);
      const barCount = 36;
      const step = Math.max(1, Math.floor(freqArray.length / barCount));
      const bw = c.width / barCount;
      for (let i = 0; i < barCount; i++) {
        const val = freqArray[i * step] / 255;
        const bh = Math.max(4, val * (c.height - 10));
        ctx.fillStyle = val > 0.75 ? "#ef4444" : "#38bdf8";
        ctx.fillRect(i * bw + 2, c.height - bh, bw - 4, bh);
      }
    };

    $("#btn-mic-record").addEventListener("click", async () => {
      state.micLastRecording = null;
      $("#btn-mic-preview").classList.add("hidden");
      $("#btn-mic-insert").classList.add("hidden");

      const doStart = async () => {
        try {
          $("#btn-mic-record").classList.add("hidden");
          $("#btn-mic-stop").classList.remove("hidden");
          state.micStopMeter = await audioEngine.startMicRecording(drawMicMeter);
          state.micStartMs = performance.now();
          state.micTimerId = setInterval(() => {
            const sec = (performance.now() - state.micStartMs) / 1000;
            $("#mic-timer").textContent = formatTimecode(sec).slice(0, 7);
          }, 80);
        } catch (err) {
          stopMicPreviewAndRecording();
          showToast(err.message || "Não foi possível acessar o microfone.", "error");
        }
      };

      if ($("#mic-countdown-toggle").checked) {
        const badge = $("#mic-countdown-badge");
        badge.classList.remove("hidden");
        for (let n = 3; n >= 1; n--) {
          badge.textContent = String(n);
          await new Promise((r) => setTimeout(r, 850));
          if ($("#modal-audio-studio").classList.contains("hidden")) {
            badge.classList.add("hidden");
            return;
          }
        }
        badge.classList.add("hidden");
      }

      await doStart();
    });

    $("#btn-mic-stop").addEventListener("click", async () => {
      clearInterval(state.micTimerId);
      state.micStopMeter?.();
      state.micStopMeter = null;
      $("#btn-mic-stop").classList.add("hidden");
      $("#btn-mic-record").classList.remove("hidden");

      try {
        state.micLastRecording = await audioEngine.stopMicRecording();
        $("#btn-mic-preview").classList.remove("hidden");
        $("#btn-mic-insert").classList.remove("hidden");
        $("#mic-status-hint").textContent = `Gravação pronta (${state.micLastRecording.durationSec.toFixed(1)}s).`;
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("#btn-mic-preview").addEventListener("click", () => {
      if (!state.micLastRecording?.dataUrl) return;
      const aud = new Audio(state.micLastRecording.dataUrl);
      aud.play().catch(() => {});
    });

    $("#btn-mic-insert").addEventListener("click", async () => {
      if (!state.micLastRecording) return;
      await addAudioClipToProject({
        name: `Gravação_${new Date().toLocaleTimeString("pt-BR").replace(/:/g, "-")}`,
        dataUrl: state.micLastRecording.dataUrl,
        mimeType: state.micLastRecording.mimeType,
        durationSec: state.micLastRecording.durationSec,
        startFrame: stage.frameIndex
      });
      $("#modal-audio-studio").classList.add("hidden");
      showToast("Gravação adicionada à timeline!", "success");
    });

    // Botões de SFX sintetizados
    $$(".sfx-item").forEach((row) => {
      const preset = row.dataset.sfx;
      const title = $(".sfx-info strong", row).textContent;

      $(".btn-sfx-play", row).addEventListener("click", async () => {
        const sfx = await audioEngine.generateSfxDataURL(preset);
        const aud = new Audio(sfx.dataUrl);
        aud.play().catch(() => {});
      });

      $(".btn-sfx-add", row).addEventListener("click", async () => {
        const sfx = await audioEngine.generateSfxDataURL(preset);
        await addAudioClipToProject({
          name: `${title}.wav`,
          dataUrl: sfx.dataUrl,
          mimeType: sfx.mimeType,
          durationSec: sfx.durationSec,
          startFrame: stage.frameIndex
        });
        $("#modal-audio-studio").classList.add("hidden");
        showToast(`Efeito "${title}" inserido no quadro ${stage.frameIndex + 1}!`, "success");
      });
    });
  }

  /* =========================================================
     ATALHOS DE TECLADO GLOBAIS
     ========================================================= */
  function bindKeyboardShortcuts() {
    window.addEventListener("keydown", async (e) => {
      if (e.key === "Escape") {
        closeAllPopovers();
        $$(".modal-backdrop:not(.hidden)").forEach((m) => {
          if (m.id === "modal-audio-studio") stopMicPreviewAndRecording();
          m.classList.add("hidden");
        });
        $("#context-menu").classList.add("hidden");
        return;
      }

      if (!state.activeProject) return;
      if (e.target.matches("input, textarea, select")) return;
      if ($$(".modal-backdrop:not(.hidden)").length > 0) return;

      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (ctrl && key === "z") {
        e.preventDefault();
        if (e.shiftKey) await stage.redo();
        else await stage.undo();
        return;
      }
      if (ctrl && key === "y") {
        e.preventDefault();
        await stage.redo();
        return;
      }
      if (ctrl && key === "s") {
        e.preventDefault();
        await flushSave();
        showToast("Projeto salvo!", "success", 1400);
        return;
      }
      if (ctrl && key === "0") {
        e.preventDefault();
        fitStageToViewport();
        return;
      }
      if (ctrl && key === "a") {
        e.preventDefault();
        selectTool("select", false);
        stage.selectAll();
        return;
      }
      if (ctrl && key === "c") {
        if (stage.copyFloating()) {
          e.preventDefault();
          showToast("Seleção copiada.", "info", 1200);
        }
        return;
      }
      if (ctrl && key === "x") {
        if (stage.cutFloating()) {
          e.preventDefault();
          showToast("Seleção recortada.", "info", 1200);
        }
        return;
      }
      if (ctrl && key === "d") {
        e.preventDefault();
        await duplicateFrame(stage.frameIndex);
        return;
      }
      if (ctrl && key === "i") {
        e.preventDefault();
        $("#input-import-image").click();
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) {
          state.spacePressed = true;
          state._spaceDownTime = performance.now();
          updateStageCursorAndHint();
        }
        return;
      }

      if (e.key === "Enter" && stage.hasFloatingSelection()) {
        e.preventDefault();
        stage.commitFloatingSelection();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && stage.hasFloatingSelection()) {
        e.preventDefault();
        stage.deleteFloating();
        return;
      }

      if (key === "b") selectTool("brush", false);
      else if (key === "e") selectTool("eraser", false);
      else if (key === "g") selectTool("fill", false);
      else if (key === "l") selectTool("select", false);
      else if (key === "u") selectTool("shape", false);
      else if (key === "t") selectTool("text", false);
      else if (key === "i") selectTool("eyedropper", false);
      else if (key === "o") $("#btn-toggle-onion").click();
      else if (key === "n") await addFrame(true);
      else if (e.key === "ArrowLeft" || key === ",") {
        stopPlayback();
        if (stage.frameIndex > 0) await switchToFrame(stage.frameIndex - 1);
      } else if (e.key === "ArrowRight" || key === ".") {
        stopPlayback();
        if (stage.frameIndex < state.activeProject.frames.length - 1) await switchToFrame(stage.frameIndex + 1);
      } else if (e.key === "[") {
        const next = Math.max(1, Number($("#quick-size-slider").value) - 4);
        $("#quick-size-slider").value = next;
        $("#quick-size-slider").dispatchEvent(new Event("input"));
      } else if (e.key === "]") {
        const next = Math.min(150, Number($("#quick-size-slider").value) + 4);
        $("#quick-size-slider").value = next;
        $("#quick-size-slider").dispatchEvent(new Event("input"));
      }
    });

    window.addEventListener("keyup", (e) => {
      if (e.code === "Space" && state.spacePressed) {
        state.spacePressed = false;
        const heldMs = performance.now() - (state._spaceDownTime || 0);
        updateStageCursorAndHint();
        if (heldMs < 240 && state.activeProject && !e.target.matches("input, textarea, select")) {
          togglePlayback();
        }
      }
    });
  }

  /* =========================================================
     INICIALIZAÇÃO DA APLICAÇÃO
     ========================================================= */
  async function initApp() {
    const prefs = PrefsStore.load();
    applyTheme(prefs.theme);
    state.stylusOnly = Boolean(prefs.stylusOnly);
    $("#btn-toggle-stylus-only").classList.toggle("active", state.stylusOnly);

    if (prefs.inspectorOpen === false) {
      $("#inspector-panel").classList.add("collapsed");
      $("#btn-toggle-inspector").classList.remove("active");
    }

    stage.attachCanvases({
      bg: $("#canvas-bg"),
      onionPrev: $("#canvas-onion-prev"),
      onionNext: $("#canvas-onion-next"),
      composite: $("#canvas-layers-composite"),
      stroke: $("#canvas-active-stroke"),
      overlay: $("#canvas-overlay")
    });

    setActiveColor(prefs.recentColors?.[0] || "#2563EB");

    bindAllEvents();
    bindStagePointerEvents();
    bindTransformBoxEvents();
    bindKeyboardShortcuts();

    await ProjectDB.init();
    await refreshProjectsGallery();
  }

  document.addEventListener("DOMContentLoaded", initApp);
})(window);