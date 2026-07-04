/**
 * scene3d.js — in-browser three.js Scenes Studio for the engineering-twin explorer.
 *
 * ES module: loads the gdsfactory-exported GLB (nanobeam.glb), mounts it in
 * the node inspector, links bidirectionally with the Twin Graph, and colors
 * each mesh by the status of its linked twin node.
 *
 * Exposes:
 *   window.mountScene(container, glbUrl, opts)  — called by explorer.js (non-module)
 *   window.__scene = { ready, parts, select, statusColor, screenPos,
 *                       setLayers, setField, highlightCoupler,
 *                       layerCount, fieldOn }
 *
 * opts:
 *   statusOf(nodeId) -> status string | null   — read twin node status
 *   onPick(nodeId)                             — called when user clicks a mesh
 *   layers      {bool}   — show SOI layer stack on mount (default false)
 *   field       {string} — field image URL to show on mount (default null)
 *   highlightCoupler {bool} — highlight evanescent coupler region (default false)
 *   focus       {string} — node id to frame camera on (default null = whole device)
 *
 * SOI stack real dims (from spec):
 *   cladding SiO₂  ~1 µm above device   (pale blue, semi-transparent)
 *   device Si      220 nm = 0.22 µm      (the GLB lives here)
 *   BOX SiO₂       ~2 µm below device   (pale blue, semi-transparent)
 *   substrate Si   ~3 µm below BOX      (grey)
 * Bus waveguide: 700 nm wide.
 * Coupler gap (bus → cavity): 243.8 nm.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

// Mesh name → twin node id mapping (GLB has geometry_0=bus, geometry_1=cavity)
// GLB mesh-name <-> twin node-id map comes FROM THE GRAPH (opts.meshMap, sourced from the
// system node's node.scene.meshMap) — no hardcoded device geometry lives here.

const STATUS_COLORS = {
  pass: 0x37b24d,
  fail: 0xe03131,
  pending: 0xfab005,
};
// Neutral Si blue used when status is unknown/null
const SI_BLUE = 0x1565c0;
const SI_BLUE_ALT = 0xb71c1c; // red-tinted for cavity when no status

function statusToColor(status) {
  if (status && STATUS_COLORS[status] !== undefined) return STATUS_COLORS[status];
  return null; // caller supplies per-mesh default
}

// ---------------------------------------------------------------------------
// scale ruler overlay
// Renders a bottom-left scale bar + an X/Z axis ruler with nm tick marks,
// rendered with yellow ticks on a dark background.
// All dimensions are in device µm (matched to the GLB coordinate space).
// ---------------------------------------------------------------------------
class ScaleRuler {
  constructor(container) {
    this._container = container;
    this._el = null;
    this._visible = true;
  }

  // Create the ruler DOM overlay and attach it to the scene container.
  // camera / renderer are used to project 3D ruler end-points to screen coords.
  mount(camera, renderer, bbox) {
    if (this._el) this.destroy();

    // Determine a nice round scale-bar length in µm (device is ~19 µm long)
    const devX = bbox.max.x - bbox.min.x;   // µm
    const devZ = bbox.max.z - bbox.min.z;   // µm

    // Pick largest power-of-10 × {1,2,5} that fits in ~25% of the device width
    const scaleTarget = devX * 0.25;
    const exp = Math.floor(Math.log10(scaleTarget));
    const base = Math.pow(10, exp);
    let scaleUm = base;
    for (const f of [5, 2, 1]) {
      if (f * base <= scaleTarget) { scaleUm = f * base; break; }
    }
    const scaleNm = Math.round(scaleUm * 1000);
    const scaleLabel = scaleNm >= 1000
      ? `${(scaleNm / 1000).toFixed(scaleNm % 1000 === 0 ? 0 : 1)} µm`
      : `${scaleNm} nm`;

    this._scaleUm = scaleUm;
    this._scaleLabel = scaleLabel;
    this._bbox = bbox;
    this._camera = camera;
    this._renderer = renderer;

    // Build the DOM overlay
    const el = document.createElement("div");
    el.className = "s3d-ruler-overlay";
    el.style.cssText = [
      "position:absolute", "bottom:12px", "left:12px", "z-index:12",
      "pointer-events:none", "user-select:none",
    ].join(";");
    el.innerHTML = this._buildHTML(scaleUm, scaleLabel, devX, devZ);
    this._container.style.position = this._container.style.position || "relative";
    this._container.appendChild(el);
    this._el = el;
  }

  _buildHTML(scaleUm, scaleLabel, devX, devZ) {
    // Scale bar: a horizontal bar whose pixel width we set via CSS, with nm label.
    // The scale is purely decorative in screen-space — we display the physical length.
    // Tick rulers for X and Z axes show device span.
    const xSpanNm = Math.round(devX * 1000);
    const zSpanNm = Math.round(devZ * 1000);
    const xLabel = xSpanNm >= 1000 ? `${(xSpanNm/1000).toFixed(1)} µm` : `${xSpanNm} nm`;
    const zLabel = zSpanNm >= 1000 ? `${(zSpanNm/1000).toFixed(2)} µm` : `${zSpanNm} nm`;

    // Number of ticks for X (every scaleUm), capped for readability
    const nTicksX = Math.min(Math.round(devX / scaleUm) + 1, 20);
    const nTicksZ = Math.min(Math.round(devZ / scaleUm * 5) + 1, 8);  // Z is thin

    // X axis ticks HTML
    let xTicks = "";
    for (let i = 0; i <= nTicksX; i++) {
      const pct = (i / nTicksX) * 100;
      const val = Math.round(i * scaleUm * 1000 * (devX / (nTicksX * scaleUm)));
      const lbl = val >= 1000 ? `${(val/1000).toFixed(1)}µ` : `${val}`;
      xTicks += `<div class="kl-tick-x" style="left:${pct.toFixed(1)}%">` +
                `<div class="kl-tick-mark"></div>` +
                `<div class="kl-tick-lbl">${lbl}</div></div>`;
    }

    return `
    <div class="kl-ruler-root">
      <!-- Scale bar -->
      <div class="kl-scalebar">
        <div class="kl-scalebar-bar"></div>
        <div class="kl-scalebar-lbl">${scaleLabel}</div>
      </div>
      <!-- X axis ruler -->
      <div class="kl-axis-ruler kl-axis-x">
        <div class="kl-axis-label">x</div>
        <div class="kl-tick-track">${xTicks}</div>
        <div class="kl-axis-span">${xLabel}</div>
      </div>
      <!-- Dimension annotations -->
      <div class="kl-dim-row">
        <div class="kl-dim-chip kl-dim-wg">W = 700 nm</div>
        <div class="kl-dim-chip kl-dim-h">H = 220 nm</div>
        <div class="kl-dim-chip kl-dim-z">z span: ${zLabel}</div>
      </div>
    </div>`;
  }

  // Re-project the scale bar to the CURRENT camera so it tracks zoom (issue: the bar
  // was built once and never updated, so it didn't scale as the user zoomed in/out).
  // Picks a nice round physical length (1/2/5 × 10ⁿ) whose on-screen width is ~targetPx,
  // then sets the bar's pixel width + label. Call on every camera change.
  update() {
    if (!this._el || !this._camera || !this._renderer || !this._bbox) return;
    const bar = this._el.querySelector(".kl-scalebar-bar");
    const lbl = this._el.querySelector(".kl-scalebar-lbl");
    if (!bar || !lbl) return;
    const dom = this._renderer.domElement;
    const wPx = dom.clientWidth || dom.width;
    if (!wPx) return;
    // screen pixels per device µm: project a 1 µm world-X segment at the device centre
    const c = this._bbox.getCenter(new THREE.Vector3());
    const c1 = c.clone(); c1.x += 1;
    const pxPerUm = Math.abs(c1.project(this._camera).x - c.clone().project(this._camera).x) * (wPx / 2);
    if (!isFinite(pxPerUm) || pxPerUm <= 0) return;
    const targetUm = 84 / pxPerUm;            // aim for an ~84px bar
    const base = Math.pow(10, Math.floor(Math.log10(targetUm)));
    let niceUm = base;
    for (const f of [5, 2, 1]) { if (f * base <= targetUm) { niceUm = f * base; break; } }
    const nm = Math.round(niceUm * 1000);
    this._scaleUm = niceUm;
    bar.style.width = Math.max(8, Math.round(niceUm * pxPerUm)) + "px";
    lbl.textContent = nm >= 1000 ? `${(nm / 1000).toFixed(nm % 1000 === 0 ? 0 : 1)} µm` : `${nm} nm`;
  }

  setVisible(v) {
    this._visible = !!v;
    if (this._el) this._el.style.display = this._visible ? "" : "none";
  }

  destroy() {
    if (this._el && this._el.parentNode) this._el.parentNode.removeChild(this._el);
    this._el = null;
  }
}

// ---------------------------------------------------------------------------
// Inject ruler CSS (once per module load)
// ---------------------------------------------------------------------------
(function _injectRulerCSS() {
  if (document.getElementById("s3d-ruler-css")) return;
  const style = document.createElement("style");
  style.id = "s3d-ruler-css";
  style.textContent = `
/* scale ruler overlay for scene3d */
.s3d-ruler-overlay { font-family: ui-monospace, Menlo, monospace; font-size: 10px; color: #f0e68c; }
.kl-ruler-root { display: flex; flex-direction: column; gap: 5px; }

/* Scale bar */
.kl-scalebar { display: flex; align-items: center; gap: 7px; }
.kl-scalebar-bar {
  width: 80px; height: 6px;
  background: linear-gradient(90deg, #f0e68c 0 4px, transparent 4px,
    transparent calc(100% - 4px), #f0e68c calc(100% - 4px));
  border-top: 2px solid #f0e68c; border-bottom: 2px solid #f0e68c;
  position: relative;
}
.kl-scalebar-bar::before, .kl-scalebar-bar::after {
  content: ""; position: absolute; top: -4px; width: 2px; height: 12px;
  background: #f0e68c;
}
.kl-scalebar-bar::before { left: 0; }
.kl-scalebar-bar::after  { right: 0; }
.kl-scalebar-lbl { color: #f0e68c; font-size: 10px; white-space: nowrap; }

/* X axis ruler */
.kl-axis-ruler {
  background: rgba(14,17,22,0.82); border: 1px solid #3a3a1a;
  border-radius: 4px; padding: 3px 6px 2px; min-width: 220px;
}
.kl-axis-label { font-size: 9px; color: #b8a830; text-transform: uppercase; letter-spacing: .08em; margin-bottom: 1px; }
.kl-tick-track { position: relative; height: 22px; width: 200px; }
.kl-tick-x { position: absolute; top: 0; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; }
.kl-tick-mark { width: 1px; height: 8px; background: #f0e68c; }
.kl-tick-lbl { font-size: 9px; color: #d4c96a; margin-top: 1px; white-space: nowrap; }
.kl-axis-span { font-size: 9px; color: #8b7d1a; margin-top: 2px; }

/* Dimension chips */
.kl-dim-row { display: flex; gap: 5px; flex-wrap: wrap; }
.kl-dim-chip {
  padding: 2px 7px; border-radius: 3px; font-size: 9px;
  border: 1px solid; white-space: nowrap;
}
.kl-dim-wg  { background: rgba(21,101,192,.25); border-color: #1565c0; color: #90caf9; }
.kl-dim-h   { background: rgba(38,166,154,.20); border-color: #26a69a; color: #80cbc4; }
.kl-dim-z   { background: rgba(240,176,5,.12);  border-color: #f0b005; color: #f0e68c; }

/* Field inset panel (existing, unchanged) */
.s3d-field-hdr { font-size: 10px; color: #8b949e; margin-bottom: 4px; }
.s3d-field-img { width: 100%; border-radius: 4px; display: block; }
`;
  document.head.appendChild(style);
})();

// Guard: dispose a previous scene if re-mounted into the same container
const _disposers = new WeakMap();
let _activeDispose = null;   // the single live scene's disposer (only one scene is mounted at a time)

// ---- SOI layer-stack geometry (real proportions, µm-scale matching GLB device layer) ----
// The GLB nanobeam extent is ~19 µm long × 0.7 µm wide × 0.22 µm thick.
// We scale the slab planes to the device footprint (x,y) and add real-proportion z-offsets.
const LAYER_DEFS = [
  // { label, color (hex), opacity, dzCenter (µm from device mid), thickness (µm) }
  { label: "SiO₂ cladding (~1 µm)",  color: 0x90caf9, opacity: 0.13, dzCenter:  0.61, thickness: 1.00 },
  { label: "Si device (220 nm)",      color: 0x4dabf7, opacity: 0.07, dzCenter:  0.00, thickness: 0.22 },
  { label: "SiO₂ BOX (~2 µm)",       color: 0x82b1ff, opacity: 0.12, dzCenter: -1.11, thickness: 2.00 },
  { label: "Si substrate (~3 µm)",    color: 0x607d8b, opacity: 0.20, dzCenter: -3.61, thickness: 3.00 },
];

// ---- Evanescent coupler gap: from spec, gap = 243.8 nm ----
const COUPLER_GAP_UM = 0.2438;

window.mountScene = function mountScene(container, glbUrl, opts) {
  opts = opts || {};
  const statusOf = opts.statusOf || (() => null);
  const onPick = opts.onPick || (() => {});
  const onHover = opts.onHover || (() => {});
  // New optional features (all default off for backward compat)
  const initLayers    = !!opts.layers;
  const initField     = opts.field || null;   // image url or null
  const initCoupler   = !!opts.highlightCoupler;
  const focusNodeId   = opts.focus || null;   // nodeId to frame
  const meshMap       = opts.meshMap || {};   // GLB mesh-name -> node-id (from node.scene.meshMap)
  const nodeToMesh    = Object.fromEntries(Object.entries(meshMap).map(([m, n]) => [n, m]));
  const partColors    = opts.partColors || {}; // node-id -> hex color (from node.scene.color)

  // Dispose ANY previous scene before mounting a new one. The inspector is rebuilt on every
  // show(), so the old #scene3d-host is a DIFFERENT element — disposing only THIS container would
  // leak the prior WebGL context ("Too many active WebGL contexts. Oldest context will be lost").
  // Only one scene is ever live at a time, so tear the prior renderer down here.
  if (_activeDispose) { try { _activeDispose(); } catch (_) {} _activeDispose = null; }
  if (_disposers.has(container)) {
    try { _disposers.get(container)(); } catch (_) {}
    _disposers.delete(container);
  }

  // ---- Expose a placeholder immediately (ready=false) ----
  window.__scene = {
    ready: false, parts: {}, select: () => {}, statusColor: () => SI_BLUE, screenPos: () => null,
    setLayers: () => {}, setField: () => {}, highlightCoupler: () => {},
    layerCount: () => 0, fieldOn: () => false,
  };

  // ---- Renderer ----
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch (e) {
    console.warn("[scene3d] WebGL unavailable:", e);
    return; // leave the fallback <img> visible
  }
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(container.clientWidth || 400, container.clientHeight || 300);
  renderer.setClearColor(0x0e1116, 1);
  container.appendChild(renderer.domElement);

  // ---- Scene + camera ----
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    45,
    (container.clientWidth || 400) / (container.clientHeight || 300),
    0.0001,
    1000
  );
  camera.position.set(0, 0, 10);

  // ---- Lights ----
  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
  dirLight.position.set(5, 10, 8);
  scene.add(dirLight);

  // ---- Controls ----
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;

  // ---- Raycaster for picking ----
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let pickableMeshes = [];

  renderer.domElement.addEventListener("click", (ev) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(pickableMeshes);
    if (!hits.length) return;
    const mesh = hits[0].object;
    const nodeId = mesh.userData.nodeId;
    if (nodeId) onPick(nodeId);
  });

  // ---- Hover detection (mousemove) ----
  let _hovered = null;
  const onMouseMove = (ev) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(pickableMeshes);
    const nodeId = hits.length ? hits[0].object.userData.nodeId : null;
    if (nodeId !== _hovered) {
      _hovered = nodeId;
      onHover(nodeId);
    }
  };
  renderer.domElement.addEventListener("mousemove", onMouseMove);

  // ---- Parts map (filled after GLB load) ----
  const parts = {};

  // ---- Layer / field / coupler state (managed after GLB load sets bbox) ----
  let _layerMeshes = [];      // THREE.Mesh[] for layer slabs
  let _layersOn = false;
  let _fieldInset = null;     // DOM element for field image panel
  let _fieldUrl = null;
  let _fieldOpacity = 0.8;
  let _couplerMesh = null;    // THREE.Mesh for coupler highlight box
  let _couplerOn = false;

  // ---- scale ruler ----
  const _ruler = new ScaleRuler(container);
  let _rulerOn = true;   // on by default

  // Build semi-transparent SOI layer slabs using the GLB device footprint.
  // Called once after the GLB is loaded (we need bbox for x/y extent).
  function _buildLayers(bbox) {
    if (_layerMeshes.length) return; // already built
    const sx = bbox.max.x - bbox.min.x;  // device x-extent (µm)
    const sy = bbox.max.y - bbox.min.y;  // device y-extent (µm)
    const padX = sx * 0.15, padY = sy * 0.5;
    LAYER_DEFS.forEach((ld) => {
      const geo = new THREE.BoxGeometry(sx + padX * 2, sy + padY * 2, ld.thickness);
      const mat = new THREE.MeshStandardMaterial({
        color: ld.color, transparent: true, opacity: ld.opacity,
        roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      // Position: center x/y at device center, z at layer center
      const devCenterX = (bbox.min.x + bbox.max.x) / 2;
      const devCenterY = (bbox.min.y + bbox.max.y) / 2;
      const devMidZ    = (bbox.min.z + bbox.max.z) / 2;
      mesh.position.set(devCenterX, devCenterY, devMidZ + ld.dzCenter);
      mesh.userData.isLayer = true;
      mesh.userData.layerLabel = ld.label;
      _layerMeshes.push(mesh);
    });
  }

  // Show/hide layer slabs
  function setLayers(on) {
    _layersOn = !!on;
    _layerMeshes.forEach((m) => {
      if (_layersOn) { if (!m.parent) scene.add(m); }
      else { scene.remove(m); }
    });
  }

  // Place/remove EM-field image as a DOM inset panel pinned to the scene container.
  // We use a styled DOM overlay panel (avoids matplotlib border rendering artifacts in
  // Three.js texture and works reliably across WebGL implementations).
  function setField(url, plane) {
    // Remove existing inset
    if (_fieldInset && _fieldInset.parentNode) _fieldInset.parentNode.removeChild(_fieldInset);
    _fieldInset = null;
    _fieldUrl = url || null;
    if (!_fieldUrl) return;

    const panel = document.createElement("div");
    panel.className = "s3d-field-inset";
    const planeLabel = (plane === "xz" || (url && url.includes("xz"))) ? "xz cross-section" : "xy in-plane";
    panel.innerHTML =
      `<div class="s3d-field-hdr">EM field — FDTD |E| (${planeLabel} slice)</div>` +
      `<img src="${url.replace(/"/g, "&quot;")}" class="s3d-field-img" style="opacity:${_fieldOpacity}">`;
    // Pin to top-right corner inside the scene host container
    container.style.position = container.style.position || "relative";
    panel.style.cssText =
      "position:absolute;top:8px;right:8px;z-index:10;width:220px;max-width:38%;" +
      "background:rgba(14,17,22,0.88);border:1px solid #2d333b;border-radius:8px;" +
      "padding:6px 8px;pointer-events:none;";
    container.appendChild(panel);
    _fieldInset = panel;
  }

  // Set field panel opacity
  function setFieldOpacity(val) {
    _fieldOpacity = Math.max(0.05, Math.min(1, val));
    if (_fieldInset) {
      const img = _fieldInset.querySelector(".s3d-field-img");
      if (img) img.style.opacity = _fieldOpacity;
    }
  }

  // Build + show coupler highlight box between bus and cavity meshes
  function _buildCouplerMesh(bbox) {
    if (_couplerMesh) return;
    // The coupler gap lies approximately at the center of the device in x,
    // between the bus (geometry_0) and cavity (geometry_1) in y.
    // Bus: 700 nm wide, centered near y=0; cavity beam below/above.
    // We approximate: place a box at device center, width=gap+margin, height=bus_width, z=device_thickness.
    const cx = (bbox.min.x + bbox.max.x) / 2;
    const cy = (bbox.min.y + bbox.max.y) / 2;
    const cz = (bbox.min.z + bbox.max.z) / 2;
    const devZ = bbox.max.z - bbox.min.z;
    // Coupler box: ~5 µm section at center, gap width ~0.7 µm, device thick
    const geo = new THREE.BoxGeometry(5.0, COUPLER_GAP_UM + 0.7, devZ * 1.2);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffd600, transparent: true, opacity: 0.22,
      roughness: 0.5, metalness: 0.0, side: THREE.DoubleSide, depthWrite: false,
    });
    _couplerMesh = new THREE.Mesh(geo, mat);
    _couplerMesh.position.set(cx, cy, cz);
    _couplerMesh.userData.isCoupler = true;
  }

  function highlightCoupler(on) {
    if (on === undefined) on = true;
    _couplerOn = !!on;
    if (_couplerOn) { if (_couplerMesh && !_couplerMesh.parent) scene.add(_couplerMesh); }
    else { if (_couplerMesh) scene.remove(_couplerMesh); }
  }

  // Frame camera for a specific node / focus context (called after GLB load + center)
  function _frameFocus(focusId, bbox, maxDim) {
    const frameDim = Math.min(maxDim, 6.0);
    const dist = frameDim * 1.35;
    camera.up.set(0, 0, 1);
    // Frame the focus node's MESH if it has one (DATA-DERIVED — no node-id literals); else the
    // whole device. parts is keyed by node id and/or GLB mesh name (via nodeToMesh from the graph).
    const _fmesh = focusId && (parts[focusId] || parts[nodeToMesh[focusId]]);
    if (_fmesh && _fmesh.geometry) {
      if (!_fmesh.geometry.boundingSphere) _fmesh.geometry.computeBoundingSphere();
      const r = _fmesh.geometry.boundingSphere.radius;
      const ctr = _fmesh.geometry.boundingSphere.center.clone();
      _fmesh.localToWorld(ctr);
      const d = Math.max(r * 2.7, 3.0);
      camera.position.set(ctr.x + d * 0.33, ctr.y - d * 0.68, ctr.z + d * 0.6);
      controls.target.copy(ctr);
    } else {
      // whole device — wider view
      const fullDist = Math.max(maxDim, 10) * 1.0;
      camera.position.set(fullDist * 0.4, -fullDist * 0.8, fullDist * 0.55);
      controls.target.set(0, 0, 0);
    }
    camera.near = 0.01;
    camera.far = maxDim * 100;
    camera.updateProjectionMatrix();
    controls.update();
  }

  // ---- screenPos(nodeId): project mesh bounding-sphere center to canvas pixels ----
  function screenPos(nodeId) {
    const mesh = parts[nodeId];
    if (!mesh || !mesh.geometry) return null;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    const v = mesh.geometry.boundingSphere.center.clone();
    mesh.localToWorld(v);
    v.project(camera);           // -> NDC
    if (v.z > 1 || v.z < -1) return null;   // outside the camera frustum (near or far)
    const rect = renderer.domElement.getBoundingClientRect();
    return { x: (v.x * 0.5 + 0.5) * rect.width, y: (-v.y * 0.5 + 0.5) * rect.height };
  }

  // ---- Emissive pulse for selection highlight ----
  let _pulseTimeout = null;
  function _pulse(mesh) {
    if (!mesh || !mesh.material) return;
    const origEmissive = mesh.material.emissive ? mesh.material.emissive.clone() : new THREE.Color(0);
    const origIntensity = mesh.material.emissiveIntensity || 0;
    mesh.material.emissive = new THREE.Color(0xffffff);
    mesh.material.emissiveIntensity = 0.5;
    if (_pulseTimeout) clearTimeout(_pulseTimeout);
    _pulseTimeout = setTimeout(() => {
      if (mesh.material) {
        mesh.material.emissive = origEmissive;
        mesh.material.emissiveIntensity = origIntensity;
      }
    }, 600);
  }

  // ---- select(nodeId): highlight the mesh for a twin node ----
  function selectNode(nodeId) {
    const meshName = nodeToMesh[nodeId];
    if (!meshName || !parts[meshName]) return;
    _pulse(parts[meshName]);
  }

  // ---- statusColor(nodeId) ----
  function getStatusColor(nodeId) {
    const status = statusOf(nodeId);
    const c = statusToColor(status);
    if (c !== null) return c;
    const pc = partColors[nodeId];   // neutral color from node.scene.color (graph), else default
    return pc ? (typeof pc === "number" ? pc : parseInt(String(pc).replace("#", ""), 16)) : SI_BLUE;
  }

  // ---- Resize observer ----
  let _rafId = null;
  function animate() {
    _rafId = requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  }

  const resizeObs = new ResizeObserver(() => {
    const w = container.clientWidth || 400;
    const h = container.clientHeight || 300;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  });
  resizeObs.observe(container);

  // ---- Dispose function ----
  function dispose() {
    if (_rafId) cancelAnimationFrame(_rafId);
    resizeObs.disconnect();
    renderer.domElement.removeEventListener("mousemove", onMouseMove);
    renderer.domElement.removeEventListener("click", () => {});
    controls.dispose();
    renderer.dispose();
    try { renderer.forceContextLoss(); } catch (_) {}   // actually free the WebGL context now (dispose() alone may not)
    if (renderer.domElement.parentNode === container) {
      container.removeChild(renderer.domElement);
    }
    // Remove field inset panel
    if (_fieldInset && _fieldInset.parentNode) {
      _fieldInset.parentNode.removeChild(_fieldInset);
      _fieldInset = null;
    }
    // Remove ruler overlay
    _ruler.destroy();
  }
  _disposers.set(container, dispose);
  _activeDispose = dispose;

  // ---- Load GLB ----
  new GLTFLoader().load(
    glbUrl,
    (gltf) => {
      const model = gltf.scene;
      scene.add(model);

      // Walk meshes, map by name, color by status
      const meshList = [];
      let meshIdx = 0;
      model.traverse((obj) => {
        if (obj.isMesh) {
          // Use obj.name if meaningful, else fall back to geometry_N ordering
          const nameCand = obj.name && meshMap[obj.name] ? obj.name : `geometry_${meshIdx}`;
          const nodeId = meshMap[nameCand] || meshMap[`geometry_${meshIdx}`];
          meshIdx++;

          obj.userData.nodeId = nodeId || null;

          // Clone material so we can mutate per-mesh
          if (obj.material) {
            obj.material = obj.material.clone();
            obj.material.roughness = 0.4;
            obj.material.metalness = 0.15;
            const col = nodeId ? getStatusColor(nodeId) : SI_BLUE;
            obj.material.color = new THREE.Color(col);
            obj.material.emissive = new THREE.Color(0);
          }

          // Map by the glb mesh name (geometry_0, geometry_1, …)
          const keyName = obj.name || `geometry_${meshIdx - 1}`;
          parts[keyName] = obj;
          meshList.push(obj);
        }
      });
      pickableMeshes = meshList;

      // Also expose by node id for convenience
      for (const [meshName, mesh] of Object.entries(parts)) {
        const nid = meshMap[meshName];
        if (nid) parts[nid] = mesh;
      }

      // ---- Frame the device ----
      // Device is long & thin (~19µm × 0.7 × 0.22); frame with a 3/4 view
      const box = new THREE.Box3().setFromObject(model);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);

      // Center the model
      model.position.sub(center);

      // Recompute bbox after centering
      const bbox = new THREE.Box3().setFromObject(model);

      // Build optional features now that we have the device bbox
      _buildLayers(bbox);
      _buildCouplerMesh(bbox);

      // Mount scale ruler overlay; size it to the initial zoom and re-size it
      // on every camera change so the scale bar tracks zoom in/out.
      _ruler.mount(camera, renderer, bbox);
      _ruler.update();
      controls.addEventListener("change", () => { if (_rulerOn) _ruler.update(); });

      // Apply initial opts
      if (initLayers) setLayers(true);
      if (initField) setField(initField);
      if (initCoupler) highlightCoupler(true);
      if (opts.ruler === false) { _rulerOn = false; _ruler.setVisible(false); }

      // Frame per focus node (or default cavity framing)
      if (focusNodeId) {
        _frameFocus(focusNodeId, bbox, maxDim);
      } else {
        // Default: frame central cavity region
        const FRAME_UM = 6.0;
        const frameDim = Math.min(maxDim, FRAME_UM);
        const dist = frameDim * 1.35;
        camera.up.set(0, 0, 1);
        camera.position.set(dist * 0.35, -dist * 0.7, dist * 0.55);
        camera.near = 0.01;
        camera.far = maxDim * 100;
        camera.updateProjectionMatrix();
        controls.target.set(0, 0, 0);
        controls.update();
      }

      // Update __scene and set ready
      window.__scene = {
        ready: true,
        parts,
        select: selectNode,
        statusColor: getStatusColor,
        screenPos,
        // reframe the camera on a node post-mount (so re-opening the overlay with a different
        // per-node `focus` re-frames instead of silently ignoring it)
        focus: (nodeId) => { try { _frameFocus(nodeId, bbox, maxDim); } catch (_) {} },
        // New API
        setLayers,
        setField,
        setFieldOpacity,
        highlightCoupler,
        layerCount: () => _layerMeshes.length,
        fieldOn: () => _fieldUrl !== null && _fieldInset !== null,
        // scale ruler
        setRuler: (on) => {
          _rulerOn = on === undefined ? !_rulerOn : !!on;
          _ruler.setVisible(_rulerOn);
          if (_rulerOn) _ruler.update();   // resync to current zoom on re-show
        },
        rulerOn: () => _rulerOn,
      };

      // Start render loop
      animate();
    },
    undefined, // progress (not used)
    (err) => {
      console.warn("[scene3d] GLB load error:", err);
      // Leave fallback <img> visible; don't crash
    }
  );
};
