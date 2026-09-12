/**
 * Liquid Glass Alpha Channel Converter
 * Converts images based on pixel darkness:
 * Black = 100% transparent (alpha = 0)
 * White = 100% opaque (alpha = 255)
 */

document.addEventListener('DOMContentLoaded', () => {
  // Elements
  const fileInput = document.getElementById('fileInput');
  const dropZone = document.getElementById('dropZone');
  const stageContainer = document.getElementById('stageContainer');
  const canvasViewport = document.getElementById('canvasViewport');
  const canvasWrapper = document.getElementById('canvasWrapper');
  const resultCanvas = document.getElementById('resultCanvas');
  const originalCanvas = document.getElementById('originalCanvas');
  const splitLayer = document.getElementById('splitLayer');
  const splitDivider = document.getElementById('splitDivider');
  const loadSampleBtn = document.getElementById('loadSampleBtn');
  const copyPngBtn = document.getElementById('copyPngBtn');
  const downloadPngBtn = document.getElementById('downloadPngBtn');
  const resetSettingsBtn = document.getElementById('resetSettingsBtn');
  const toast = document.getElementById('toast');
  const imageMetaBadge = document.getElementById('imageMetaBadge');
  const metaDimensions = document.getElementById('metaDimensions');
  const metaFileName = document.getElementById('metaFileName');

  // Sliders & controls
  const blackPointSlider = document.getElementById('blackPoint');
  const blackPointVal = document.getElementById('blackPointVal');
  const whitePointSlider = document.getElementById('whitePoint');
  const whitePointVal = document.getElementById('whitePointVal');
  const gammaSlider = document.getElementById('gamma');
  const gammaVal = document.getElementById('gammaVal');
  const maxOpacitySlider = document.getElementById('maxOpacity');
  const maxOpacityVal = document.getElementById('maxOpacityVal');
  const invertAlphaCheck = document.getElementById('invertAlpha');
  const keepOriginalAlphaCheck = document.getElementById('keepOriginalAlpha');
  const customColorPicker = document.getElementById('customColorPicker');

  // View & background controls
  const tabButtons = document.querySelectorAll('.tab-btn');
  const bgPills = document.querySelectorAll('.bg-pill');
  const customBgInput = document.getElementById('customBgInput');
  const customBgPill = document.getElementById('customBgPill');
  const clearCustomBgBtn = document.getElementById('clearCustomBgBtn');
  const zoomInBtn = document.getElementById('zoomInBtn');
  const zoomOutBtn = document.getElementById('zoomOutBtn');
  const zoomResetBtn = document.getElementById('zoomResetBtn');
  const zoomLevelDisplay = document.getElementById('zoomLevel');
  const presetChips = document.querySelectorAll('.preset-chip');

  // State
  let activeImage = null; // Image or OffscreenCanvas
  let activeFileName = '';
  let currentViewMode = 'split'; // 'split', 'result', 'original'
  let splitPosition = 0.5; // 0..1
  let isDraggingSplit = false;
  let selectedBg = 'checker-dark';
  let customBgDataUrl = null;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let isPanning = false;
  let panStartX = 0;
  let panStartY = 0;

  // Settings
  const settings = {
    colorMode: 'white', // 'white', 'grayscale', 'original', 'custom'
    customColor: '#a5b4fc',
    blackPoint: 100,
    whitePoint: 255,
    gamma: 3.0,
    maxOpacity: 100,
    invertAlpha: false,
    keepOriginalAlpha: true
  };

  // --- IndexedDB & Cache Storage ---
  const DB_NAME = 'LumaGlassDB';
  const DB_VERSION = 1;
  const STORE_NAME = 'app_cache';

  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function cacheSet(key, value) {
    try {
      const db = await openDB();
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      return new Promise(resolve => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (e) {
      try {
        localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
      } catch (err) {
        console.warn('Storage fallback error', err);
      }
    }
  }

  async function cacheGet(key) {
    try {
      const db = await openDB();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      return new Promise(resolve => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      });
    } catch (e) {
      try {
        const item = localStorage.getItem(key);
        if (!item) return null;
        try { return JSON.parse(item); } catch { return item; }
      } catch {
        return null;
      }
    }
  }

  async function cacheDelete(key) {
    try {
      const db = await openDB();
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
    } catch {
      localStorage.removeItem(key);
    }
  }

  let saveDebounceTimer = null;
  function scheduleSaveSettings() {
    if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(() => {
      saveSettingsNow();
    }, 150);
  }

  function saveSettingsNow() {
    const data = {
      settings: { ...settings },
      currentViewMode,
      splitPosition,
      selectedBg
    };
    cacheSet('lumaglass_user_settings', data);
  }

  async function saveCustomBg(dataUrl) {
    customBgDataUrl = dataUrl;
    if (dataUrl) {
      await cacheSet('lumaglass_custom_bg', dataUrl);
    } else {
      await cacheDelete('lumaglass_custom_bg');
    }
    saveSettingsNow();
  }

  // Toast helper
  let toastTimer = null;
  function showToast(message) {
    if (toastTimer) clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add('show');
    toastTimer = setTimeout(() => {
      toast.classList.remove('show');
    }, 2800);
  }

  // Color hex to RGB
  function hexToRgb(hex) {
    let clean = hex.replace('#', '');
    if (clean.length === 3) {
      clean = clean.split('').map(c => c + c).join('');
    }
    const num = parseInt(clean, 16);
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255
    };
  }

  // --- Core Algorithm: Convert Luminosity to Alpha ---
  function processImageData(srcImageData) {
    const { width, height, data } = srcImageData;
    const output = new ImageData(width, height);
    const dst = output.data;

    const bp = settings.blackPoint;
    const wp = settings.whitePoint;
    const range = Math.max(1, wp - bp);
    const gamma = settings.gamma;
    const invert = settings.invertAlpha;
    const keepOrig = settings.keepOriginalAlpha;
    const maxOp = settings.maxOpacity / 100;
    const mode = settings.colorMode;
    const customRgb = hexToRgb(settings.customColor);

    const len = data.length;

    for (let i = 0; i < len; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];

      // ITU-R BT.601 perceptual luma
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;

      // Range remap with black/white points
      let norm = 0;
      if (luma <= bp) {
        norm = 0;
      } else if (luma >= wp) {
        norm = 1;
      } else {
        norm = (luma - bp) / range;
      }

      // Gamma correction
      if (gamma !== 1.0 && norm > 0) {
        norm = Math.pow(norm, gamma);
      }

      // Invert if selected
      if (invert) {
        norm = 1.0 - norm;
      }

      // Base calculated alpha (0..255)
      let calculatedAlpha = Math.round(norm * 255 * maxOp);

      // Multiply by source alpha if configured
      if (keepOrig) {
        calculatedAlpha = Math.round((calculatedAlpha * a) / 255);
      }

      // Output RGB based on chosen mode
      if (mode === 'white') {
        dst[i] = 255;
        dst[i + 1] = 255;
        dst[i + 2] = 255;
      } else if (mode === 'grayscale') {
        const grayVal = Math.round(luma);
        dst[i] = grayVal;
        dst[i + 1] = grayVal;
        dst[i + 2] = grayVal;
      } else if (mode === 'original') {
        dst[i] = r;
        dst[i + 1] = g;
        dst[i + 2] = b;
      } else if (mode === 'custom') {
        dst[i] = customRgb.r;
        dst[i + 1] = customRgb.g;
        dst[i + 2] = customRgb.b;
      }

      dst[i + 3] = calculatedAlpha;
    }

    return output;
  }

  // Render active item onto canvases
  function renderActiveImage() {
    if (!activeImage) return;

    const w = activeImage.naturalWidth || activeImage.width;
    const h = activeImage.naturalHeight || activeImage.height;

    // Set pixel buffer dimensions
    originalCanvas.width = w;
    originalCanvas.height = h;
    resultCanvas.width = w;
    resultCanvas.height = h;

    // Set matching CSS dimensions to guarantee pixel alignment
    originalCanvas.style.width = `${w}px`;
    originalCanvas.style.height = `${h}px`;
    resultCanvas.style.width = `${w}px`;
    resultCanvas.style.height = `${h}px`;

    const origCtx = originalCanvas.getContext('2d');
    const resCtx = resultCanvas.getContext('2d');

    // Draw original
    origCtx.clearRect(0, 0, w, h);
    origCtx.drawImage(activeImage, 0, 0, w, h);

    // Extract pixels and transform
    const origData = origCtx.getImageData(0, 0, w, h);
    const processedData = processImageData(origData);

    // Draw result
    resCtx.clearRect(0, 0, w, h);
    resCtx.putImageData(processedData, 0, 0);

    // Update Split View
    updateViewLayout();

    // Update meta
    if (activeFileName) {
      metaDimensions.textContent = `${w} × ${h} px`;
      metaFileName.textContent = activeFileName;
      imageMetaBadge.style.display = 'flex';
    }
  }

  // Update Split layout and view mode
  function updateViewLayout() {
    if (!activeImage) return;

    const w = activeImage.naturalWidth || activeImage.width;
    const h = activeImage.naturalHeight || activeImage.height;

    canvasWrapper.style.width = `${w}px`;
    canvasWrapper.style.height = `${h}px`;

    if (currentViewMode === 'split') {
      splitLayer.style.display = 'block';
      splitDivider.style.display = 'flex';
      const pct = Math.max(0, Math.min(1, splitPosition)) * 100;
      splitLayer.style.width = `${pct}%`;
      splitDivider.style.left = `${pct}%`;
    } else if (currentViewMode === 'result') {
      splitLayer.style.display = 'none';
      splitDivider.style.display = 'none';
    } else if (currentViewMode === 'original') {
      splitLayer.style.display = 'block';
      splitLayer.style.width = '100%';
      splitDivider.style.display = 'none';
    }

    applyTransform();
  }

  function applyTransform() {
    canvasWrapper.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    zoomLevelDisplay.textContent = `${Math.round(zoom * 100)}%`;
  }

  // Reset zoom & pan to fit stage nicely
  function fitToStage() {
    if (!activeImage) return;
    const stageW = canvasViewport.clientWidth - 48;
    const stageH = canvasViewport.clientHeight - 48;
    if (stageW <= 0 || stageH <= 0) return;
    const imgW = activeImage.naturalWidth || activeImage.width;
    const imgH = activeImage.naturalHeight || activeImage.height;

    const scaleX = stageW / imgW;
    const scaleY = stageH / imgH;
    let initialZoom = Math.min(scaleX, scaleY);
    if (initialZoom > 1) {
      initialZoom = 1; // Don't upscale smaller images by default
    }
    if (initialZoom <= 0) initialZoom = 1;

    zoom = Math.max(0.05, Math.min(10, initialZoom));
    panX = 0;
    panY = 0;
    applyTransform();
  }

  // --- Single Image Loading ---
  function loadImage(img, fileName) {
    activeImage = img;
    activeFileName = fileName || 'image.png';

    dropZone.style.display = 'none';
    canvasWrapper.style.display = 'inline-block';

    renderActiveImage();
    fitToStage();
    showToast(`Загружено: ${activeFileName}`);
  }

  function loadFile(file) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast(`Файл ${file.name} не является изображением`);
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        loadImage(img, file.name);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  // --- Split View Dragging ---
  function onSplitMove(clientX) {
    const rect = canvasWrapper.getBoundingClientRect();
    if (rect.width <= 0) return;
    const x = clientX - rect.left;
    let pct = x / rect.width;
    pct = Math.max(0.01, Math.min(0.99, pct));
    splitPosition = pct;
    splitLayer.style.width = `${pct * 100}%`;
    splitDivider.style.left = `${pct * 100}%`;
  }

  splitDivider.addEventListener('mousedown', (e) => {
    isDraggingSplit = true;
    e.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (isDraggingSplit) {
      onSplitMove(e.clientX);
    } else if (isPanning) {
      panX += e.clientX - panStartX;
      panY += e.clientY - panStartY;
      panStartX = e.clientX;
      panStartY = e.clientY;
      applyTransform();
    }
  });

  window.addEventListener('mouseup', () => {
    isDraggingSplit = false;
    isPanning = false;
  });

  // Pan stage on drag
  canvasViewport.addEventListener('mousedown', (e) => {
    if (e.target === splitDivider || splitDivider.contains(e.target)) return;
    isPanning = true;
    panStartX = e.clientX;
    panStartY = e.clientY;
  });

  // Zoom on wheel
  canvasViewport.addEventListener('wheel', (e) => {
    if (!activeImage) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    const newZoom = Math.min(10, Math.max(0.1, zoom * factor));
    zoom = newZoom;
    applyTransform();
  }, { passive: false });

  // Zoom button handlers
  zoomInBtn.addEventListener('click', () => {
    zoom = Math.min(10, zoom * 1.25);
    applyTransform();
  });

  zoomOutBtn.addEventListener('click', () => {
    zoom = Math.max(0.1, zoom / 1.25);
    applyTransform();
  });

  zoomResetBtn.addEventListener('click', () => {
    fitToStage();
  });

  // --- Mode & Background Handlers ---
  function applyBackground(bgType) {
    selectedBg = bgType;
    document.querySelectorAll('.bg-pill').forEach(p => p.classList.remove('active'));

    if (bgType === 'custom' && customBgDataUrl) {
      stageContainer.className = 'stage-container bg-custom';
      stageContainer.style.backgroundImage = `url(${customBgDataUrl})`;
      if (customBgPill) {
        customBgPill.classList.add('active');
        customBgPill.style.display = 'block';
        customBgPill.style.backgroundImage = `url(${customBgDataUrl})`;
      }
      if (clearCustomBgBtn) clearCustomBgBtn.style.display = 'flex';
    } else {
      stageContainer.style.backgroundImage = '';
      stageContainer.className = `stage-container bg-${bgType}`;
      const activePill = document.querySelector(`.bg-pill[data-bg="${bgType}"]`);
      if (activePill) activePill.classList.add('active');
    }

    scheduleSaveSettings();
  }

  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      tabButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentViewMode = btn.dataset.view;
      updateViewLayout();
      scheduleSaveSettings();
    });
  });

  bgPills.forEach(pill => {
    if (pill.dataset.bg === 'custom') return;
    pill.addEventListener('click', () => {
      applyBackground(pill.dataset.bg);
    });
  });

  if (customBgInput) {
    customBgInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        showToast('Выберите файл изображения для фона');
        return;
      }

      const reader = new FileReader();
      reader.onload = async (ev) => {
        const dataUrl = ev.target.result;
        customBgDataUrl = dataUrl;
        if (customBgPill) {
          customBgPill.style.display = 'block';
          customBgPill.style.backgroundImage = `url(${dataUrl})`;
        }
        if (clearCustomBgBtn) clearCustomBgBtn.style.display = 'flex';
        applyBackground('custom');
        await saveCustomBg(dataUrl);
        showToast('Пользовательский фон сохранён и применён');
      };
      reader.readAsDataURL(file);
      customBgInput.value = '';
    });
  }

  if (clearCustomBgBtn) {
    clearCustomBgBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      customBgDataUrl = null;
      if (customBgPill) customBgPill.style.display = 'none';
      clearCustomBgBtn.style.display = 'none';
      await saveCustomBg(null);
      applyBackground('glass');
      showToast('Пользовательский фон удалён');
    });
  }

  if (customBgPill) {
    customBgPill.addEventListener('click', () => {
      if (customBgDataUrl) {
        applyBackground('custom');
      }
    });
  }

  // --- Settings Listeners ---
  // Color mode radios
  const modeRadios = document.querySelectorAll('input[name="colorMode"]');
  modeRadios.forEach(radio => {
    radio.addEventListener('change', (e) => {
      settings.colorMode = e.target.value;
      document.querySelectorAll('.mode-tile').forEach(t => t.classList.remove('active'));
      e.target.closest('.mode-tile').classList.add('active');
      renderActiveImage();
      scheduleSaveSettings();
    });
  });

  customColorPicker.addEventListener('input', (e) => {
    settings.customColor = e.target.value;
    const customRadio = document.querySelector('input[value="custom"]');
    if (!customRadio.checked) {
      customRadio.checked = true;
      settings.colorMode = 'custom';
      document.querySelectorAll('.mode-tile').forEach(t => t.classList.remove('active'));
      customRadio.closest('.mode-tile').classList.add('active');
    }
    renderActiveImage();
    scheduleSaveSettings();
  });

  // Sliders
  blackPointSlider.addEventListener('input', (e) => {
    settings.blackPoint = parseInt(e.target.value, 10);
    blackPointVal.textContent = settings.blackPoint;
    renderActiveImage();
    scheduleSaveSettings();
  });

  whitePointSlider.addEventListener('input', (e) => {
    settings.whitePoint = parseInt(e.target.value, 10);
    whitePointVal.textContent = settings.whitePoint;
    renderActiveImage();
    scheduleSaveSettings();
  });

  gammaSlider.addEventListener('input', (e) => {
    settings.gamma = parseFloat(e.target.value);
    gammaVal.textContent = settings.gamma.toFixed(2);
    renderActiveImage();
    scheduleSaveSettings();
  });

  maxOpacitySlider.addEventListener('input', (e) => {
    settings.maxOpacity = parseInt(e.target.value, 10);
    maxOpacityVal.textContent = `${settings.maxOpacity}%`;
    renderActiveImage();
    scheduleSaveSettings();
  });

  // Toggles
  invertAlphaCheck.addEventListener('change', (e) => {
    settings.invertAlpha = e.target.checked;
    renderActiveImage();
    scheduleSaveSettings();
  });

  keepOriginalAlphaCheck.addEventListener('change', (e) => {
    settings.keepOriginalAlpha = e.target.checked;
    renderActiveImage();
    scheduleSaveSettings();
  });

  // Presets
  const presets = {
    'liquid-glass': {
      mode: 'white',
      blackPoint: 5,
      whitePoint: 250,
      gamma: 1.1,
      maxOpacity: 100,
      invert: false
    },
    'crisp-icon': {
      mode: 'white',
      blackPoint: 15,
      whitePoint: 235,
      gamma: 0.85,
      maxOpacity: 100,
      invert: false
    },
    'pure-luma': {
      mode: 'grayscale',
      blackPoint: 0,
      whitePoint: 255,
      gamma: 1.0,
      maxOpacity: 100,
      invert: false
    },
    'high-contrast': {
      mode: 'white',
      blackPoint: 25,
      whitePoint: 220,
      gamma: 0.7,
      maxOpacity: 100,
      invert: false
    }
  };

  presetChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const p = presets[chip.dataset.preset];
      if (!p) return;

      presetChips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');

      applyPreset(p);
    });
  });

  function applyPreset(p) {
    settings.colorMode = p.mode;
    settings.blackPoint = p.blackPoint;
    settings.whitePoint = p.whitePoint;
    settings.gamma = p.gamma;
    settings.maxOpacity = p.maxOpacity;
    settings.invertAlpha = p.invert;

    // Update UI controls
    blackPointSlider.value = p.blackPoint;
    blackPointVal.textContent = p.blackPoint;
    whitePointSlider.value = p.whitePoint;
    whitePointVal.textContent = p.whitePoint;
    gammaSlider.value = p.gamma;
    gammaVal.textContent = p.gamma.toFixed(2);
    maxOpacitySlider.value = p.maxOpacity;
    maxOpacityVal.textContent = `${p.maxOpacity}%`;
    invertAlphaCheck.checked = p.invert;

    const radio = document.querySelector(`input[name="colorMode"][value="${p.mode}"]`);
    if (radio) {
      radio.checked = true;
      document.querySelectorAll('.mode-tile').forEach(t => t.classList.remove('active'));
      radio.closest('.mode-tile').classList.add('active');
    }

    renderActiveImage();
    scheduleSaveSettings();
    showToast('Применён пресет');
  }

  // Reset settings
  resetSettingsBtn.addEventListener('click', () => {
    applyPreset({
      mode: 'white',
      blackPoint: 100,
      whitePoint: 255,
      gamma: 3.0,
      maxOpacity: 100,
      invert: false
    });
    keepOriginalAlphaCheck.checked = true;
    settings.keepOriginalAlpha = true;
    presetChips.forEach(c => c.classList.remove('active'));
    scheduleSaveSettings();
    showToast('Параметры сброшены');
  });

  // --- File Input & Drag and Drop ---
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) loadFile(file);
    fileInput.value = '';
  });

  // Drop zone drag events
  ['dragenter', 'dragover'].forEach(name => {
    window.addEventListener(name, (e) => {
      e.preventDefault();
      dropZone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach(name => {
    window.addEventListener(name, (e) => {
      e.preventDefault();
      dropZone.classList.remove('drag-over');
    });
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      loadFile(e.dataTransfer.files[0]);
    }
  });

  dropZone.addEventListener('click', () => {
    fileInput.click();
  });

  // Paste from clipboard (Ctrl+V)
  window.addEventListener('paste', (e) => {
    const items = (e.clipboardData || e.originalEvent.clipboardData).items;
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          loadFile(file);
          break;
        }
      }
    }
  });

  // --- Export Actions ---
  // Copy to clipboard
  copyPngBtn.addEventListener('click', () => {
    if (!activeImage) {
      showToast('Сначала загрузите изображение');
      return;
    }

    resultCanvas.toBlob(blob => {
      if (!blob) return;
      try {
        const item = new ClipboardItem({ 'image/png': blob });
        navigator.clipboard.write([item]).then(() => {
          showToast('PNG с прозрачностью скопирован в буфер!');
        }).catch(err => {
          console.error(err);
          showToast('Не удалось скопировать (ограничение браузера)');
        });
      } catch (err) {
        console.error(err);
        showToast('Буфер обмена не поддерживается для изображений');
      }
    }, 'image/png');
  });

  // Single download
  downloadPngBtn.addEventListener('click', () => {
    if (!activeImage) {
      showToast('Сначала загрузите изображение');
      return;
    }

    resultCanvas.toBlob(blob => {
      if (!blob) return;
      const baseName = activeFileName.substring(0, activeFileName.lastIndexOf('.')) || activeFileName || 'glass-icon';
      const downloadName = `${baseName}-alpha.png`;

      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = downloadName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(link.href);

      showToast(`Сохранён ${downloadName}`);
    }, 'image/png');
  });

  // --- Demo Loader: demo.png from root ---
  function loadDemoImage() {
    const demoImg = new Image();
    demoImg.onload = () => {
      loadImage(demoImg, 'demo.png');
      showToast('Загружено демо-изображение demo.png');
    };
    demoImg.onerror = () => {
      showToast('Не удалось загрузить demo.png');
    };
    demoImg.src = 'demo.png';
  }

  loadSampleBtn.addEventListener('click', loadDemoImage);

  // Split Divider Touch Support
  splitDivider.addEventListener('touchstart', (e) => {
    isDraggingSplit = true;
    e.preventDefault();
  }, { passive: false });

  window.addEventListener('touchmove', (e) => {
    if (isDraggingSplit && e.touches.length > 0) {
      onSplitMove(e.touches[0].clientX);
      e.preventDefault();
    }
  }, { passive: false });

  window.addEventListener('touchend', () => {
    isDraggingSplit = false;
  });

  // Responsive Fit on window resize
  window.addEventListener('resize', () => {
    if (activeImage) {
      fitToStage();
    }
  });

  // --- Load Settings and Background from Cache ---
  async function loadSettingsFromCache() {
    try {
      // 1. Restore Custom Background if cached
      const savedCustomBg = await cacheGet('lumaglass_custom_bg');
      if (savedCustomBg) {
        customBgDataUrl = savedCustomBg;
        if (customBgPill) {
          customBgPill.style.display = 'block';
          customBgPill.style.backgroundImage = `url(${savedCustomBg})`;
        }
        if (clearCustomBgBtn) clearCustomBgBtn.style.display = 'flex';
      }

      // 2. Restore User Settings
      const savedData = await cacheGet('lumaglass_user_settings');
      if (savedData) {
        if (savedData.settings) {
          Object.assign(settings, savedData.settings);

          // Update UI controls
          blackPointSlider.value = settings.blackPoint;
          blackPointVal.textContent = settings.blackPoint;
          whitePointSlider.value = settings.whitePoint;
          whitePointVal.textContent = settings.whitePoint;
          gammaSlider.value = settings.gamma;
          gammaVal.textContent = settings.gamma.toFixed(2);
          maxOpacitySlider.value = settings.maxOpacity;
          maxOpacityVal.textContent = `${settings.maxOpacity}%`;
          invertAlphaCheck.checked = !!settings.invertAlpha;
          keepOriginalAlphaCheck.checked = !!settings.keepOriginalAlpha;
          customColorPicker.value = settings.customColor || '#a5b4fc';

          // Update color mode tile
          const radio = document.querySelector(`input[name="colorMode"][value="${settings.colorMode}"]`);
          if (radio) {
            radio.checked = true;
            document.querySelectorAll('.mode-tile').forEach(t => t.classList.remove('active'));
            radio.closest('.mode-tile').classList.add('active');
          }
        }

        if (savedData.currentViewMode) {
          currentViewMode = savedData.currentViewMode;
          tabButtons.forEach(btn => {
            btn.classList.toggle('active', btn.dataset.view === currentViewMode);
          });
        }

        if (typeof savedData.splitPosition === 'number') {
          splitPosition = savedData.splitPosition;
        }

        if (savedData.selectedBg) {
          if (savedData.selectedBg === 'custom' && !savedCustomBg) {
            applyBackground('checker-dark');
          } else {
            applyBackground(savedData.selectedBg);
          }
        } else {
          applyBackground('checker-dark');
        }
      } else {
        applyBackground('checker-dark');
      }

      if (activeImage) {
        renderActiveImage();
      }
    } catch (err) {
      console.warn('Error loading cached settings', err);
      applyBackground('checker-dark');
    }
  }

  // Initial State: auto-load demo image on startup
  canvasWrapper.style.display = 'none';
  dropZone.style.display = 'flex';

  // Load cached settings and background on startup, then load demo
  loadSettingsFromCache().then(() => {
    loadDemoImage();
  });
});
