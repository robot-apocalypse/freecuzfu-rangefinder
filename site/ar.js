// AR mode: WebXR hit-test + a minimal hand-rolled WebGL renderer to place
// two points in real-world space and draw the line + distance between them.
// Chrome/Edge/Samsung Internet on Android only (ARCore-backed) — feature-
// detected below, so this is a no-op everywhere else (iOS Safari, Firefox,
// desktop). See CLAUDE.md / conversation notes for why.
(function () {
  const arBtn = document.getElementById('ar-btn');
  if (!arBtn) return;

  const overlay = document.getElementById('ar-overlay');
  const statusEl = document.getElementById('ar-status');
  const distanceEl = document.getElementById('ar-distance');
  const unitBtn = document.getElementById('ar-unit-btn');
  const resetBtn = document.getElementById('ar-reset-btn');
  const exitBtn = document.getElementById('ar-exit-btn');

  let session = null;
  let gl = null;
  let refSpace = null;
  let hitTestSource = null;
  let points = []; // up to 2 {x,y,z} world-space points, meters
  let reticlePos = null;
  let program, posLoc, matLoc, colorLoc;
  let unit = 'm'; // synced from the main view's shared setting, see syncUnit()

  const RETICLE_COLOR = [0.22, 0.74, 0.97, 1.0];
  const POINT_COLOR = [0.22, 0.74, 0.97, 1.0];
  const LINE_COLOR = [1.0, 1.0, 1.0, 0.9];

  (async function checkSupport() {
    if (!navigator.xr) return;
    try {
      const supported = await navigator.xr.isSessionSupported('immersive-ar');
      if (supported) arBtn.hidden = false;
    } catch (_) {
      // leave hidden — treat any error as unsupported
    }
  }());

  arBtn.addEventListener('click', startAR);
  resetBtn.addEventListener('click', () => { points = []; updateStatus(); });
  exitBtn.addEventListener('click', () => { if (session) session.end(); });
  unitBtn.addEventListener('click', () => {
    unit = unit === 'm' ? 'ft' : 'm';
    unitBtn.textContent = unit;
    if (window.rangefinderSync) window.rangefinderSync.setUnit(unit);
    updateStatus();
  });

  // Buttons live inside the dom-overlay, but a tap on them also lands on
  // the AR view underneath unless explicitly suppressed — otherwise every
  // button press doubles as a point placement. See
  // https://immersive-web.github.io/dom-overlay/#beforexrselect
  overlay.addEventListener('beforexrselect', (e) => {
    if (e.target.closest('button')) e.preventDefault();
  });

  function syncUnit() {
    unit = (window.rangefinderSync && window.rangefinderSync.getUnit()) || 'm';
    unitBtn.textContent = unit;
  }

  function formatDistance(m) {
    if (unit === 'ft') return (m * 3.28084).toFixed(2) + ' ft';
    return m < 1 ? Math.round(m * 100) + ' cm' : m.toFixed(2) + ' m';
  }

  function updateStatus() {
    if (points.length < 2) {
      statusEl.textContent = points.length === 0
        ? 'Tap to place the first point'
        : 'Tap to place the second point';
      distanceEl.hidden = true;
    } else {
      const [a, b] = points;
      statusEl.textContent = 'Distance';
      distanceEl.textContent = formatDistance(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
      distanceEl.hidden = false;
    }
  }

  async function startAR() {
    if (!navigator.xr) return;
    try {
      session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test'],
        optionalFeatures: ['dom-overlay'],
        domOverlay: { root: overlay },
      });
    } catch (err) {
      alert('Could not start AR: ' + (err && err.message ? err.message : err));
      return;
    }

    if (!session.domOverlayState) {
      // Overlay UI (buttons, distance readout) can't render — nothing to
      // safely fall back to for showing the result, so bail out cleanly
      // rather than start a session the user can't see or control.
      await session.end();
      alert("This browser doesn't support the on-screen AR controls this tool needs.");
      return;
    }

    points = [];
    reticlePos = null;
    syncUnit();
    overlay.hidden = false;
    updateStatus();

    const canvas = document.createElement('canvas');
    gl = canvas.getContext('webgl', { xrCompatible: true, alpha: true });
    await gl.makeXRCompatible();
    initGL();

    session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
    refSpace = await session.requestReferenceSpace('local');
    const viewerSpace = await session.requestReferenceSpace('viewer');
    hitTestSource = await session.requestHitTestSource({ space: viewerSpace });

    session.addEventListener('select', onSelect);
    session.addEventListener('end', onSessionEnd);
    session.requestAnimationFrame(onXRFrame);
  }

  function onSelect() {
    if (!reticlePos) return;
    if (points.length >= 2) points = [];
    points.push(reticlePos);
    updateStatus();
  }

  function onSessionEnd() {
    overlay.hidden = true;
    if (hitTestSource) { hitTestSource.cancel(); hitTestSource = null; }
    session = null;
    gl = null;
    points = [];
    reticlePos = null;
  }

  function initGL() {
    const vsSrc = `
      attribute vec3 aPos;
      uniform mat4 uMat;
      void main() {
        gl_Position = uMat * vec4(aPos, 1.0);
        gl_PointSize = 16.0;
      }
    `;
    const fsSrc = `
      precision mediump float;
      uniform vec4 uColor;
      void main() {
        gl_FragColor = uColor;
      }
    `;
    program = createProgram(vsSrc, fsSrc);
    posLoc = gl.getAttribLocation(program, 'aPos');
    matLoc = gl.getUniformLocation(program, 'uMat');
    colorLoc = gl.getUniformLocation(program, 'uColor');
  }

  function createProgram(vsSrc, fsSrc) {
    function compile(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s);
        gl.deleteShader(s);
        throw new Error(log);
      }
      return s;
    }
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(p));
    }
    return p;
  }

  // Column-major 4x4 multiply: out = a * b (matches WebGL's uniformMatrix4fv layout).
  function mul4(a, b) {
    const out = new Float32Array(16);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
        out[c * 4 + r] = sum;
      }
    }
    return out;
  }

  function drawVerts(vpMat, pts, color, mode) {
    if (!pts.length) return;
    const verts = new Float32Array(pts.length * 3);
    pts.forEach((p, i) => { verts[i * 3] = p.x; verts[i * 3 + 1] = p.y; verts[i * 3 + 2] = p.z; });
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.useProgram(program);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 0, 0);
    gl.uniformMatrix4fv(matLoc, false, vpMat);
    gl.uniform4fv(colorLoc, color);
    gl.drawArrays(mode, 0, pts.length);
    gl.deleteBuffer(buf);
  }

  function onXRFrame(time, frame) {
    session.requestAnimationFrame(onXRFrame);

    if (hitTestSource) {
      const hits = frame.getHitTestResults(hitTestSource);
      reticlePos = hits.length > 0
        ? hits[0].getPose(refSpace).transform.position
        : null;
    }

    const pose = frame.getViewerPose(refSpace);
    if (!pose) return;

    const glLayer = session.renderState.baseLayer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, glLayer.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    for (const view of pose.views) {
      const vp = glLayer.getViewport(view);
      gl.viewport(vp.x, vp.y, vp.width, vp.height);
      const vpMat = mul4(view.projectionMatrix, view.transform.inverse.matrix);

      if (points.length === 2) drawVerts(vpMat, points, LINE_COLOR, gl.LINES);
      if (points.length > 0) drawVerts(vpMat, points, POINT_COLOR, gl.POINTS);
      if (reticlePos && points.length < 2) drawVerts(vpMat, [reticlePos], RETICLE_COLOR, gl.POINTS);
    }
  }
}());
