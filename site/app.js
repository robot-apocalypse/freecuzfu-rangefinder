// Rangefinder: distance = phone height / tan(tilt angle from horizontal).
// Tilt is derived from accelerationIncludingGravity's z-component (the
// device's camera-facing axis), which stays invariant under roll/rotation
// about that axis — so portrait/landscape and hand-roll don't corrupt it.
// A "calibrate" step records the elevation angle at a user-confirmed level
// pose and everything else is measured relative to that, so we never need
// to assume a hardware sign/bias convention.
(function () {
  const gate = document.getElementById('permission-gate');
  const gateError = document.getElementById('gate-error');
  const enableBtn = document.getElementById('enable-btn');
  const main = document.getElementById('main');
  const video = document.getElementById('camera');
  const heightInput = document.getElementById('height-input');
  const heightUnitLabel = document.getElementById('height-unit-label');
  const unitToggle = document.getElementById('unit-toggle');
  const calibrateBtn = document.getElementById('calibrate-btn');
  const distanceEl = document.getElementById('distance-value');
  const angleEl = document.getElementById('angle-value');
  const calibStatus = document.getElementById('calib-status');
  const logBtn = document.getElementById('log-btn');
  const logPanel = document.getElementById('log-panel');
  const logList = document.getElementById('log-list');
  const clearLogBtn = document.getElementById('clear-log-btn');

  const STORAGE_KEY = 'rangefinder-settings';
  const MIN_ANGLE_DEG = 1.5;

  let unit = 'm'; // 'm' (height in cm, distance in m) or 'ft' (height in in, distance in ft)
  let heightM = 1.4;
  let lastElevationRad = 0;
  let calibrationRad = null;
  let currentAngleDeg = 0;
  let currentDistanceM = null;
  let log = [];

  loadSettings();
  applyUnit();

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (saved.unit === 'm' || saved.unit === 'ft') unit = saved.unit;
      if (typeof saved.heightM === 'number' && saved.heightM > 0) heightM = saved.heightM;
    } catch {
      // ignore malformed storage
    }
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ unit, heightM }));
  }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function round2(n) { return Math.round(n * 100) / 100; }
  function metersToFeet(m) { return m * 3.28084; }
  function cmToMeters(cm) { return cm / 100; }
  function metersToCm(m) { return m * 100; }
  function inToMeters(inches) { return inches * 0.0254; }
  function metersToIn(m) { return m / 0.0254; }

  function applyUnit() {
    if (unit === 'm') {
      heightUnitLabel.textContent = 'Height (cm)';
      heightInput.value = Math.round(metersToCm(heightM) * 10) / 10;
      unitToggle.textContent = 'm';
    } else {
      heightUnitLabel.textContent = 'Height (in)';
      heightInput.value = Math.round(metersToIn(heightM) * 10) / 10;
      unitToggle.textContent = 'ft';
    }
    renderDistance();
    renderLog();
  }

  function formatDistance(m) {
    return unit === 'm' ? `${round2(m)} m` : `${round2(metersToFeet(m))} ft`;
  }

  unitToggle.addEventListener('click', () => {
    unit = unit === 'm' ? 'ft' : 'm';
    saveSettings();
    applyUnit();
  });

  heightInput.addEventListener('input', () => {
    const v = parseFloat(heightInput.value);
    if (!Number.isFinite(v) || v <= 0) return;
    heightM = unit === 'm' ? cmToMeters(v) : inToMeters(v);
    saveSettings();
    renderDistance();
  });

  enableBtn.addEventListener('click', async () => {
    gateError.hidden = true;
    try {
      await requestMotionPermission();
      await startCamera();
      gate.hidden = true;
      main.hidden = false;
      window.addEventListener('devicemotion', onMotion);
    } catch (err) {
      gateError.textContent = err.message || 'Camera and motion access are required.';
      gateError.hidden = false;
    }
  });

  async function requestMotionPermission() {
    if (typeof DeviceMotionEvent === 'undefined') {
      throw new Error('This device has no motion sensor.');
    }
    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      const result = await DeviceMotionEvent.requestPermission();
      if (result !== 'granted') throw new Error('Motion access denied.');
    }
  }

  async function startCamera() {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    video.srcObject = stream;
  }

  function onMotion(e) {
    const g = e.accelerationIncludingGravity;
    if (!g || g.z === null || g.z === undefined) return;
    const mag = Math.hypot(g.x || 0, g.y || 0, g.z || 0);
    if (mag < 0.1) return;

    lastElevationRad = Math.asin(clamp(g.z / mag, -1, 1));

    if (calibrationRad !== null) {
      currentAngleDeg = Math.abs(lastElevationRad - calibrationRad) * 180 / Math.PI;
      renderDistance();
    }
  }

  calibrateBtn.addEventListener('click', () => {
    calibrationRad = lastElevationRad;
    calibStatus.textContent = 'Calibrated — tilt down to aim at the target';
    renderDistance();
  });

  function renderDistance() {
    if (calibrationRad === null) {
      distanceEl.textContent = '—';
      angleEl.textContent = 'angle: —';
      logBtn.disabled = true;
      return;
    }

    angleEl.textContent = `angle: ${currentAngleDeg.toFixed(1)}°`;

    if (currentAngleDeg < MIN_ANGLE_DEG) {
      currentDistanceM = null;
      distanceEl.textContent = 'Tilt down to aim';
      logBtn.disabled = true;
      return;
    }

    const rad = currentAngleDeg * Math.PI / 180;
    currentDistanceM = heightM / Math.tan(rad);
    distanceEl.textContent = formatDistance(currentDistanceM);
    logBtn.disabled = false;
  }

  logBtn.addEventListener('click', () => {
    if (currentDistanceM === null) return;
    log.push({ id: Date.now(), distanceM: currentDistanceM, angleDeg: currentAngleDeg });
    renderLog();
  });

  clearLogBtn.addEventListener('click', () => {
    log = [];
    renderLog();
  });

  logList.addEventListener('click', (e) => {
    const btn = e.target.closest('.log-remove');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    log = log.filter((entry) => entry.id !== id);
    renderLog();
  });

  function renderLog() {
    logPanel.hidden = log.length === 0;
    logList.innerHTML = '';
    log.forEach((entry, i) => {
      const li = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${i + 1}. ${formatDistance(entry.distanceM)}`;
      const angle = document.createElement('span');
      angle.className = 'log-angle';
      angle.textContent = `${entry.angleDeg.toFixed(1)}°`;
      const remove = document.createElement('button');
      remove.className = 'log-remove';
      remove.dataset.id = String(entry.id);
      remove.setAttribute('aria-label', 'Remove');
      remove.textContent = '×';
      li.append(label, angle, remove);
      logList.appendChild(li);
    });
  }

  // Shared with ar.js so AR mode reads/writes the same unit preference
  // instead of drifting out of sync with its own copy.
  window.rangefinderSync = {
    getUnit: () => unit,
    setUnit: (u) => {
      if (u !== 'm' && u !== 'ft') return;
      unit = u;
      saveSettings();
      applyUnit();
    },
  };
}());

// PWA install
(function () {
  if (window.matchMedia('(display-mode: standalone)').matches) return;

  const btn = document.getElementById('install-btn');
  let prompt;

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  if (isIOS) {
    btn.textContent = '⊕ Install';
    btn.hidden = false;
    btn.addEventListener('click', () => alert('Tap the Share icon ⎋, then "Add to Home Screen".'));
    return;
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    prompt = e;
    btn.hidden = false;
  });

  window.addEventListener('appinstalled', () => { btn.hidden = true; prompt = null; });

  btn.addEventListener('click', async () => {
    if (!prompt) return;
    prompt.prompt();
    const { outcome } = await prompt.userChoice;
    if (outcome === 'accepted') btn.hidden = true;
    prompt = null;
  });
}());
