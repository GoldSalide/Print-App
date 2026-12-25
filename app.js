/* =========================================================
   0. DARK MODE
========================================================= */

const themeToggleBtn = document.getElementById("themeToggleBtn");
const THEME_KEY = "aio_printer_theme";

function applyTheme(theme) {
  const isDark = theme === "dark";
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  if (themeToggleBtn) {
    themeToggleBtn.setAttribute("aria-pressed", String(isDark));
    themeToggleBtn.textContent = isDark ? "Light mode" : "Dark mode";
  }
}

const savedTheme = localStorage.getItem(THEME_KEY);
const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
applyTheme(savedTheme || (prefersDark ? "dark" : "light"));

themeToggleBtn?.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
});

/* =========================================================
   1. CONFIGURATION
========================================================= */

const MAX_IMAGES = 3;

const DEFAULT_CORNERS = [
  [0.06, 0.06],
  [0.94, 0.06],
  [0.94, 0.94],
  [0.06, 0.94],
];

const SHEET_W = 595;
const SHEET_H = 842;
const SNAP = 6;

const HANDLE_ANGLE = {
  "e-e": 0,
  "c-se": 45,
  "e-s": 90,
  "c-sw": 135,
  "e-w": 180,
  "c-nw": 225,
  "e-n": 270,
  "c-ne": 315,
};

/* =========================================================
   2. APPLICATION STATE
========================================================= */

let uploads = [];
let activeIndex = 0;

let currentItem = null;
let activeCorner = null;
let activePointerId = null;

let canvasItems = [];
let selectedUid = null;
let drag = null;

let undoStack = [];
let redoStack = [];

const seenUploads = new Set();
const itemEls = new Map();

/* =========================================================
   3. DOM REFERENCES
========================================================= */

// Upload page
const dropZone = document.getElementById("dropZone");
const fileInput = document.getElementById("fileInput");
const uploadTray = document.querySelector(".upload-tray");

const nextToCorrectionBtn = document.getElementById("nextToCorrectionBtn");

// Main pages
const pageUpload = document.getElementById("page-upload");
const pageCorrection = document.getElementById("page-correction");
const pageEdit = document.getElementById("page-edit");

const stepEls = document.querySelectorAll(".topbar .step");

// Correction page
const selectStage = document.getElementById("selectStage");
const sourceImg = document.getElementById("sourceImg");
const quadSvg = selectStage.querySelector(".quad-overlay");
const quadPoly = document.getElementById("quadPoly");

const handles = [...selectStage.querySelectorAll(".quad-handle")];

const previewCanvas = document.getElementById("previewCanvas");
const fullCanvas = document.createElement("canvas");

// Editor page
const a4Sheet = document.getElementById("a4Sheet");

const stageWrap = pageEdit?.querySelector(".canva-stage-wrap");

/* =========================================================
   4. SHARED UTILITY FUNCTIONS
========================================================= */

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function cloneCorners(corners = DEFAULT_CORNERS) {
  return corners.map(([x, y]) => [x, y]);
}

function selected() {
  return canvasItems.find((item) => item.uid === selectedUid);
}

function copyItems(items) {
  return items.map((item) => ({
    ...item,
    crop: { ...item.crop },
  }));
}

function signature(items) {
  return JSON.stringify(items.map(({ src, ...rest }) => rest));
}

function turn(x, y, degrees) {
  const radians = (degrees * Math.PI) / 180;

  return [
    x * Math.cos(radians) - y * Math.sin(radians),
    x * Math.sin(radians) + y * Math.cos(radians),
  ];
}

/* =========================================================
   5. UPLOAD FUNCTIONS
========================================================= */

function createThumbnail(file, maxSize = 240) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      const ratio = width && height ? width / height : 0.72;

      const scale = Math.min(1, maxSize / Math.max(width, height));

      const canvas = document.createElement("canvas");

      canvas.width = Math.max(1, Math.round(width * scale));

      canvas.height = Math.max(1, Math.round(height * scale));

      const ctx = canvas.getContext("2d");

      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const thumbUrl = canvas.toDataURL("image/jpeg", 0.78);

      resolve({
        url: objectUrl,
        thumbUrl,
        width,
        height,
        ratio,
      });
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);

      reject(new Error(`Failed to load ${file.name}`));
    };

    img.src = objectUrl;
  });
}

async function addFiles(fileList) {
  const incoming = Array.from(fileList).filter((file) =>
    file.type.startsWith("image/"),
  );

  if (incoming.length === 0) return;

  if (uploads.length + incoming.length > MAX_IMAGES) {
    alert("over the limit of 3");
  }

  const availableSlots = MAX_IMAGES - uploads.length;

  const accepted = incoming.slice(0, Math.max(0, availableSlots));

  for (const file of accepted) {
    try {
      const { url, thumbUrl, width, height, ratio } =
        await createThumbnail(file);

      uploads.push({
        id: crypto.randomUUID(),
        name: file.name,
        url,
        thumbUrl,
        width,
        height,
        ratio,
        croppedCanvas: null,
        corners: null,
        useOriginal: false,
      });
    } catch (err) {
      console.error(err);
    }
  }

  renderTray();
  syncNextButton();
}

function syncNextButton() {
  if (nextToCorrectionBtn) {
    nextToCorrectionBtn.disabled = uploads.length < 1;
  }
}

/* =========================================================
   6. UPLOAD TRAY
========================================================= */

function renderTrayTo(container, { allowRemove = true } = {}) {
  if (!container) return;

  container.innerHTML = "";

  const grid = document.createElement("div");
  grid.className = "tray-slots";

  uploads.forEach((item, idx) => {
    const slot = document.createElement("div");

    slot.className = "tray-slot" + (idx === activeIndex ? " is-active" : "");

    const img = document.createElement("img");

    img.src = item.croppedCanvas
      ? item.croppedCanvas.toDataURL("image/jpeg", 0.8)
      : item.thumbUrl;

    img.alt = item.name;

    slot.addEventListener("click", () => {
      activeIndex = idx;

      renderTray();

      if (pageCorrection && !pageCorrection.hidden) {
        renderCorrectionPage();
      }
    });

    slot.append(img);

    if (allowRemove) {
      const removeBtn = document.createElement("button");

      removeBtn.type = "button";
      removeBtn.className = "tray-remove";

      removeBtn.setAttribute("aria-label", `Remove ${item.name}`);

      removeBtn.textContent = "×";

      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();

        URL.revokeObjectURL(item.url);

        uploads.splice(idx, 1);

        if (activeIndex >= uploads.length) {
          activeIndex = Math.max(0, uploads.length - 1);
        }

        renderTray();
        syncNextButton();

        if (uploads.length === 0) {
          setStep(1);
        } else if (pageCorrection && !pageCorrection.hidden) {
          renderCorrectionPage();
        }
      });

      slot.append(removeBtn);
    }

    grid.appendChild(slot);
  });

  const limitText = document.createElement("p");

  limitText.className = "tray-limit";
  limitText.textContent = `Maximum 3 images (${uploads.length}/3)`;

  container.append(grid, limitText);
}

function renderTray() {
  renderTrayTo(uploadTray, {
    allowRemove: true,
  });

  const correctionTray = pageCorrection?.querySelector(".correction-tray");

  if (correctionTray) {
    renderTrayTo(correctionTray, {
      allowRemove: false,
    });
  }
}

/* =========================================================
   7. PAGE NAVIGATION
========================================================= */

function setStep(stepNumber) {
  // Update progress indicators
  stepEls.forEach((step) => {
    const active = Number(step.dataset.step) === stepNumber;

    step.classList.toggle("active", active);

    step.setAttribute("aria-current", active ? "step" : "false");
  });

  // Show the correct page
  [pageUpload, pageCorrection, pageEdit].forEach((page, index) => {
    if (!page) return;

    const active = stepNumber === index + 1;

    page.classList.toggle("active", active);
    page.hidden = !active;
  });

  // Correction page
  if (stepNumber === 2) {
    renderCorrectionPage();
  }

  // Editor page
  if (stepNumber === 3) {
    seedCanvasFromUploads();
    render();

    pageEdit.scrollIntoView({
      block: "start",
    });
  }
}
/* =========================================================
   8. PERSPECTIVE CORRECTION MATH
========================================================= */

function solveLinearSystem(A, b) {
  const n = b.length;

  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;

    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) {
        pivot = row;
      }
    }

    [M[col], M[pivot]] = [M[pivot], M[col]];

    if (Math.abs(M[col][col]) < 1e-12) {
      return null;
    }

    for (let row = col + 1; row < n; row++) {
      const factor = M[row][col] / M[col][col];

      for (let k = col; k <= n; k++) {
        M[row][k] -= factor * M[col][k];
      }
    }
  }

  const x = Array(n).fill(0);

  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];

    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * x[j];
    }

    x[i] = sum / M[i][i];
  }

  return x;
}

function computeHomography(dstPts, srcPts) {
  const A = [];
  const b = [];

  for (let i = 0; i < 4; i++) {
    const [u, v] = dstPts[i];
    const [x, y] = srcPts[i];

    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);

    b.push(x);

    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);

    b.push(y);
  }

  const h = solveLinearSystem(A, b);

  return h ? [...h, 1] : null;
}

function applyHomography(H, u, v) {
  const w = H[6] * u + H[7] * v + H[8];

  if (Math.abs(w) < 1e-9) {
    return [0, 0];
  }

  return [(H[0] * u + H[1] * v + H[2]) / w, (H[3] * u + H[4] * v + H[5]) / w];
}

function getQuadDimensions(quadPts, srcW, srcH, maxDim = 1200) {
  const pts = quadPts.map(([nx, ny]) => [nx * srcW, ny * srcH]);

  const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

  const width = Math.max(
    1,
    Math.round((dist(pts[0], pts[1]) + dist(pts[3], pts[2])) / 2),
  );

  const height = Math.max(
    1,
    Math.round((dist(pts[0], pts[3]) + dist(pts[1], pts[2])) / 2),
  );

  const scale = Math.min(1, maxDim / Math.max(width, height));

  return {
    width: Math.max(1, Math.round(width * scale)),

    height: Math.max(1, Math.round(height * scale)),
  };
}

function warpPerspective(sourceCanvas, quadPts) {
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;

  const { width: outW, height: outH } = getQuadDimensions(quadPts, sw, sh);

  const outCanvas = document.createElement("canvas");

  outCanvas.width = outW;
  outCanvas.height = outH;

  const sourceData = sourceCanvas
    .getContext("2d")
    .getImageData(0, 0, sw, sh).data;

  const dstCtx = outCanvas.getContext("2d");

  const dstData = dstCtx.createImageData(outW, outH);

  const d = dstData.data;

  const H = computeHomography(
    [
      [0, 0],
      [outW, 0],
      [outW, outH],
      [0, outH],
    ],

    quadPts.map(([nx, ny]) => [nx * sw, ny * sh]),
  );

  if (!H) return outCanvas;

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const [sx, sy] = applyHomography(H, x, y);

      if (sx < 0 || sy < 0 || sx >= sw - 1 || sy >= sh - 1) {
        continue;
      }

      const i = (y * outW + x) * 4;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);

      const dx = sx - x0;
      const dy = sy - y0;

      for (let c = 0; c < 4; c++) {
        const i00 = (y0 * sw + x0) * 4 + c;

        const i01 = ((y0 + 1) * sw + x0) * 4 + c;

        const upper = sourceData[i00] * (1 - dx) + sourceData[i00 + 4] * dx;

        const lower = sourceData[i01] * (1 - dx) + sourceData[i01 + 4] * dx;

        d[i + c] = Math.round(upper * (1 - dy) + lower * dy);
      }
    }
  }

  dstCtx.putImageData(dstData, 0, 0);

  return outCanvas;
}

/* =========================================================
   9. CORRECTION PAGE FUNCTIONS
========================================================= */

// Calculate the actual image area inside the stage
function getFrameBox() {
  const stageRect = selectStage.getBoundingClientRect();

  const imgRect = sourceImg.getBoundingClientRect();

  const nw = sourceImg.naturalWidth;
  const nh = sourceImg.naturalHeight;

  if (!nw || !nh || !imgRect.width || !imgRect.height) {
    return {
      left: 0,
      top: 0,
      width: stageRect.width,
      height: stageRect.height,
    };
  }

  const scale = Math.min(imgRect.width / nw, imgRect.height / nh);

  const width = nw * scale;
  const height = nh * scale;

  return {
    left: imgRect.left - stageRect.left + (imgRect.width - width) / 2,

    top: imgRect.top - stageRect.top + (imgRect.height - height) / 2,

    width,
    height,
  };
}

function updateOverlay() {
  if (!currentItem) return;

  const box = getFrameBox();

  Object.assign(quadSvg.style, {
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });

  quadPoly.setAttribute(
    "points",
    currentItem.corners.map(([x, y]) => `${x * 100},${y * 100}`).join(" "),
  );

  handles.forEach((handle, idx) => {
    handle.style.left = `${box.left + currentItem.corners[idx][0] * box.width}px`;

    handle.style.top = `${box.top + currentItem.corners[idx][1] * box.height}px`;
  });
}

function updatePreview() {
  if (!currentItem || !fullCanvas.width || !fullCanvas.height) {
    return;
  }

  const warped = warpPerspective(fullCanvas, currentItem.corners);

  previewCanvas.width = warped.width;
  previewCanvas.height = warped.height;

  previewCanvas.getContext("2d").drawImage(warped, 0, 0);

  currentItem.croppedCanvas = warped;
}

function showLoadedImage() {
  if (!sourceImg.complete || !sourceImg.naturalWidth) {
    return;
  }

  fullCanvas.width = sourceImg.naturalWidth;
  fullCanvas.height = sourceImg.naturalHeight;

  fullCanvas.getContext("2d").drawImage(sourceImg, 0, 0);

  updateOverlay();
  updatePreview();
  renderTray();
}

function renderCorrectionPage() {
  const item = uploads[activeIndex] || uploads[0];

  if (!item) {
    return setStep(1);
  }

  if (!item.corners) {
    item.corners = cloneCorners();
  }

  currentItem = item;

  sourceImg.alt = item.name;

  // Clear the previous image while the new one loads.
  fullCanvas.width = 0;

  renderTray();

  if (sourceImg.getAttribute("src") !== item.url) {
    sourceImg.src = item.url;
  } else {
    showLoadedImage();
  }
}

function releaseCorner() {
  activeCorner = null;
  activePointerId = null;
}

/* =========================================================
   10. CORRECTION PAGE EVENT LISTENERS
========================================================= */

sourceImg.addEventListener("load", showLoadedImage);

window.addEventListener("resize", () => {
  if (!pageCorrection.hidden) {
    updateOverlay();
  }
});

handles.forEach((handle, idx) => {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();

    activeCorner = idx;
    activePointerId = e.pointerId;

    handle.setPointerCapture(e.pointerId);
  });
});

selectStage.addEventListener("pointermove", (e) => {
  if (activeCorner === null || e.pointerId !== activePointerId) {
    return;
  }

  const stageRect = selectStage.getBoundingClientRect();

  const box = getFrameBox();

  const x = (e.clientX - stageRect.left - box.left) / box.width;

  const y = (e.clientY - stageRect.top - box.top) / box.height;

  currentItem.useOriginal = false;
  currentItem.corners[activeCorner] = [
    Math.min(1, Math.max(0, x)),
    Math.min(1, Math.max(0, y)),
  ];

  updateOverlay();
  updatePreview();
});

selectStage.addEventListener("pointerup", releaseCorner);

selectStage.addEventListener("pointercancel", releaseCorner);

document.getElementById("backToUploadBtn").addEventListener("click", () => {
  setStep(1);
});

document.getElementById("skipCorrectionBtn")?.addEventListener("click", () => {
  uploads.forEach((item) => {
    item.croppedCanvas = null;
    item.useOriginal = true;
  });

  renderTray();
  setStep(3);
});

document.getElementById("resetCornersBtn").addEventListener("click", () => {
  if (!currentItem) return;

  currentItem.useOriginal = false;
  currentItem.corners = cloneCorners();

  updateOverlay();
  updatePreview();
  renderTray();
});

document.getElementById("nextToEditBtn").addEventListener("click", () => {
  if (!currentItem) return;

  currentItem.useOriginal = false;

  if (!fullCanvas.width || !fullCanvas.height) {
    if (sourceImg.complete && sourceImg.naturalWidth) {
      fullCanvas.width = sourceImg.naturalWidth;
      fullCanvas.height = sourceImg.naturalHeight;
      fullCanvas.getContext("2d").drawImage(sourceImg, 0, 0);
    }
  }

  updatePreview();
  renderTray();

  setStep(3);
});
/* =========================================================
   11. EDITOR ELEMENTS
========================================================= */

// Toolbar
const bar = stageWrap.querySelector(".canva-item-bar");

// Selection box and handles
const box = document.createElement("div");

box.className = "canva-selection-layer";

["c-nw", "c-ne", "c-se", "c-sw", "e-n", "e-s", "e-w", "e-e", "rotate"].forEach(
  (name) => {
    const handle = document.createElement("button");

    handle.type = "button";
    handle.className = "canva-handle";
    handle.dataset.handle = name;

    handle.setAttribute("aria-label", name);

    handle.addEventListener("pointerdown", (e) => {
      startDrag(e, name);
    });

    box.appendChild(handle);
  },
);

// Rotation angle readout badge
const rotateReadout = document.createElement("div");
rotateReadout.className = "canva-rotate-readout";
rotateReadout.hidden = true;
box.appendChild(rotateReadout);

stageWrap.appendChild(box);

// Ghost image shown while dragging a side handle
const ghost = document.createElement("img");

ghost.alt = "";

ghost.style.cssText =
  "position:absolute;max-width:none;opacity:0.35;pointer-events:none";

box.prepend(ghost);

// Alignment guide lines
const guideX = document.createElement("div");
const guideY = document.createElement("div");

guideX.className = "guide guide-x";
guideY.className = "guide guide-y";

guideX.hidden = true;
guideY.hidden = true;

a4Sheet.append(guideX, guideY);

/* =========================================================
   12. HISTORY AND UNDO / REDO
========================================================= */

function pushHistory(items) {
  undoStack.push(items);

  if (undoStack.length > 50) {
    undoStack.shift();
  }

  redoStack = [];
}

function travel(from, to) {
  if (!from.length) return;

  to.push(copyItems(canvasItems));

  canvasItems = from.pop();

  render();
}

/* =========================================================
   13. TOOLBAR ACTIONS
========================================================= */

function runAction(action) {
  if (action === "undo") {
    return travel(undoStack, redoStack);
  }

  if (action === "redo") {
    return travel(redoStack, undoStack);
  }

  const item = selected();

  if (!item) return;

  if (item.locked && action !== "lock" && action !== "duplicate") {
    return;
  }

  pushHistory(copyItems(canvasItems));

  const zs = canvasItems.map((i) => i.z);

  if (action === "front") {
    item.z = Math.max(...zs) + 1;
  }

  if (action === "back") {
    item.z = Math.min(...zs) - 1;
  }

  if (action === "lock") {
    item.locked = !item.locked;
  }

  if (action === "reset") {
    const { left, right, top, bottom } = item.crop;

    item.w /= (1 - left - right) * (item.zoom || 1);

    item.h /= (1 - top - bottom) * (item.zoom || 1);

    item.zoom = 1;

    item.crop = {
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    };
  }

  if (action === "delete") {
    canvasItems = canvasItems.filter((i) => i !== item);

    selectedUid = null;
  }

  if (action === "duplicate") {
    const copy = {
      ...item,

      crop: { ...item.crop },

      uid: crypto.randomUUID(),

      x: item.x + 20,
      y: item.y + 20,

      z: Math.max(...zs) + 1,

      locked: false,
    };

    canvasItems.push(copy);

    selectedUid = copy.uid;
  }

  render();
}

/* =========================================================
   14. EDITOR RENDERING
========================================================= */

function render() {
  // Remove elements that no longer exist.
  itemEls.forEach((el, uid) => {
    if (!canvasItems.some((item) => item.uid === uid)) {
      el.remove();
      itemEls.delete(uid);
    }
  });

  // Render every canvas item.
  canvasItems.forEach((item) => {
    let el = itemEls.get(item.uid);

    if (!el) {
      el = document.createElement("div");

      el.innerHTML = `<div class="canva-item-clip"><img alt="" /></div>`;

      el.addEventListener("pointerdown", (e) => {
        selectedUid = item.uid;

        startDrag(e, "move");
      });

      a4Sheet.appendChild(el);

      itemEls.set(item.uid, el);
    }

    el.className =
      "canva-item" +
      (item.uid === selectedUid ? " is-selected" : "") +
      (item.locked ? " is-locked" : "");

    Object.assign(el.style, {
      left: `${(item.x / SHEET_W) * 100}%`,
      top: `${(item.y / SHEET_H) * 100}%`,

      width: `${(item.w / SHEET_W) * 100}%`,
      height: `${(item.h / SHEET_H) * 100}%`,

      transform: `rotate(${item.rot}deg)`,

      zIndex: item.z - Math.min(...canvasItems.map((i) => i.z)) + 1,
    });

    const { top, right, bottom, left } = item.crop;

    const spanX = 1 - left - right;
    const spanY = 1 - top - bottom;

    const img = el.querySelector("img");

    if (img.getAttribute("src") !== item.src) {
      img.src = item.src;
    }

    Object.assign(img.style, {
      width: `${100 / spanX}%`,
      height: `${100 / spanY}%`,

      left: `${(-left / spanX) * 100}%`,
      top: `${(-top / spanY) * 100}%`,
    });
  });

  placeBox();
  syncToolbar();
}

/* =========================================================
   15. SELECTION BOX POSITION
========================================================= */

function placeBox() {
  const item = selected();

  box.style.display = item && !item.locked ? "block" : "none";

  if (!item) return;

  ghost.hidden = !drag?.mode.startsWith("e-");

  if (!ghost.hidden) {
    const { top, right, bottom, left } = item.crop;

    const spanX = 1 - left - right;
    const spanY = 1 - top - bottom;

    if (ghost.getAttribute("src") !== item.src) {
      ghost.src = item.src;
    }

    Object.assign(ghost.style, {
      width: `${100 / spanX}%`,
      height: `${100 / spanY}%`,

      left: `${(-left / spanX) * 100}%`,
      top: `${(-top / spanY) * 100}%`,
    });
  }

  const sheet = a4Sheet.getBoundingClientRect();
  const wrap = stageWrap.getBoundingClientRect();

  const k = sheet.width / SHEET_W;

  Object.assign(box.style, {
    left: `${sheet.left - wrap.left + item.x * k}px`,
    top: `${sheet.top - wrap.top + item.y * k}px`,

    width: `${item.w * k}px`,
    height: `${item.h * k}px`,

    transform: `rotate(${item.rot}deg)`,
  });

  // Update live rotation readout while rotating
  const showAngle = drag?.mode === "rotate";
  rotateReadout.hidden = !showAngle;
  if (showAngle) {
    const signed = ((item.rot + 180) % 360) - 180;
    const displayDeg = Math.round(signed);
    rotateReadout.textContent = `${displayDeg === 0 ? 0 : displayDeg}°`;
  }

  box.querySelectorAll(".canva-handle").forEach((handle) => {
    const base = HANDLE_ANGLE[handle.dataset.handle];

    if (base === undefined) return;

    const i = Math.round((base + item.rot) / 45) % 4;

    handle.style.cursor = [
      "ew-resize",
      "nwse-resize",
      "ns-resize",
      "nesw-resize",
    ][i];
  });
}
/* =========================================================
   16. TOOLBAR DISPLAY
========================================================= */

function syncToolbar() {
  const item = selected();

  bar.querySelectorAll("button").forEach((btn) => {
    const action = btn.dataset.action;

    if (action === "undo") {
      btn.disabled = !undoStack.length;
    } else if (action === "redo") {
      btn.disabled = !redoStack.length;
    } else {
      btn.disabled =
        !item || (item.locked && action !== "lock" && action !== "duplicate");
    }

    if (action === "lock") {
      btn.textContent = item?.locked ? "Unlock" : "Lock";
    }
  });
}

/* =========================================================
   17. DRAG INITIALIZATION
========================================================= */

function startDrag(e, mode) {
  e.preventDefault();
  e.stopPropagation();

  const item = selected();

  render();

  if (!item || item.locked) return;

  const sheet = a4Sheet.getBoundingClientRect();

  drag = {
    mode,
    item,
    sheet,

    k: sheet.width / SHEET_W,

    startX: e.clientX,
    startY: e.clientY,

    orig: {
      ...item,
      crop: { ...item.crop },
    },

    before: copyItems(canvasItems),
  };
}

/* =========================================================
   18. ALIGNMENT SNAP
========================================================= */

function snap(points, targets, guide, size, prop) {
  for (const target of targets) {
    for (const point of points) {
      if (Math.abs(target - point) < SNAP) {
        guide.hidden = false;

        guide.style[prop] = `${(target / size) * 100}%`;

        return target - point;
      }
    }
  }

  guide.hidden = true;

  return 0;
}

/* =========================================================
   19. DRAG MOVEMENT
========================================================= */

function handleDragMove(e) {
  if (!drag) return;

  const { mode, item, orig, k, sheet } = drag;

  const dx = (e.clientX - drag.startX) / k;

  const dy = (e.clientY - drag.startY) / k;

  const cx = orig.x + orig.w / 2;
  const cy = orig.y + orig.h / 2;

  // Move
  if (mode === "move") {
    item.x = orig.x + dx;
    item.y = orig.y + dy;

    const others = canvasItems.filter((i) => i !== item);

    const tx = [
      SHEET_W / 2,
      0,
      SHEET_W,

      ...others.flatMap((i) => [i.x, i.x + i.w / 2, i.x + i.w]),
    ];

    const ty = [
      SHEET_H / 2,
      0,
      SHEET_H,

      ...others.flatMap((i) => [i.y, i.y + i.h / 2, i.y + i.h]),
    ];

    item.x += snap(
      [item.x + item.w / 2, item.x, item.x + item.w],
      tx,
      guideX,
      SHEET_W,
      "left",
    );

    item.y += snap(
      [item.y + item.h / 2, item.y, item.y + item.h],
      ty,
      guideY,
      SHEET_H,
      "top",
    );

    item.x = clamp(item.x, 20 - item.w, SHEET_W - 20);

    item.y = clamp(item.y, 20 - item.h, SHEET_H - 20);
  }

  // Rotate (freehand with optional Shift stepping)
  else if (mode === "rotate") {
    const px = (e.clientX - sheet.left) / k;

    const py = (e.clientY - sheet.top) / k;

    let degrees = (Math.atan2(py - cy, px - cx) * 180) / Math.PI - 90;
    degrees = ((degrees % 360) + 360) % 360;

    let signed = degrees > 180 ? degrees - 360 : degrees;

    if (e.shiftKey) {
      signed = Math.round(signed / 15) * 15;
    } else {
      signed = Math.round(signed * 10) / 10;
    }

    item.rot = ((signed % 360) + 360) % 360;
  }

  // Resize and crop
  else {
    const [lx, ly] = turn(dx, dy, -orig.rot);

    const dir = mode.split("-")[1];

    const sx = dir.includes("e") ? 1 : dir.includes("w") ? -1 : 0;

    const sy = dir.includes("s") ? 1 : dir.includes("n") ? -1 : 0;

    let w = orig.w;
    let h = orig.h;

    if (mode.startsWith("c-")) {
      const scale = Math.max(
        30 / orig.w,

        1 + ((lx * sx) / orig.w + (ly * sy) / orig.h) / 2,
      );

      w = orig.w * scale;
      h = orig.h * scale;
    } else {
      // Side handles crop the image.
      const c = orig.crop;

      const crop = { ...c };

      item.zoom = orig.zoom || 1;

      const size = sx ? orig.w : orig.h;

      const full = size / (sx ? 1 - c.left - c.right : 1 - c.top - c.bottom);

      const side =
        sx > 0 ? "right" : sx < 0 ? "left" : sy > 0 ? "bottom" : "top";

      const opposite = {
        right: "left",
        left: "right",
        bottom: "top",
        top: "bottom",
      }[side];

      const pull = sx ? lx * sx : ly * sy;

      const max = full * (1 - c[opposite]);

      const length = clamp(size + pull, 20, max);

      crop[side] = Math.max(0, 1 - c[opposite] - length / full);

      if (sx) {
        w = length;
      } else {
        h = length;
      }

      // Expand the frame beyond the original image.
      if (size + pull > max) {
        const otherSpan = sx
          ? 1 - crop.top - crop.bottom
          : 1 - crop.left - crop.right;

        const z = clamp((size + pull) / max, 1, Math.max(1, otherSpan / 0.2));

        const cut = otherSpan - otherSpan / z;

        const [first, second] = sx ? ["top", "bottom"] : ["left", "right"];

        crop[first] += cut / 2;
        crop[second] += cut / 2;

        if (sx) {
          w = max * z;
        } else {
          h = max * z;
        }

        item.zoom *= z;
      }

      item.crop = crop;
    }

    // Keep the opposite side fixed, including rotation.
    const [ox, oy] = turn(
      (sx * (w - orig.w)) / 2,
      (sy * (h - orig.h)) / 2,
      orig.rot,
    );

    Object.assign(item, {
      w,
      h,

      x: cx + ox - w / 2,
      y: cy + oy - h / 2,
    });
  }

  render();
}

/* =========================================================
   20. END DRAG
========================================================= */

function endDrag() {
  if (!drag) return;

  if (signature(drag.before) !== signature(canvasItems)) {
    pushHistory(drag.before);
  }

  drag = null;

  guideX.hidden = true;
  guideY.hidden = true;

  ghost.hidden = true;
  rotateReadout.hidden = true;

  syncToolbar();
}
/* =========================================================
   21. TOOLBAR EVENT LISTERS
========================================================= */

bar.addEventListener("click", (e) => {
  const btn = e.target.closest("button");

  if (btn) {
    runAction(btn.dataset.action);
  }
});

/* =========================================================
   22. EDITOR POINTER EVENTS
========================================================= */

window.addEventListener("pointermove", handleDragMove);

window.addEventListener("pointerup", endDrag);

window.addEventListener("pointercancel", endDrag);

// Click empty space to deselect.
stageWrap.addEventListener("pointerdown", (e) => {
  if (e.target !== stageWrap && e.target !== a4Sheet) {
    return;
  }

  selectedUid = null;

  render();
});

/* =========================================================
   23. KEYBOARD SHORTCUTS
========================================================= */

document.addEventListener("keydown", (e) => {
  if (pageEdit.hidden || ["INPUT", "TEXTAREA"].includes(e.target.tagName)) {
    return;
  }

  const key = e.key.toLowerCase();

  const mod = e.ctrlKey || e.metaKey;

  const step = e.shiftKey ? 10 : 1;

  const arrows = {
    arrowleft: [-step, 0],
    arrowright: [step, 0],
    arrowup: [0, -step],
    arrowdown: [0, step],
  };

  let action = null;

  if (mod && key === "z") {
    action = e.shiftKey ? "redo" : "undo";
  } else if (mod && key === "y") {
    action = "redo";
  } else if (mod && key === "d") {
    action = "duplicate";
  } else if (key === "delete" || key === "backspace") {
    action = "delete";
  }

  if (action) {
    e.preventDefault();

    runAction(action);
  } else if (arrows[key] && selected() && !selected().locked) {
    e.preventDefault();

    pushHistory(copyItems(canvasItems));

    selected().x += arrows[key][0];
    selected().y += arrows[key][1];

    render();
  }
});

// Reposition editor selection after resizing.
window.addEventListener("resize", () => {
  if (!pageEdit.hidden) {
    placeBox();
  }
});

/* =========================================================
   24. IMPORT CORRECTED IMAGES INTO A4 EDITOR
========================================================= */

function seedCanvasFromUploads() {
  // Remove editor items whose uploads no longer exist.
  canvasItems = canvasItems.filter((item) =>
    uploads.some((upload) => upload.id === item.uploadId),
  );

  if (!canvasItems.length) {
    seenUploads.clear();
  }

  uploads.forEach((up, idx) => {
    const canvas = up.useOriginal ? null : up.croppedCanvas;

    const src = canvas ? canvas.toDataURL("image/png") : up.url;

    const ratio = canvas
      ? canvas.width / canvas.height
      : up.ratio || up.width / up.height || 0.72;

    // Update existing editor items.
    canvasItems
      .filter((item) => item.uploadId === up.id)
      .forEach((item) => {
        if (Math.abs(item.ratio - ratio) > 0.001) {
          const { left, right, top, bottom } = item.crop;

          item.h = (item.w * (1 - top - bottom)) / ((1 - left - right) * ratio);
        }

        Object.assign(item, {
          src,
          ratio,
        });
      });

    // Do not add the same upload twice.
    if (seenUploads.has(up.id)) {
      return;
    }

    seenUploads.add(up.id);

    let w = uploads.length === 1 ? 450 : 260;

    const maxH = uploads.length === 1 ? 700 : 380;

    w = Math.min(w, maxH * ratio);

    const [x, y] = [
      [60, 60],
      [280, 200],
      [100, 440],
    ][idx % 3];

    canvasItems.push({
      uid: crypto.randomUUID(),

      uploadId: up.id,

      src,
      ratio,

      x,
      y,

      w,
      h: w / ratio,

      rot: 0,
      z: idx + 1,

      locked: false,

      crop: {
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
      },
    });
  });

  // Reset history after importing uploads.
  undoStack = [];
  redoStack = [];

  if (!selected()) {
    selectedUid = canvasItems[0]?.uid ?? null;
  }
}

/* =========================================================
   25. EXPORT A4 PAGE
========================================================= */

async function renderA4ToCanvas(scale = 2) {
  const out = document.createElement("canvas");

  out.width = SHEET_W * scale;
  out.height = SHEET_H * scale;

  const ctx = out.getContext("2d");

  // White A4 background.
  ctx.fillStyle = "#ffffff";

  ctx.fillRect(0, 0, out.width, out.height);

  ctx.scale(scale, scale);

  // Draw items from back to front.
  for (const item of [...canvasItems].sort((a, b) => a.z - b.z)) {
    const img = new Image();

    img.src = item.src;

    await img.decode();

    const { top, right, bottom, left } = item.crop;

    ctx.save();

    ctx.translate(item.x + item.w / 2, item.y + item.h / 2);

    ctx.rotate((item.rot * Math.PI) / 180);

    ctx.drawImage(
      img,

      left * img.naturalWidth,
      top * img.naturalHeight,

      (1 - left - right) * img.naturalWidth,
      (1 - top - bottom) * img.naturalHeight,

      -item.w / 2,
      -item.h / 2,

      item.w,
      item.h,
    );

    ctx.restore();
  }

  return out;
}

/* =========================================================
   26. UPLOAD EVENT LISTENERS
========================================================= */

// Click and keyboard upload.
if (dropZone && fileInput) {
  dropZone.addEventListener("click", () => {
    fileInput.click();
  });

  dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();

      fileInput.click();
    }
  });

  fileInput.addEventListener("change", (e) => {
    addFiles(e.target.files);

    fileInput.value = "";
  });

  // Drag over upload area.
  ["dragenter", "dragover"].forEach((eventName) => {
    dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();

      dropZone.classList.add("dragover");
    });
  });

  // Drag leaves or file is dropped.
  ["dragleave", "drop"].forEach((eventName) => {
    dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();

      dropZone.classList.remove("dragover");
    });
  });

  dropZone.addEventListener("drop", (e) => {
    if (e.dataTransfer?.files) {
      addFiles(e.dataTransfer.files);
    }
  });
}

/* =========================================================
   27. PAGE NAVIGATION EVENT LISTENERS
========================================================= */

nextToCorrectionBtn?.addEventListener("click", () => {
  if (uploads.length > 0) {
    setStep(2);
  }
});

document
  .getElementById("backToCorrectionBtn")
  ?.addEventListener("click", () => {
    setStep(2);
  });

/* =========================================================
   28. PRINT EVENT
========================================================= */

document.getElementById("printSheetBtn")?.addEventListener("click", () => {
  window.print();
});

/* =========================================================
   29. SHARE / DOWNLOAD EVENT
========================================================= */

document
  .getElementById("shareSheetBtn")
  ?.addEventListener("click", async () => {
    try {
      const canvas = await renderA4ToCanvas(2);

      const blob = await new Promise((resolve) => {
        canvas.toBlob(resolve, "image/png");
      });

      if (!blob) {
        throw new Error("Failed to create image file.");
      }

      const file = new File([blob], "a4-document.png", {
        type: "image/png",
      });

      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          title: "A4 Document",
          files: [file],
        });

        return;
      }

      const a = document.createElement("a");

      a.href = URL.createObjectURL(blob);
      a.download = file.name;

      a.click();

      URL.revokeObjectURL(a.href);
    } catch (err) {
      if (err?.name !== "AbortError") {
        console.error("Share failed:", err);
      }
    }
  });

/* =========================================================
   30. Print Next
========================================================= */

document.getElementById("printNextBtn")?.addEventListener("click", () => {
  uploads.forEach((item) => URL.revokeObjectURL(item.url));
  uploads = [];
  activeIndex = 0;

  currentItem = null;
  activeCorner = null;
  activePointerId = null;

  canvasItems = [];
  selectedUid = null;
  drag = null;

  undoStack = [];
  redoStack = [];

  seenUploads.clear();
  itemEls.clear();

  a4Sheet.querySelectorAll(".canva-item").forEach((el) => el.remove());

  render();
  renderTray();
  syncNextButton();
  setStep(1);
});

/* =========================================================
   31. INITIALIZATION
========================================================= */

// Render the upload tray.
renderTray();

// Enable or disable the next button.
syncNextButton();

// Start on the upload page.
setStep(1);