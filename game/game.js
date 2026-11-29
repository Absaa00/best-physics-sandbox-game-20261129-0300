// TumbleYard — game logic, toolbar, presets, rendering and screenshots.
// Original game: build with crates, balls, planks, wheels, balloons and
// bombs in a 2D physics sandbox; stack towers, drive rovers, snap bridges.
'use strict';

(function () {
  var P = TYPhysics;
  var W = 1280, H = 480;
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var toolbar = document.getElementById('toolbar');
  var statsEl = document.getElementById('stats');
  var toastEl = document.getElementById('toast');
  var captionEl = document.getElementById('shotCaption');
  var hintEl = document.getElementById('hint');

  var world = P.createWorld(W, H);

  // ------------------------------------------------------------------ state
  var state = {
    tool: 'drag',
    ghostAngle: 0,
    paused: false,
    sound: true,
    gravity: 1,
    mouse: { x: W / 2, y: 200, down: false },
    spring: null,       // { body, local, x, y }
    motorDir: 0,        // -1, 0, 1 from A/D or arrow keys
    carWheels: [],      // pin joints with motors
    partsBuilt: 0,
    jointsBroken: 0,
    collapses: 0,
    shot: null
  };

  var params = new URLSearchParams(window.location.search);
  if (params.get('shot')) state.shot = parseInt(params.get('shot'), 10) || null;

  // Seeded RNG for shot scenes (stable screenshots); Math.random in play.
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var rng = state.shot ? mulberry32(1000 + state.shot * 77) : Math.random;

  // ------------------------------------------------------------------ audio
  var AudioFX = {
    ctx: null, lastThud: 0,
    ensure: function () {
      if (!this.ctx) {
        try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { this.ctx = null; }
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    },
    noiseBuffer: function (dur) {
      var len = Math.floor(this.ctx.sampleRate * dur);
      var buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      var data = buf.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      return buf;
    },
    burst: function (dur, freq, gain, type) {
      if (!state.sound || !this.ctx) return;
      var t = this.ctx.currentTime;
      var src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer(dur);
      var filt = this.ctx.createBiquadFilter();
      filt.type = type || 'lowpass'; filt.frequency.value = freq;
      var g = this.ctx.createGain();
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      src.connect(filt); filt.connect(g); g.connect(this.ctx.destination);
      src.start(t); src.stop(t + dur + 0.02);
    },
    tone: function (from, to, dur, gain) {
      if (!state.sound || !this.ctx) return;
      var t = this.ctx.currentTime;
      var o = this.ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(from, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
      var g = this.ctx.createGain();
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g); g.connect(this.ctx.destination);
      o.start(t); o.stop(t + dur + 0.02);
    },
    thud: function (mag) {
      var now = performance.now();
      if (now - this.lastThud < 70) return;
      this.lastThud = now;
      this.burst(0.12, 320 + Math.min(900, mag * 8), Math.min(0.5, 0.08 + mag / 220));
    },
    crack: function () { this.burst(0.09, 2400, 0.3, 'highpass'); },
    pop: function () { this.tone(620, 180, 0.12, 0.3); },
    boom: function () { this.burst(0.5, 420, 0.7); this.tone(130, 38, 0.45, 0.5); },
    click: function () { this.tone(880, 660, 0.06, 0.12); }
  };

  // ------------------------------------------------------------------ parts
  var PALETTE = {
    crate: ['#e2725b', '#e8a13d', '#5b8dd9', '#63b06b'],
    ball: ['#ef4444', '#f59e0b', '#3b82f6', '#a855f7', '#10b981'],
    plank: ['#b07a3f', '#9c6a33', '#c08a4b'],
    wheel: ['#2b2f36', '#374151'],
    balloon: ['#f472b6', '#60a5fa', '#facc15', '#34d399'],
    bomb: ['#1f2937']
  };
  var paletteIdx = { crate: 0, ball: 0, plank: 0, balloon: 0 };

  function nextColor(kind) {
    var list = PALETTE[kind];
    var i = paletteIdx[kind] || 0;
    paletteIdx[kind] = (i + 1) % list.length;
    return list[i];
  }

  function isShell(b) {
    return b.kind === 'ground' || b.kind === 'wall' || b.kind === 'ceiling';
  }

  function spawnCrate(x, y) {
    var b = P.bodyBox(x, y, 58, 58, { color: nextColor('crate'), kind: 'crate', friction: 0.7, restitution: 0.05 });
    b.angle = state.ghostAngle;
    P.addBody(world, b);
    state.partsBuilt++;
    return b;
  }

  function spawnBall(x, y, r) {
    r = r || 24;
    var b = P.bodyCircle(x, y, r, { color: nextColor('ball'), kind: 'ball', friction: 0.4, restitution: 0.45 });
    P.addBody(world, b);
    state.partsBuilt++;
    return b;
  }

  function spawnPlank(x, y) {
    var b = P.bodyBox(x, y, 110, 14, { color: nextColor('plank'), kind: 'plank', friction: 0.65, restitution: 0.05 });
    b.angle = state.ghostAngle;
    P.addBody(world, b);
    state.partsBuilt++;
    return b;
  }

  function spawnWheel(x, y) {
    var w = P.bodyCircle(x, y, 24, { color: '#2b2f36', kind: 'wheel', friction: 0.9, restitution: 0.1 });
    P.addBody(world, w);
    state.partsBuilt++;
    // A wheel dropped onto a crate or plank pins itself to it: that is how
    // players bolt wheels onto chassis without a separate link tool.
    for (var i = 0; i < world.bodies.length; i++) {
      var b = world.bodies[i];
      if (b === w || b.dead || isShell(b)) continue;
      if (b.shape !== 'box') continue;
      if (Math.abs(w.x - b.x) < b.w / 2 + 10 && Math.abs(w.y - b.y) < b.h / 2 + 26) {
        var j = P.makePin(b, w, w.x, w.y, { motor: 0, maxTorque: 4, breakForce: 1600 });
        P.addJoint(world, j);
        state.carWheels.push(j);
        break;
      }
    }
    return w;
  }

  function spawnBalloon(x, y) {
    var b = P.bodyCircle(x, y, 26, {
      color: nextColor('balloon'), kind: 'balloon',
      gravityScale: -0.55, friction: 0.2, restitution: 0.3
    });
    P.addBody(world, b);
    state.partsBuilt++;
    return b;
  }

  function spawnBomb(x, y) {
    var b = P.bodyCircle(x, y, 20, { color: '#1f2937', kind: 'bomb', friction: 0.5, restitution: 0.1, fuse: 1.2 });
    P.addBody(world, b);
    state.partsBuilt++;
    return b;
  }

  function removePart(b) {
    if (isShell(b)) return;
    for (var i = 0; i < 10; i++) {
      world.particles.push({
        x: b.x, y: b.y, vx: (Math.random() - 0.5) * 240, vy: (Math.random() - 0.5) * 240 - 60,
        life: 0.4, maxLife: 0.4, size: 2 + Math.random() * 3, color: b.color
      });
    }
    P.removeBody(world, b);
  }

  // ------------------------------------------------------------------ presets
  function clearParts() {
    for (var i = world.bodies.length - 1; i >= 0; i--) {
      if (!isShell(world.bodies[i])) P.removeBody(world, world.bodies[i]);
    }
    world.joints.length = 0;
    state.carWheels.length = 0;
    world.particles.length = 0;
  }

  function presetTower(cx) {
    cx = cx || 640;
    var gy = world.groundY;
    var rows = [4, 3, 2, 1];
    for (var r = 0; r < rows.length; r++) {
      var n = rows[r];
      for (var i = 0; i < n; i++) {
        var x = cx + (i - (n - 1) / 2) * 60 + (rng() - 0.5) * 4;
        var y = gy - 29 - r * 60;
        spawnCrate(x, y);
      }
    }
    spawnBall(cx, gy - 29 - 4 * 60 - 26, 22);
  }

  function presetRover(x, y, withExtras) {
    x = x || 300; y = y || 380;
    if (withExtras === undefined) withExtras = true;
    var chassis = P.bodyBox(x, y, 132, 30, { color: '#5b8dd9', kind: 'crate', friction: 0.6 });
    P.addBody(world, chassis);
    var w1 = P.bodyCircle(x - 44, y + 32, 24, { color: '#2b2f36', kind: 'wheel', friction: 0.95 });
    var w2 = P.bodyCircle(x + 44, y + 32, 24, { color: '#2b2f36', kind: 'wheel', friction: 0.95 });
    P.addBody(world, w1); P.addBody(world, w2);
    var j1 = P.makePin(chassis, w1, w1.x, w1.y, { motor: 0, maxTorque: 5, breakForce: 4000 });
    var j2 = P.makePin(chassis, w2, w2.x, w2.y, { motor: 0, maxTorque: 5, breakForce: 4000 });
    P.addJoint(world, j1); P.addJoint(world, j2);
    state.carWheels.push(j1, j2);
    state.partsBuilt += 3;
    if (withExtras) {
      // A jump ramp on the right, and crates to clear.
      var ramp = P.bodyBox(980, 408, 220, 16, { fixed: true, angle: -0.32, color: '#8a6b46', kind: 'ramp' });
      P.addBody(world, ramp);
      spawnCrate(1120, world.groundY - 29);
      spawnCrate(1120, world.groundY - 89);
      spawnBall(1200, world.groundY - 24, 22);
    }
    return chassis;
  }

  function presetBridge(cx) {
    cx = cx || 640;
    var gy = world.groundY;
    var left = P.bodyBox(cx - 210, gy - 55, 56, 110, { fixed: true, color: '#8d99ae', kind: 'tower' });
    var right = P.bodyBox(cx + 210, gy - 55, 56, 110, { fixed: true, color: '#8d99ae', kind: 'tower' });
    P.addBody(world, left); P.addBody(world, right);
    var planks = [];
    for (var i = 0; i < 6; i++) {
      var p = P.bodyBox(cx - 175 + i * 70, gy - 118, 72, 14, { color: nextColor('plank'), kind: 'plank', friction: 0.7 });
      P.addBody(world, p);
      planks.push(p);
    }
    // Pin the deck together with breakable welds: overload it and it snaps.
    for (var k = 0; k < planks.length; k++) {
      var a = k === 0 ? left : planks[k - 1];
      var ax = k === 0 ? cx - 182 : planks[k - 1].x + 35;
      var j = P.makeWeld(a, planks[k], ax, gy - 118, { breakForce: 3000 });
      P.addJoint(world, j);
    }
    var jEnd = P.makeWeld(planks[5], right, cx + 182, gy - 118, { breakForce: 3000 });
    P.addJoint(world, jEnd);
    state.partsBuilt += 6;
    return planks;
  }

  function presetDomino() {
    var gy = world.groundY;
    for (var i = 0; i < 11; i++) {
      var p = P.bodyBox(180 + i * 48, gy - 32, 14, 64, { color: i % 2 ? '#e2725b' : '#5b8dd9', kind: 'plank', friction: 0.5 });
      P.addBody(world, p);
      state.partsBuilt++;
    }
    var ball = spawnBall(110, gy - 24, 24);
    ball.vx = 260;
  }

  function presetWrecker() {
    var anchor = P.bodyBox(560, 46, 130, 16, { fixed: true, color: '#8a6b46', kind: 'ramp' });
    P.addBody(world, anchor);
    var ball = P.bodyCircle(560, 260, 34, { color: '#374151', kind: 'ball', friction: 0.4, restitution: 0.2 });
    P.addBody(world, ball);
    state.partsBuilt++;
    var rope = P.makeRope(anchor, ball, 560, 54, 560, 226, 210, { breakForce: 4000 });
    P.addJoint(world, rope);
    presetTower(950);
    showToast('Drag the wrecking ball, let go, and smash the tower!');
  }

  function presetPyramid(cx) {
    cx = cx || 640;
    var gy = world.groundY;
    var rows = [5, 4, 3, 2, 1];
    for (var r = 0; r < rows.length; r++) {
      for (var i = 0; i < rows[r]; i++) {
        var x = cx + (i - (rows[r] - 1) / 2) * 50 + (rng() - 0.5) * 3;
        spawnBall(x, gy - 24 - r * 44, 23);
      }
    }
  }

  var PRESETS = {
    tower: function () { presetTower(640); },
    car: function () { presetRover(300, 380); },
    bridge: function () { presetBridge(640); },
    domino: presetDomino,
    wrecker: presetWrecker,
    pyramid: function () { presetPyramid(640); }
  };

  // ------------------------------------------------------------------ picking
  function bodyAt(x, y) {
    for (var i = world.bodies.length - 1; i >= 0; i--) {
      var b = world.bodies[i];
      if (b.dead || isShell(b)) continue;
      if (b.shape === 'circle') {
        var dx = x - b.x, dy = y - b.y;
        if (dx * dx + dy * dy <= b.r * b.r) return b;
      } else {
        var c = Math.cos(-b.angle), s = Math.sin(-b.angle);
        var ddx = x - b.x, ddy = y - b.y;
        var lx = ddx * c - ddy * s, ly = ddx * s + ddy * c;
        if (Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2) return b;
      }
    }
    return null;
  }

  function toLocal(b, x, y) {
    var c = Math.cos(-b.angle), s = Math.sin(-b.angle);
    var dx = x - b.x, dy = y - b.y;
    return { x: dx * c - dy * s, y: dx * s + dy * c };
  }

  function mousePos(e) {
    var rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (W / rect.width),
      y: (e.clientY - rect.top) * (H / rect.height)
    };
  }

  // ------------------------------------------------------------------ input
  canvas.addEventListener('mousedown', function (e) {
    AudioFX.ensure();
    var p = mousePos(e);
    state.mouse.x = p.x; state.mouse.y = p.y; state.mouse.down = true;
    if (state.tool === 'drag') {
      var b = bodyAt(p.x, p.y);
      if (b) state.spring = { body: b, local: toLocal(b, p.x, p.y), x: p.x, y: p.y };
    } else if (state.tool === 'box') { spawnCrate(p.x, p.y); AudioFX.click(); }
    else if (state.tool === 'ball') { spawnBall(p.x, p.y); AudioFX.click(); }
    else if (state.tool === 'plank') { spawnPlank(p.x, p.y); AudioFX.click(); }
    else if (state.tool === 'wheel') { spawnWheel(p.x, p.y); AudioFX.click(); }
    else if (state.tool === 'balloon') { spawnBalloon(p.x, p.y); AudioFX.pop(); }
    else if (state.tool === 'bomb') { spawnBomb(p.x, p.y); AudioFX.click(); }
    else if (state.tool === 'eraser') {
      var eb = bodyAt(p.x, p.y);
      if (eb) { removePart(eb); AudioFX.click(); }
    } else if (state.tool === 'rotate') {
      var rb = bodyAt(p.x, p.y);
      if (rb && !rb.fixed) {
        rb.angle += Math.PI / 6; rb.vx = 0; rb.vy = 0; rb.va = 0;
        AudioFX.click();
      }
    }
  });

  canvas.addEventListener('mousemove', function (e) {
    var p = mousePos(e);
    state.mouse.x = p.x; state.mouse.y = p.y;
    if (state.spring) { state.spring.x = p.x; state.spring.y = p.y; }
  });

  window.addEventListener('mouseup', function () {
    state.mouse.down = false;
    state.spring = null;
  });

  function setTool(name) {
    state.tool = name;
    state.spring = null;
    var btns = document.querySelectorAll('#tools .tool');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].getAttribute('data-tool') === name);
    }
  }

  document.getElementById('tools').addEventListener('click', function (e) {
    var t = e.target.getAttribute && e.target.getAttribute('data-tool');
    if (t) { setTool(t); AudioFX.ensure(); AudioFX.click(); }
  });

  document.getElementById('builds').addEventListener('click', function (e) {
    var p = e.target.getAttribute && e.target.getAttribute('data-preset');
    if (p && PRESETS[p]) {
      AudioFX.ensure();
      PRESETS[p]();
      AudioFX.click();
      showToast('Built: ' + e.target.textContent.trim());
    }
  });

  var pauseBtn = document.getElementById('pauseBtn');
  function setPaused(v) {
    state.paused = v;
    pauseBtn.textContent = v ? 'Resume' : 'Pause';
    pauseBtn.classList.toggle('paused', v);
  }
  pauseBtn.addEventListener('click', function () { setPaused(!state.paused); });

  var gravSlider = document.getElementById('gravSlider');
  var gravVal = document.getElementById('gravVal');
  gravSlider.addEventListener('input', function () {
    state.gravity = gravSlider.value / 100;
    world.gravity = 900 * state.gravity;
    gravVal.textContent = state.gravity.toFixed(1) + '×';
  });

  document.getElementById('clearBtn').addEventListener('click', function () {
    clearParts();
    showToast('Yard cleared');
  });

  var soundBtn = document.getElementById('soundBtn');
  soundBtn.addEventListener('click', function () {
    state.sound = !state.sound;
    soundBtn.textContent = 'Sound: ' + (state.sound ? 'on' : 'off');
    if (state.sound) { AudioFX.ensure(); AudioFX.click(); }
  });

  window.addEventListener('keydown', function (e) {
    var k = e.key.toLowerCase();
    var tools = { 1: 'drag', 2: 'box', 3: 'ball', 4: 'plank', 5: 'wheel', 6: 'balloon', 7: 'bomb', 8: 'eraser', 9: 'rotate' };
    if (tools[k]) setTool(tools[k]);
    else if (k === ' ') { e.preventDefault(); setPaused(!state.paused); }
    else if (k === 'c') { clearParts(); showToast('Yard cleared'); }
    else if (k === 'r') { state.ghostAngle += Math.PI / 12; }
    else if (k === 'a' || k === 'arrowleft') { state.motorDir = -1; e.preventDefault(); }
    else if (k === 'd' || k === 'arrowright') { state.motorDir = 1; e.preventDefault(); }
  });
  window.addEventListener('keyup', function (e) {
    var k = e.key.toLowerCase();
    if ((k === 'a' || k === 'arrowleft') && state.motorDir === -1) state.motorDir = 0;
    if ((k === 'd' || k === 'arrowright') && state.motorDir === 1) state.motorDir = 0;
  });

  // ------------------------------------------------------------------ toast
  var toastTimer = null;
  function showToast(msg) {
    if (state.shot) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 1800);
  }

  // ------------------------------------------------------------------ events
  function consumeEvents() {
    for (var i = 0; i < world.events.length; i++) {
      var ev = world.events[i];
      if (ev.type === 'impact') AudioFX.thud(ev.mag);
      else if (ev.type === 'jointBreak') {
        state.jointsBroken++;
        state.collapses++;
        AudioFX.crack();
        showToast('Snap! A joint broke — the structure is giving way!');
      } else if (ev.type === 'pop') AudioFX.pop();
      else if (ev.type === 'explosion') AudioFX.boom();
    }
  }

  // ------------------------------------------------------------------ render
  var skyGrad = null;
  function drawSky() {
    if (!skyGrad) {
      skyGrad = ctx.createLinearGradient(0, 0, 0, H);
      skyGrad.addColorStop(0, '#6fb7f2');
      skyGrad.addColorStop(0.62, '#bfe3fb');
      skyGrad.addColorStop(1, '#e8f6e8');
    }
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, W, H);
    // Sun.
    ctx.fillStyle = '#ffd94d';
    ctx.beginPath(); ctx.arc(1150, 66, 34, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255, 217, 77, 0.25)';
    ctx.beginPath(); ctx.arc(1150, 66, 52, 0, Math.PI * 2); ctx.fill();
    // Drifting clouds.
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    var t = world.time;
    var clouds = [[180, 84], [520, 54], [830, 96], [1060, 150]];
    for (var i = 0; i < clouds.length; i++) {
      var cx = ((clouds[i][0] + t * (6 + i * 2)) % 1420) - 70;
      var cy = clouds[i][1];
      ctx.beginPath();
      ctx.ellipse(cx, cy, 52, 16, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 34, cy + 6, 38, 13, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - 36, cy + 7, 32, 11, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Rolling hills behind the yard.
    ctx.fillStyle = '#8fb573';
    ctx.beginPath();
    ctx.moveTo(0, 440);
    for (var x = 0; x <= W; x += 16) {
      ctx.lineTo(x, 428 - Math.sin(x / 260) * 14 - Math.sin(x / 97) * 6);
    }
    ctx.lineTo(W, 440); ctx.closePath(); ctx.fill();
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawBody(b) {
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.angle);
    if (b.shape === 'circle') {
      if (b.kind === 'wheel') {
        ctx.fillStyle = b.color;
        ctx.beginPath(); ctx.arc(0, 0, b.r, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#111827'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(0, 0, b.r - 2, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = '#9ca3af'; ctx.lineWidth = 3;
        for (var s = 0; s < 5; s++) {
          var a = (s / 5) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * 7, Math.sin(a) * 7);
          ctx.lineTo(Math.cos(a) * (b.r - 5), Math.sin(a) * (b.r - 5));
          ctx.stroke();
        }
        ctx.fillStyle = '#d1d5db';
        ctx.beginPath(); ctx.arc(0, 0, 7, 0, Math.PI * 2); ctx.fill();
      } else if (b.kind === 'balloon') {
        ctx.fillStyle = b.color;
        ctx.beginPath(); ctx.ellipse(0, 0, b.r, b.r * 1.12, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.beginPath(); ctx.ellipse(-b.r * 0.35, -b.r * 0.45, b.r * 0.28, b.r * 0.2, -0.5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(40,40,60,0.7)'; ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, b.r * 1.05);
        ctx.quadraticCurveTo(8, b.r * 1.7, 0, b.r * 2.1);
        ctx.stroke();
      } else if (b.kind === 'bomb') {
        ctx.fillStyle = b.color;
        ctx.beginPath(); ctx.arc(0, 0, b.r, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.beginPath(); ctx.arc(-6, -7, 5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#8a6b46'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(0, -b.r + 2); ctx.quadraticCurveTo(8, -b.r - 10, 14, -b.r - 8); ctx.stroke();
        if (b.fuse > 0) {
          var flick = Math.random() * 6;
          ctx.fillStyle = '#ffb703';
          ctx.beginPath(); ctx.arc(14, -b.r - 8, 3 + flick * 0.4, 0, Math.PI * 2); ctx.fill();
        }
      } else {
        ctx.fillStyle = b.color;
        ctx.beginPath(); ctx.arc(0, 0, b.r, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.3)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, b.r - 1, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.beginPath(); ctx.arc(-b.r * 0.3, -b.r * 0.35, b.r * 0.3, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(b.r * 0.7, 0); ctx.stroke();
      }
    } else {
      var hw = b.w / 2, hh = b.h / 2;
      if (b.kind === 'ground') {
        ctx.fillStyle = b.color;
        ctx.fillRect(-hw, -hh, b.w, b.h);
        ctx.fillStyle = '#7cb35a';
        ctx.fillRect(-hw, -hh, b.w, 10);
        ctx.fillStyle = 'rgba(255,255,255,0.25)';
        ctx.fillRect(-hw, -hh + 10, b.w, 3);
      } else if (b.kind === 'tower') {
        ctx.fillStyle = b.color;
        ctx.fillRect(-hw, -hh, b.w, b.h);
        ctx.strokeStyle = 'rgba(0,0,0,0.3)'; ctx.lineWidth = 2;
        ctx.strokeRect(-hw, -hh, b.w, b.h);
        ctx.beginPath();
        ctx.moveTo(-hw, 0); ctx.lineTo(hw, 0);
        ctx.moveTo(0, -hh); ctx.lineTo(0, hh);
        ctx.stroke();
      } else if (b.kind === 'ramp') {
        ctx.fillStyle = b.color;
        roundRect(-hw, -hh, b.w, b.h, 4);
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 2;
        ctx.stroke();
      } else if (b.kind === 'plank') {
        ctx.fillStyle = b.color;
        roundRect(-hw, -hh, b.w, b.h, 5);
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.3)'; ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-hw + 8, -2); ctx.lineTo(hw - 8, -2);
        ctx.moveTo(-hw + 8, 3); ctx.lineTo(hw - 8, 3);
        ctx.stroke();
      } else {
        // Crate: coloured face, darker rim, crossed planks.
        ctx.fillStyle = b.color;
        roundRect(-hw, -hh, b.w, b.h, 6);
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(0,0,0,0.22)'; ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-hw + 5, -hh + 5); ctx.lineTo(hw - 5, hh - 5);
        ctx.moveTo(hw - 5, -hh + 5); ctx.lineTo(-hw + 5, hh - 5);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawJoints() {
    ctx.fillStyle = '#1f2937';
    for (var i = 0; i < world.joints.length; i++) {
      var j = world.joints[i];
      if (j.type === 'rope') {
        var pa = P.anchorWorld(j.a, j.la), pb = P.anchorWorld(j.b, j.lb);
        ctx.strokeStyle = '#6b4f2a'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
        continue;
      }
      var p = P.anchorWorld(j.a, j.la);
      ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#1f2937';
    }
  }

  function drawParticles() {
    for (var i = 0; i < world.particles.length; i++) {
      var p = world.particles[i];
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    ctx.globalAlpha = 1;
  }

  function drawGhost() {
    if (!state.mouse.down && (state.tool === 'drag' || state.tool === 'eraser' || state.tool === 'rotate')) return;
    var x = state.mouse.x, y = state.mouse.y;
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.translate(x, y);
    ctx.rotate(state.ghostAngle);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#1f2937';
    ctx.lineWidth = 2;
    if (state.tool === 'box') { roundRect(-29, -29, 58, 58, 6); ctx.fill(); ctx.stroke(); }
    else if (state.tool === 'ball') { ctx.beginPath(); ctx.arc(0, 0, 24, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    else if (state.tool === 'plank') { roundRect(-55, -7, 110, 14, 5); ctx.fill(); ctx.stroke(); }
    else if (state.tool === 'wheel') {
      ctx.beginPath(); ctx.arc(0, 0, 24, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, 7, 0, Math.PI * 2); ctx.stroke();
    }
    else if (state.tool === 'balloon') { ctx.beginPath(); ctx.ellipse(0, 0, 26, 29, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    else if (state.tool === 'bomb') { ctx.beginPath(); ctx.arc(0, 0, 20, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    ctx.restore();
  }

  function render() {
    drawSky();
    for (var i = 0; i < world.bodies.length; i++) {
      if (!world.bodies[i].dead) drawBody(world.bodies[i]);
    }
    drawJoints();
    drawParticles();
    if (state.spring) {
      var wp = P.anchorWorld(state.spring.body, state.spring.local);
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.moveTo(wp.x, wp.y); ctx.lineTo(state.spring.x, state.spring.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(state.spring.x, state.spring.y, 5, 0, Math.PI * 2); ctx.fill();
    }
    drawGhost();
    if (state.paused && !state.shot) {
      ctx.fillStyle = 'rgba(12,18,32,0.45)';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      ctx.font = '900 44px "Trebuchet MS", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('PAUSED', W / 2, H / 2);
      ctx.font = '700 17px "Trebuchet MS", sans-serif';
      ctx.fillText('Press Space to resume', W / 2, H / 2 + 34);
      ctx.textAlign = 'left';
    }
  }

  // ------------------------------------------------------------------ stats
  var lastStats = 0;
  function updateStats(force) {
    var now = performance.now();
    if (!force && now - lastStats < 250) return;
    lastStats = now;
    var parts = 0;
    for (var i = 0; i < world.bodies.length; i++) if (!isShell(world.bodies[i])) parts++;
    statsEl.textContent = parts + ' parts · ' + world.joints.length + ' joints · ' +
      state.jointsBroken + ' snapped · ' + state.collapses + ' collapses';
  }

  // ------------------------------------------------------------------ loop
  var lastT = 0, acc = 0;
  function frame(t) {
    requestAnimationFrame(frame);
    if (!lastT) lastT = t;
    var dt = Math.min(0.05, (t - lastT) / 1000);
    lastT = t;
    if (!state.paused) {
      // Drive every motorised wheel from A / D.
      for (var i = 0; i < state.carWheels.length; i++) {
        var j = state.carWheels[i];
        if (!j.broken) j.motor = state.motorDir * 7;
      }
      acc += dt;
      var steps = 0;
      while (acc >= 1 / 60 && steps < 3) {
        P.step(world, 1 / 60, state.spring);
        consumeEvents();
        acc -= 1 / 60;
        steps++;
      }
      if (steps === 3) acc = 0;
    }
    render();
    updateStats(false);
  }

  // ------------------------------------------------------------------ shots
  var SHOTS = {
    1: {
      caption: 'Built parts in motion — a tower, crates and rolling balls',
      build: function () {
        presetTower(560);
        var b1 = spawnBall(150, 300, 24); b1.vx = 320;
        var b2 = spawnBall(230, 240, 20); b2.vx = 380; b2.vy = -60;
        spawnBalloon(1050, 300);
        spawnPlank(900, 200);
      },
      steps: 150
    },
    2: {
      caption: 'Tower mid-collapse — the bomb at its base just went off',
      build: function () {
        presetTower(640);
        presetRover(220, 380);
        var bomb = spawnBomb(640, world.groundY - 22);
        bomb.fuse = 0.05;
      },
      steps: 55
    },
    3: {
      caption: 'Build & spawn toolbar — pick a part, click to place it',
      build: function () {
        presetTower(980);
        spawnBall(300, 200, 24);
        spawnPlank(420, 320);
        spawnBalloon(760, 180);
        setTool('box');
        toolbar.classList.add('flash');
        state.mouse.x = 880; state.mouse.y = 300; state.mouse.down = true;
      },
      steps: 24
    },
    4: {
      caption: 'Player construction — a rover crossing a bridge the player spanned',
      build: function () {
        presetBridge(640);
        // Rover starts ON the deck: deck top is y=315, wheels rest at 291.
        var rover = presetRover(520, 259, false);
        rover.vx = 40;
        for (var i = 0; i < state.carWheels.length; i++) state.carWheels[i].motor = 7;
        presetTower(1080);
      },
      steps: 78
    }
  };

  function runShot(n) {
    var shot = SHOTS[n];
    if (!shot) shot = SHOTS[1];
    clearParts();
    shot.build();
    for (var i = 0; i < shot.steps; i++) {
      P.step(world, 1 / 60, null);
      consumeEvents();
    }
    captionEl.textContent = shot.caption;
    captionEl.style.display = 'block';
    hintEl.style.display = 'none';
    render();
    updateStats(true);
    window.__shotReady = true;
  }

  // ------------------------------------------------------------------ start
  if (state.shot) {
    runShot(state.shot);
  } else {
    presetTower(880);
    presetRover(300, 380);
    spawnBalloon(1120, 220);
    spawnBall(120, 300, 24);
    requestAnimationFrame(frame);
  }

  window.__tumbleyard = { world: world, state: state, clearParts: clearParts, presets: PRESETS };
})();
