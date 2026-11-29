// TumbleYard physics — a small 2D rigid-body engine written for this game.
// Circles and boxes, gravity, stacking, SAT box-box collisions, sequential
// impulses with friction and restitution, pin / weld / rope joints with
// motors and breakable links, plus balloons, bombs and a mouse spring.
// No third-party code: every line below is original to TumbleYard.
'use strict';

var TYPhysics = (function () {
  var TAU = Math.PI * 2;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  var nextBodyId = 1;
  var nextJointId = 1;

  // ---------------------------------------------------------------- bodies

  function baseBody(x, y, opts) {
    opts = opts || {};
    var b = {
      id: nextBodyId++,
      x: x, y: y, vx: 0, vy: 0,
      angle: opts.angle || 0, va: 0,
      mass: 1, invMass: 1, inertia: 1, invInertia: 1,
      restitution: opts.restitution !== undefined ? opts.restitution : 0.15,
      friction: opts.friction !== undefined ? opts.friction : 0.55,
      fixed: !!opts.fixed,
      color: opts.color || '#e2725b',
      kind: opts.kind || 'box',
      label: opts.label || '',
      dead: false,
      bornAt: 0,
      // per-body gravity multiplier: balloons float, everything else falls.
      gravityScale: opts.gravityScale !== undefined ? opts.gravityScale : 1,
      fuse: opts.fuse !== undefined ? opts.fuse : -1,
      radius: 0
    };
    return b;
  }

  // Mass from area so a big plank outweighs a small ball; density keeps the
  // numbers in a range the solver likes (a 40px ball weighs about 1.2).
  function finishMass(b, area) {
    var density = 0.0011;
    b.mass = Math.max(0.2, area * density);
    if (b.fixed) { b.mass = 0; b.invMass = 0; b.inertia = 0; b.invInertia = 0; return b; }
    b.invMass = 1 / b.mass;
    if (b.shape === 'circle') {
      b.inertia = 0.5 * b.mass * b.r * b.r;
    } else {
      b.inertia = b.mass * (b.w * b.w + b.h * b.h) / 12;
    }
    b.invInertia = 1 / b.inertia;
    return b;
  }

  function bodyCircle(x, y, r, opts) {
    var b = baseBody(x, y, opts);
    b.shape = 'circle';
    b.r = r;
    b.radius = r;
    return finishMass(b, Math.PI * r * r);
  }

  function bodyBox(x, y, w, h, opts) {
    var b = baseBody(x, y, opts);
    b.shape = 'box';
    b.w = w; b.h = h;
    b.radius = Math.sqrt(w * w + h * h) / 2;
    return finishMass(b, w * h);
  }

  // ---------------------------------------------------------------- helpers

  function boxVerts(b) {
    var c = Math.cos(b.angle), s = Math.sin(b.angle);
    var hw = b.w / 2, hh = b.h / 2;
    var pts = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    var out = [];
    for (var i = 0; i < 4; i++) {
      var lx = pts[i][0], ly = pts[i][1];
      out.push({ x: b.x + lx * c - ly * s, y: b.y + lx * s + ly * c });
    }
    return out;
  }

  function boxAxes(b) {
    var c = Math.cos(b.angle), s = Math.sin(b.angle);
    return [{ x: c, y: s }, { x: -s, y: c }];
  }

  function pointInBox(px, py, b) {
    var c = Math.cos(-b.angle), s = Math.sin(-b.angle);
    var dx = px - b.x, dy = py - b.y;
    var lx = dx * c - dy * s, ly = dx * s + dy * c;
    return Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2;
  }

  // Farthest vertex of a box along a direction (support point).
  function supportPoint(b, dx, dy) {
    var verts = boxVerts(b);
    var best = verts[0], bestD = -Infinity;
    for (var i = 0; i < verts.length; i++) {
      var d = verts[i].x * dx + verts[i].y * dy;
      if (d > bestD) { bestD = d; best = verts[i]; }
    }
    return best;
  }

  function pointVel(b, px, py) {
    var rx = px - b.x, ry = py - b.y;
    return { x: b.vx - b.va * ry, y: b.vy + b.va * rx };
  }

  function applyImpulse(b, jx, jy, px, py) {
    if (b.fixed) return;
    b.vx += jx * b.invMass;
    b.vy += jy * b.invMass;
    var rx = px - b.x, ry = py - b.y;
    b.va += b.invInertia * (rx * jy - ry * jx);
  }

  // ---------------------------------------------------------------- contacts

  // One contact: point, unit normal (from A to B), penetration depth.
  function contactCircleCircle(a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var d2 = dx * dx + dy * dy;
    var rs = a.r + b.r;
    if (d2 >= rs * rs || d2 === 0) return null;
    var d = Math.sqrt(d2);
    var nx = dx / d, ny = dy / d;
    return {
      px: a.x + nx * (a.r - (rs - d) / 2),
      py: a.y + ny * (a.r - (rs - d) / 2),
      nx: nx, ny: ny, pen: rs - d
    };
  }

  function contactCircleBox(circle, box) {
    var c = Math.cos(-box.angle), s = Math.sin(-box.angle);
    var dx = circle.x - box.x, dy = circle.y - box.y;
    var lx = dx * c - dy * s, ly = dx * s + dy * c;
    var hw = box.w / 2, hh = box.h / 2;
    var cx = clamp(lx, -hw, hw), cy = clamp(ly, -hh, hh);
    var inside = (lx >= -hw && lx <= hw && ly >= -hh && ly <= hh);
    var nx, ny, pen, px, py;
    if (inside) {
      // The circle's centre is inside the box: the contact normal points
      // from the circle toward the box centre (the A-to-B convention the
      // solver uses), so the positional correction pushes the circle out
      // through its nearest face.
      var ex = hw - Math.abs(lx), ey = hh - Math.abs(ly);
      var c2 = Math.cos(box.angle), s2 = Math.sin(box.angle);
      if (ex < ey) {
        var sx = lx < 0 ? -1 : 1;
        nx = -sx * c2; ny = -sx * s2; pen = ex + circle.r;
      } else {
        var sy = ly < 0 ? -1 : 1;
        nx = sy * s2; ny = -sy * c2; pen = ey + circle.r;
      }
      px = circle.x; py = circle.y;
    } else {
      // Normal from the circle's centre toward the closest point on the
      // box (circle -> box, the solver's convention).
      var ddx = cx - lx, ddy = cy - ly;
      var d2 = ddx * ddx + ddy * ddy;
      if (d2 >= circle.r * circle.r) return null;
      var d = Math.sqrt(d2) || 0.0001;
      var c2b = Math.cos(box.angle), s2b = Math.sin(box.angle);
      // Local normal -> world normal.
      var lnx = ddx / d, lny = ddy / d;
      nx = lnx * c2b - lny * s2b;
      ny = lnx * s2b + lny * c2b;
      pen = circle.r - d;
      px = box.x + cx * c2b - cy * s2b;
      py = box.y + cx * s2b + cy * c2b;
    }
    return { px: px, py: py, nx: nx, ny: ny, pen: pen };
  }

  function contactBoxBox(a, b) {
    var axes = boxAxes(a).concat(boxAxes(b));
    var vertsA = boxVerts(a), vertsB = boxVerts(b);
    var bestOverlap = Infinity, bestAxis = null;
    for (var i = 0; i < axes.length; i++) {
      var ax = axes[i].x, ay = axes[i].y;
      var minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
      for (var j = 0; j < 4; j++) {
        var da = vertsA[j].x * ax + vertsA[j].y * ay;
        var db = vertsB[j].x * ax + vertsB[j].y * ay;
        if (da < minA) minA = da; if (da > maxA) maxA = da;
        if (db < minB) minB = db; if (db > maxB) maxB = db;
      }
      var overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
      if (overlap <= 0) return null;
      if (overlap < bestOverlap) { bestOverlap = overlap; bestAxis = { x: ax, y: ay }; }
    }
    // Face the axis from A toward B.
    var toB = { x: b.x - a.x, y: b.y - a.y };
    if (bestAxis.x * toB.x + bestAxis.y * toB.y < 0) {
      bestAxis = { x: -bestAxis.x, y: -bestAxis.y };
    }
    // Contact points: vertices of one box inside the other; fall back to the
    // midpoint of the two support points when edges just cross.
    var pts = [];
    for (var k = 0; k < 4; k++) {
      if (pointInBox(vertsA[k].x, vertsA[k].y, b)) pts.push(vertsA[k]);
      if (pointInBox(vertsB[k].x, vertsB[k].y, a)) pts.push(vertsB[k]);
    }
    var contacts = [];
    if (pts.length === 0) {
      var pa = supportPoint(a, bestAxis.x, bestAxis.y);
      var pb = supportPoint(b, -bestAxis.x, -bestAxis.y);
      pts.push({ x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 });
    }
    // Keep at most two points, the deepest along the normal first.
    pts.sort(function (p, q) {
      return (p.x * bestAxis.x + p.y * bestAxis.y) - (q.x * bestAxis.x + q.y * bestAxis.y);
    });
    var use = pts.slice(0, 2);
    for (var m = 0; m < use.length; m++) {
      contacts.push({ px: use[m].x, py: use[m].y, nx: bestAxis.x, ny: bestAxis.y, pen: bestOverlap });
    }
    return contacts;
  }

  function findContacts(a, b) {
    if (a.shape === 'circle' && b.shape === 'circle') {
      var c = contactCircleCircle(a, b);
      return c ? [c] : [];
    }
    if (a.shape === 'circle' && b.shape === 'box') {
      var c2 = contactCircleBox(a, b);
      return c2 ? [c2] : [];
    }
    if (a.shape === 'box' && b.shape === 'circle') {
      var c3 = contactCircleBox(b, a);
      if (!c3) return [];
      return [{ px: c3.px, py: c3.py, nx: -c3.nx, ny: -c3.ny, pen: c3.pen }];
    }
    return contactBoxBox(a, b) || [];
  }

  // ---------------------------------------------------------------- joints

  function anchorWorld(b, local) {
    var c = Math.cos(b.angle), s = Math.sin(b.angle);
    return { x: b.x + local.x * c - local.y * s, y: b.y + local.x * s + local.y * c };
  }

  function makePin(a, b, ax, ay, opts) {
    opts = opts || {};
    return {
      id: nextJointId++, type: 'pin', a: a, b: b,
      la: { x: ax - a.x, y: ay - a.y }, lb: { x: ax - b.x, y: ay - b.y },
      motor: opts.motor || 0, maxTorque: opts.maxTorque || 0,
      breakForce: opts.breakForce || Infinity,
      broken: false, peak: 0
    };
  }

  function makeWeld(a, b, ax, ay, opts) {
    var j = makePin(a, b, ax, ay, opts);
    j.type = 'weld';
    j.restAngle = b.angle - a.angle;
    return j;
  }

  function makeRope(a, b, ax, ay, bx, by, maxLen, opts) {
    opts = opts || {};
    return {
      id: nextJointId++, type: 'rope', a: a, b: b,
      la: { x: ax - a.x, y: ay - a.y }, lb: { x: bx - b.x, y: by - b.y },
      maxLen: maxLen, breakForce: opts.breakForce || Infinity,
      broken: false, peak: 0
    };
  }

  // Effective-mass matrix inverse for a point constraint on two bodies.
  function pointMassInverse(a, b, ra, rb) {
    var k11 = a.invMass + b.invMass + a.invInertia * ra.y * ra.y + b.invInertia * rb.y * rb.y;
    var k22 = a.invMass + b.invMass + a.invInertia * ra.x * ra.x + b.invInertia * rb.x * rb.x;
    var k12 = -(a.invInertia * ra.x * ra.y + b.invInertia * rb.x * rb.y);
    var det = k11 * k22 - k12 * k12;
    if (Math.abs(det) < 1e-9) return null;
    var inv = 1 / det;
    return { m11: k22 * inv, m12: -k12 * inv, m22: k11 * inv };
  }

  function solvePin(j, dt, beta) {
    var a = j.a, b = j.b;
    if (j.broken || a.dead || b.dead) return 0;
    var pa = anchorWorld(a, j.la), pb = anchorWorld(b, j.lb);
    var ra = { x: pa.x - a.x, y: pa.y - a.y };
    var rb = { x: pb.x - b.x, y: pb.y - b.y };
    var va = pointVel(a, pa.x, pa.y), vb = pointVel(b, pb.x, pb.y);
    var err = { x: pb.x - pa.x, y: pb.y - pa.y };
    var bias = { x: err.x * beta / dt, y: err.y * beta / dt };
    var rhs = { x: vb.x - va.x + bias.x, y: vb.y - va.y + bias.y };
    var K = pointMassInverse(a, b, ra, rb);
    if (!K) return 0;
    var lx = -(K.m11 * rhs.x + K.m12 * rhs.y);
    var ly = -(K.m12 * rhs.x + K.m22 * rhs.y);
    applyImpulse(a, -lx, -ly, pa.x, pa.y);
    applyImpulse(b, lx, ly, pb.x, pb.y);
    var mag = Math.sqrt(lx * lx + ly * ly);
    if (mag > j.peak) j.peak = mag;
    return mag;
  }

  function solveWeldAngle(j, dt, beta) {
    var a = j.a, b = j.b;
    if (j.broken || a.dead || b.dead) return 0;
    var diff = (b.angle - a.angle) - j.restAngle;
    while (diff > Math.PI) diff -= TAU;
    while (diff < -Math.PI) diff += TAU;
    var bias = diff * beta / dt;
    var denom = a.invInertia + b.invInertia;
    if (denom === 0) return 0;
    var lambda = -(b.va - a.va + bias) / denom;
    if (!a.fixed) a.va -= lambda * a.invInertia;
    if (!b.fixed) b.va += lambda * b.invInertia;
    var mag = Math.abs(lambda);
    if (mag > j.peak) j.peak = mag;
    return mag;
  }

  function solveRope(j, dt, beta) {
    var a = j.a, b = j.b;
    if (j.broken || a.dead || b.dead) return 0;
    var pa = anchorWorld(a, j.la), pb = anchorWorld(b, j.lb);
    var dx = pb.x - pa.x, dy = pb.y - pa.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    if (d <= j.maxLen || d === 0) return 0;
    var nx = dx / d, ny = dy / d;
    var va = pointVel(a, pa.x, pa.y), vb = pointVel(b, pb.x, pb.y);
    var rvn = (vb.x - va.x) * nx + (vb.y - va.y) * ny;
    var rnA = (pa.x - a.x) * ny - (pa.y - a.y) * nx;
    var rnB = (pb.x - b.x) * ny - (pb.y - b.y) * nx;
    var kn = a.invMass + b.invMass + a.invInertia * rnA * rnA + b.invInertia * rnB * rnB;
    if (kn === 0) return 0;
    var bias = (d - j.maxLen) * beta / dt;
    var lambda = -(rvn + bias) / kn;
    if (lambda > 0) lambda = 0; // a rope only pulls, never pushes
    applyImpulse(a, -lambda * nx, -lambda * ny, pa.x, pa.y);
    applyImpulse(b, lambda * nx, lambda * ny, pb.x, pb.y);
    var mag = Math.abs(lambda);
    if (mag > j.peak) j.peak = mag;
    return mag;
  }

  function solveMotor(j, dt) {
    var a = j.a, b = j.b;
    if (j.broken || !j.motor || a.dead || b.dead) return;
    var denom = a.invInertia + b.invInertia;
    if (denom === 0) return;
    var rel = b.va - a.va;
    var lambda = (j.motor - rel) / denom;
    var max = j.maxTorque * dt;
    lambda = clamp(lambda, -max, max);
    if (!a.fixed) a.va -= lambda * a.invInertia;
    if (!b.fixed) b.va += lambda * b.invInertia;
  }

  // ---------------------------------------------------------------- world

  function createWorld(w, h) {
    var world = {
      w: w, h: h, gravity: 900, time: 0, stepCount: 0,
      bodies: [], joints: [], particles: [], events: [],
      groundY: h - 40
    };
    // Static shell: ground, two walls and a ceiling (balloons pop on it).
    world.bodies.push(bodyBox(w / 2, h - 20, w + 400, 40, { fixed: true, color: '#5d7a4a', kind: 'ground' }));
    world.bodies.push(bodyBox(-20, h / 2, 40, h + 400, { fixed: true, color: '#5d7a4a', kind: 'wall' }));
    world.bodies.push(bodyBox(w + 20, h / 2, 40, h + 400, { fixed: true, color: '#5d7a4a', kind: 'wall' }));
    world.bodies.push(bodyBox(w / 2, -30, w + 400, 40, { fixed: true, color: '#7a8ba0', kind: 'ceiling' }));
    return world;
  }

  function addBody(world, b) { b.bornAt = world.time; world.bodies.push(b); return b; }
  function addJoint(world, j) { world.joints.push(j); return j; }

  function removeBody(world, b) {
    b.dead = true;
    for (var i = 0; i < world.joints.length; i++) {
      var j = world.joints[i];
      if (j.a === b || j.b === b) j.broken = true;
    }
  }

  function explode(world, x, y, radius, power) {
    world.events.push({ type: 'explosion', x: x, y: y, radius: radius });
    for (var i = 0; i < world.bodies.length; i++) {
      var b = world.bodies[i];
      if (b.fixed || b.dead) continue;
      var dx = b.x - x, dy = b.y - y;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      if (d > radius + b.radius) continue;
      var f = (1 - d / (radius + b.radius)) * power;
      var nx = dx / d, ny = dy / d;
      b.vx += nx * f * b.invMass * 60;
      b.vy += ny * f * b.invMass * 60 - 60;
      b.va += (Math.random() - 0.5) * 6;
    }
    for (var k = 0; k < world.joints.length; k++) {
      var j = world.joints[k];
      var pa = anchorWorld(j.a, j.la);
      var ddx = pa.x - x, ddy = pa.y - y;
      if (Math.sqrt(ddx * ddx + ddy * ddy) < radius) j.broken = true;
    }
    for (var p = 0; p < 26; p++) {
      var ang = Math.random() * TAU, sp = 60 + Math.random() * 320;
      world.particles.push({
        x: x, y: y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 80,
        life: 0.5 + Math.random() * 0.5, maxLife: 1, size: 2 + Math.random() * 4,
        color: ['#ff9d2e', '#ff5b3d', '#ffd23d', '#8a8f98'][p % 4]
      });
    }
  }

  function solveContact(a, b, c, restitutionOn) {
    var rvx, rvy, vn, rnA, rnB, kn, jn, e;
    var pvA = pointVel(a, c.px, c.py), pvB = pointVel(b, c.px, c.py);
    rvx = pvB.x - pvA.x; rvy = pvB.y - pvA.y;
    vn = rvx * c.nx + rvy * c.ny;
    if (vn >= 0) return 0;
    rnA = (c.px - a.x) * c.ny - (c.py - a.y) * c.nx;
    rnB = (c.px - b.x) * c.ny - (c.py - b.y) * c.nx;
    kn = a.invMass + b.invMass + a.invInertia * rnA * rnA + b.invInertia * rnB * rnB;
    if (kn === 0) return 0;
    e = (restitutionOn && -vn > 90) ? Math.min(a.restitution, b.restitution) : 0;
    jn = -(1 + e) * vn / kn;
    applyImpulse(a, -jn * c.nx, -jn * c.ny, c.px, c.py);
    applyImpulse(b, jn * c.nx, jn * c.ny, c.px, c.py);
    // Friction (Coulomb, capped by the normal impulse just applied).
    var tx = -c.ny, ty = c.nx;
    pvA = pointVel(a, c.px, c.py); pvB = pointVel(b, c.px, c.py);
    var vt = (pvB.x - pvA.x) * tx + (pvB.y - pvA.y) * ty;
    var rtA = (c.px - a.x) * ty - (c.py - a.y) * tx;
    var rtB = (c.px - b.x) * ty - (c.py - b.y) * tx;
    var kt = a.invMass + b.invMass + a.invInertia * rtA * rtA + b.invInertia * rtB * rtB;
    if (kt > 0) {
      var mu = Math.sqrt(a.friction * b.friction);
      var jt = clamp(-vt / kt, -mu * jn, mu * jn);
      applyImpulse(a, -jt * tx, -jt * ty, c.px, c.py);
      applyImpulse(b, jt * tx, jt * ty, c.px, c.py);
    }
    return jn;
  }

  function step(world, dt, mouseSpring) {
    var sub = 3;
    var h = dt / sub;
    world.events.length = 0;
    for (var s = 0; s < sub; s++) {
      stepOnce(world, h, mouseSpring, s === 0);
    }
    world.time += dt;
    world.stepCount++;
    // Sweep dead bodies and broken joints.
    world.bodies = world.bodies.filter(function (b) { return !b.dead; });
    world.joints = world.joints.filter(function (j) { return !j.broken; });
    // Particles.
    for (var p = world.particles.length - 1; p >= 0; p--) {
      var pt = world.particles[p];
      pt.life -= dt;
      pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 300 * dt;
      if (pt.life <= 0) world.particles.splice(p, 1);
    }
  }

  function stepOnce(world, dt, mouseSpring, firstSub) {
    var i, b;
    // Fuses and balloons.
    for (i = 0; i < world.bodies.length; i++) {
      b = world.bodies[i];
      if (b.dead || b.fixed) continue;
      if (b.fuse > 0) {
        b.fuse -= dt;
        if (b.fuse <= 0) {
          explode(world, b.x, b.y, 170, 26);
          removeBody(world, b);
          continue;
        }
      }
      if (b.kind === 'balloon' && b.y < 26) {
        world.events.push({ type: 'pop', x: b.x, y: b.y });
        for (var q = 0; q < 10; q++) {
          world.particles.push({
            x: b.x, y: b.y, vx: (Math.random() - 0.5) * 200, vy: (Math.random() - 0.5) * 200,
            life: 0.4, maxLife: 0.4, size: 2 + Math.random() * 3, color: b.color
          });
        }
        removeBody(world, b);
      }
    }
    // Integrate.
    for (i = 0; i < world.bodies.length; i++) {
      b = world.bodies[i];
      if (b.dead || b.fixed) continue;
      b.vy += world.gravity * b.gravityScale * dt;
      b.vx *= (1 - 0.02 * dt * 60 * 0.05);
      b.vy *= (1 - 0.01 * dt * 60 * 0.05);
      b.va *= (1 - 0.03);
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.angle += b.va * dt;
      // Gentle speed caps keep the solver honest.
      if (b.vx > 1400) b.vx = 1400; if (b.vx < -1400) b.vx = -1400;
      if (b.vy > 1600) b.vy = 1600; if (b.vy < -1600) b.vy = -1600;
      if (b.va > 22) b.va = 22; if (b.va < -22) b.va = -22;
      // Balloons drift up gently instead of rocketing to the ceiling.
      if (b.kind === 'balloon' && b.vy < -70) b.vy = -70;
    }
    // Mouse spring (grab + throw).
    if (mouseSpring && mouseSpring.body && !mouseSpring.body.dead && !mouseSpring.body.fixed) {
      var mb = mouseSpring.body;
      var wp = anchorWorld(mb, mouseSpring.local);
      var pv = pointVel(mb, wp.x, wp.y);
      var want = { x: (mouseSpring.x - wp.x) * 14, y: (mouseSpring.y - wp.y) * 14 };
      var dv = { x: want.x - pv.x, y: want.y - pv.y };
      var ra = { x: wp.x - mb.x, y: wp.y - mb.y };
      // Effective mass of the grabbed point against a static anchor.
      var k11 = mb.invMass + mb.invInertia * ra.y * ra.y;
      var k22 = mb.invMass + mb.invInertia * ra.x * ra.x;
      var k12 = -mb.invInertia * ra.x * ra.y;
      var det = k11 * k22 - k12 * k12;
      if (Math.abs(det) > 1e-9) {
        var inv = 1 / det;
        var lx = (k22 * dv.x - k12 * dv.y) * inv * 0.4;
        var ly = (-k12 * dv.x + k11 * dv.y) * inv * 0.4;
        applyImpulse(mb, lx, ly, wp.x, wp.y);
      }
    }
    // Joints: motors first, then constraints, a few iterations.
    for (i = 0; i < world.joints.length; i++) solveMotor(world.joints[i], dt);
    for (var it = 0; it < 3; it++) {
      for (i = 0; i < world.joints.length; i++) {
        var j = world.joints[i];
        if (j.broken) continue;
        if (j.type === 'pin') solvePin(j, dt, 0.25);
        else if (j.type === 'weld') { solvePin(j, dt, 0.25); solveWeldAngle(j, dt, 0.25); }
        else if (j.type === 'rope') solveRope(j, dt, 0.25);
      }
    }
    // Collisions.
    var bodies = world.bodies;
    var contacts = [];
    for (i = 0; i < bodies.length; i++) {
      for (var k = i + 1; k < bodies.length; k++) {
        var A = bodies[i], B = bodies[k];
        if (A.dead || B.dead || (A.fixed && B.fixed)) continue;
        // Cheap broad phase: bounding circles.
        var dx = B.x - A.x, dy = B.y - A.y;
        var rr = A.radius + B.radius;
        if (dx * dx + dy * dy > rr * rr) continue;
        var found = findContacts(A, B);
        for (var m = 0; m < found.length; m++) {
          contacts.push({ a: A, b: B, c: found[m] });
        }
      }
    }
    var maxImpact = 0;
    for (var v = 0; v < 3; v++) {
      for (i = 0; i < contacts.length; i++) {
        var ct = contacts[i];
        var jn = solveContact(ct.a, ct.b, ct.c, v === 0);
        if (jn > maxImpact) maxImpact = jn;
      }
    }
    // Positional correction (linear split by inverse mass).
    for (i = 0; i < contacts.length; i++) {
      var ct2 = contacts[i];
      var a2 = ct2.a, b2 = ct2.b, c2 = ct2.c;
      var slop = Math.max(0, c2.pen - 0.6);
      if (slop <= 0) continue;
      var invSum = a2.invMass + b2.invMass;
      if (invSum === 0) continue;
      var corr = slop * 0.7 / invSum;
      if (!a2.fixed) { a2.x -= c2.nx * corr * a2.invMass; a2.y -= c2.ny * corr * a2.invMass; }
      if (!b2.fixed) { b2.x += c2.nx * corr * b2.invMass; b2.y += c2.ny * corr * b2.invMass; }
    }
    if (firstSub && maxImpact > 26) {
      world.events.push({ type: 'impact', mag: maxImpact });
    }
    // Breakable joints: a joint whose peak impulse passed its limit snaps.
    for (i = 0; i < world.joints.length; i++) {
      var jj = world.joints[i];
      if (!jj.broken && jj.breakForce !== Infinity && jj.peak > jj.breakForce) {
        jj.broken = true;
        world.events.push({ type: 'jointBreak', x: anchorWorld(jj.a, jj.la).x, y: anchorWorld(jj.a, jj.la).y });
      }
      jj.peak = 0;
    }
  }

  return {
    createWorld: createWorld,
    addBody: addBody,
    addJoint: addJoint,
    removeBody: removeBody,
    explode: explode,
    step: step,
    bodyCircle: bodyCircle,
    bodyBox: bodyBox,
    makePin: makePin,
    makeWeld: makeWeld,
    makeRope: makeRope,
    anchorWorld: anchorWorld,
    pointVel: pointVel,
    clamp: clamp,
    TAU: TAU
  };
})();
