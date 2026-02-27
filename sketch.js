/**
 * CIRCLE MOSAIC TOOL (simple + responsive density)
 * - Live camera OR uploaded image
 * - 5-colour palette extraction (throttled)
 * - Circles flip on motion (only when not frozen)
 * - Absolute Freeze mode
 * - Export transparent PNG
 *
 * Key change:
 * - Circle size stays (roughly) constant in pixels
 * - Grid cols/rows are recalculated to fit the screen,
 *   so density stays consistent on different displays.
 */

let cap, camSmall;
let prevPixels = null;

let palette = [];
let frozen = false;
let frozenFrame = null;

let fileInput, exportBtn, freezeBtn;
let uploadedImg = null;
let liveCam = true;

// ---- Density + layout (NEW) ----
const UI_W = 160;
const PAD = 16;

let circleDia = 44; // <-- density knob (smaller = denser)
let gap = 2;
let ring = 1;

let gridCols = 12;
let gridRows = 16;

let mosaic = { x: 0, y: 0, w: 0, h: 0, ox: 0, oy: 0, cell: 0 };

// Analysis resolution (keep small)
const ANALYZE_W = 96;
const ANALYZE_H = 72;

// Motion
let motionThreshold = 26;
let triggerMultiplier = 2.2;
let flipSpeed = 0.14;

// Palette update throttle (keeps it lighter)
const PAL_EVERY_N_FRAMES = 6;

// Per-cell state
let cells = [];

// ---------------- SETUP ----------------
function setup() {
  pixelDensity(1);
  createCanvas(windowWidth, windowHeight);
  noSmooth();

  cap = createCapture({ video: { facingMode: "environment" }, audio: false });
  cap.size(640, 480);
  cap.hide();

  camSmall = createGraphics(ANALYZE_W, ANALYZE_H);
  camSmall.pixelDensity(1);
  camSmall.noSmooth();

  fileInput = createFileInput(handleFile);
  fileInput.position(12, 12);

  freezeBtn = makeBtn("Freeze", 12, 50, toggleFreeze);
  exportBtn = makeBtn("Export PNG", 12, 88, exportPNG);
  styleBtn(freezeBtn);
  styleBtn(exportBtn);

  // starter palette (replaced by extraction when running)
  palette = [
    color(25, 25, 25),
    color(245, 245, 245),
    color(230, 90, 90),
    color(90, 200, 140),
    color(90, 150, 235),
  ];

  recalcLayout();
}

// ---------------- DRAW ----------------
function draw() {
  clear();

  // --- SOURCE UPDATE ---
  if (!frozen) {
    if (liveCam) camSmall.image(cap, 0, 0, camSmall.width, camSmall.height);
    else if (uploadedImg) camSmall.image(uploadedImg, 0, 0, camSmall.width, camSmall.height);
  } else if (frozenFrame) {
    camSmall.image(frozenFrame, 0, 0);
  }

  camSmall.loadPixels();

  // --- PALETTE UPDATE (throttled, only when not frozen) ---
  if (!frozen && frameCount % PAL_EVERY_N_FRAMES === 0) {
    palette = extractPaletteKMeansFromPixels(camSmall, 5, 5, 600);
  }

  // --- MOTION + FLIPS (only when not frozen) ---
  if (!frozen) {
    triggerFlipsFromMotion();
    stepFlips();
    prevPixels = new Uint8ClampedArray(camSmall.pixels);
  }

  drawMosaic();
}

// ---------------- RESIZE (NEW) ----------------
function windowResized() {
  recalcLayout();
}

function recalcLayout() {
  resizeCanvas(windowWidth, windowHeight);

  // mosaic area (right side of UI)
  mosaic.x = UI_W + PAD;
  mosaic.y = PAD;
  mosaic.w = max(10, width - mosaic.x - PAD);
  mosaic.h = max(10, height - PAD * 2);

  mosaic.cell = circleDia + gap;

  // density-preserving: circleDia stays constant, grid count adapts
  gridCols = max(4, floor(mosaic.w / mosaic.cell));
  gridRows = max(4, floor(mosaic.h / mosaic.cell));

  // center grid inside mosaic area
  const usedW = gridCols * mosaic.cell;
  const usedH = gridRows * mosaic.cell;
  mosaic.ox = mosaic.x + (mosaic.w - usedW) * 0.5;
  mosaic.oy = mosaic.y + (mosaic.h - usedH) * 0.5;

  rebuildCells();
}

function rebuildCells() {
  const n = gridCols * gridRows;
  cells = new Array(n);
  for (let i = 0; i < n; i++) cells[i] = { flipping: false, flipT: 0 };
  prevPixels = null; // avoid mismatch after resize
}

// ---------------- UI ----------------
function makeBtn(label, x, y, fn) {
  const b = createButton(label);
  b.position(x, y);
  b.mousePressed(fn);
  return b;
}

function styleBtn(b) {
  b.style("padding", "10px 12px");
  b.style("border-radius", "999px");
  b.style("border", "1px solid rgba(0,0,0,0.15)");
  b.style("background", "white");
  b.style("font-family", "system-ui");
  b.style("font-size", "13px");
}

function toggleFreeze() {
  frozen = !frozen;

  if (frozen) {
    frozenFrame = createGraphics(ANALYZE_W, ANALYZE_H);
    frozenFrame.noSmooth();
    frozenFrame.image(camSmall, 0, 0);
    stopAllFlips();
    prevPixels = null;
    freezeBtn.html("Frozen");
  } else {
    frozenFrame = null;
    freezeBtn.html("Freeze");
  }
}

function handleFile(file) {
  if (file.type === "image") {
    loadImage(file.data, (img) => {
      uploadedImg = img;
      liveCam = false;
      if (!frozen) prevPixels = null;
    });
  }
}

// ---------------- CELLS ----------------
function stopAllFlips() {
  for (const c of cells) {
    c.flipping = false;
    c.flipT = 0;
  }
}

function triggerFlipsFromMotion() {
  if (!prevPixels) return;

  const trig = motionThreshold * triggerMultiplier;

  for (let gy = 0; gy < gridRows; gy++) {
    for (let gx = 0; gx < gridCols; gx++) {
      const i = gy * gridCols + gx;
      const cell = cells[i];
      if (cell.flipping) continue;

      // sample point in analysis buffer
      const u = (gx + 0.5) / gridCols;
      const v = (gy + 0.5) / gridRows;
      const ix = floor(u * camSmall.width);
      const iy = floor(v * camSmall.height);
      const idx = 4 * (iy * camSmall.width + ix);

      const r = camSmall.pixels[idx];
      const g = camSmall.pixels[idx + 1];
      const b = camSmall.pixels[idx + 2];

      const pr = prevPixels[idx];
      const pg = prevPixels[idx + 1];
      const pb = prevPixels[idx + 2];

      const diff = abs(r - pr) + abs(g - pg) + abs(b - pb);

      if (diff > trig) {
        cell.flipping = true;
        cell.flipT = 0;
      }
    }
  }
}

function stepFlips() {
  for (const cell of cells) {
    if (!cell.flipping) continue;
    cell.flipT += flipSpeed;
    if (cell.flipT >= 1) {
      cell.flipT = 0;
      cell.flipping = false;
    }
  }
}

// ---------------- RENDER ----------------
function drawMosaic() {
  stroke(255);
  strokeWeight(ring);

  camSmall.loadPixels();

  for (let gy = 0; gy < gridRows; gy++) {
    for (let gx = 0; gx < gridCols; gx++) {
      const i = gy * gridCols + gx;
      const cell = cells[i];

      // analysis sample
      const u = (gx + 0.5) / gridCols;
      const v = (gy + 0.5) / gridRows;
      const ix = floor(u * camSmall.width);
      const iy = floor(v * camSmall.height);
      const idx = 4 * (iy * camSmall.width + ix);

      const r = camSmall.pixels[idx];
      const g = camSmall.pixels[idx + 1];
      const b = camSmall.pixels[idx + 2];

      const [frontCol, backCol] = nearestTwoPaletteRGB(r, g, b);

      // flip visual
      const flipK = cell.flipping ? abs(cos(cell.flipT * PI)) : 1;
      const faceCol = (cell.flipping && cell.flipT > 0.5) ? backCol : frontCol;

      const cx = mosaic.ox + (gx + 0.5) * mosaic.cell;
      const cy = mosaic.oy + (gy + 0.5) * mosaic.cell;

      push();
      translate(cx, cy);
      scale(flipK, 1);
      fill(faceCol);
      circle(0, 0, circleDia);
      pop();
    }
  }
}

// ---------------- PALETTE ----------------
function nearestTwoPaletteRGB(r, g, b) {
  let best = palette[0], bestD = 1e18;
  let secondBest = palette[0], secondD = 1e18;

  for (const p of palette) {
    const dr = r - red(p);
    const dg = g - green(p);
    const db = b - blue(p);
    const d = dr * dr + dg * dg + db * db;

    if (d < bestD) {
      secondD = bestD; secondBest = best;
      bestD = d; best = p;
    } else if (d < secondD) {
      secondD = d; secondBest = p;
    }
  }
  return [best, secondBest];
}

function extractPaletteKMeansFromPixels(gfx, k, iters, samples) {
  const pts = [];
  const px = gfx.pixels;

  for (let i = 0; i < samples; i++) {
    const x = floor(random(gfx.width));
    const y = floor(random(gfx.height));
    const idx = 4 * (y * gfx.width + x);
    pts.push([px[idx], px[idx + 1], px[idx + 2]]);
  }

  let cents = [];
  for (let i = 0; i < k; i++) cents.push(pts[floor(random(pts.length))]);

  for (let t = 0; t < iters; t++) {
    const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);

    for (const p of pts) {
      let bi = 0, bd = 1e18;
      for (let i = 0; i < k; i++) {
        const dr = p[0] - cents[i][0];
        const dg = p[1] - cents[i][1];
        const db = p[2] - cents[i][2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bd) { bd = d; bi = i; }
      }
      sums[bi][0] += p[0];
      sums[bi][1] += p[1];
      sums[bi][2] += p[2];
      sums[bi][3] += 1;
    }

    for (let i = 0; i < k; i++) {
      if (sums[i][3] > 0) {
        cents[i] = [
          sums[i][0] / sums[i][3],
          sums[i][1] / sums[i][3],
          sums[i][2] / sums[i][3],
        ];
      }
    }
  }

  return cents.map((c) => color(c[0], c[1], c[2]));
}

// ---------------- EXPORT ----------------
function exportPNG() {
  const outW = 1080;
  const outH = 1440;

  const pg = createGraphics(outW, outH);
  pg.clear();
  pg.noSmooth();

  const cell = circleDia + gap;
  const cols = max(4, floor(outW / cell));
  const rows = max(4, floor(outH / cell));
  const usedW = cols * cell;
  const usedH = rows * cell;
  const ox = (outW - usedW) * 0.5;
  const oy = (outH - usedH) * 0.5;

  camSmall.loadPixels();

  pg.stroke(255);
  pg.strokeWeight(ring * 2.2);

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const u = (gx + 0.5) / cols;
      const v = (gy + 0.5) / rows;
      const ix = floor(u * camSmall.width);
      const iy = floor(v * camSmall.height);
      const idx = 4 * (iy * camSmall.width + ix);

      const r = camSmall.pixels[idx];
      const g = camSmall.pixels[idx + 1];
      const b = camSmall.pixels[idx + 2];

      const frontCol = nearestTwoPaletteRGB(r, g, b)[0];

      const cx = ox + (gx + 0.5) * cell;
      const cy = oy + (gy + 0.5) * cell;

      pg.fill(frontCol);
      pg.circle(cx, cy, circleDia);
    }
  }

  save(pg, "circle-mosaic.png");
}