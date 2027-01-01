// A smaller, CPU-only scene when WebGL is unavailable. Generate the same
// world-space samples on every visit and only reproject them during a drag.
const { sin, cos, PI } = Math;
const palettes = [
  ["#17143f", "#8552d6", "#cc9cff"],
  ["#082246", "#008da8", "#60ffec"],
  ["#341121", "#db491f", "#ffb65c"],
];
const fields = new WeakMap();

function field(ctx, { family, level, seed }) {
  const last = fields.get(ctx);
  if (last && last.family === family && last.level === level && last.seed === seed) return last;
  let n = Math.floor(seed * 65521);
  const random = () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296;
  const stars = [],
    points = [];
  for (let i = 0; i < 3600; i++) {
    const z = 2 * random() - 1,
      r = Math.sqrt(1 - z * z),
      a = random() * PI * 2;
    const x = cos(a) * r,
      y = sin(a) * r;
    stars.push([x * 80, y * 80, z * 80, random()]);
    if (level < 2) {
      const rock = sin(x * 12 + z * 5 + seed * 10) + cos(y * 16 - z * 8) + sin((x + y) * 22);
      const density = rock * 0.61;
      if (density > -0.28) points.push([x, y, z, density]);
    }
  }
  if (level === 3) {
    const roll = family === 2 ? 0.13 - seed * 0.26 : -0.28 + seed * 0.14;
    const tilt = family === 2 ? 1.36 + seed * 0.04 : 1.08 + seed * 0.12;
    for (let i = 0; i < 4600; i++) {
      const disk = family === 2;
      const r = disk ? 0.56 + random() ** 2 * 1.68 : 0.08 + random() * 2.1;
      const arm = i % (family === 1 ? 2 : 3);
      const a = disk
        ? random() * 2 * PI
        : (arm * 2 * PI) / (family === 1 ? 2 : 3) -
          3.9 * Math.log(1 + r * 1.8) +
          seed * 4 +
          (random() + random() - 1) * 0.78;
      const x = cos(a) * r,
        y = sin(a) * r,
        z = (random() - 0.5) * (disk ? 0.024 : 0.092);
      const t = y * cos(tilt) + z * sin(tilt);
      points.push([
        x * cos(roll) + t * sin(roll),
        t * cos(roll) - x * sin(roll),
        z * cos(tilt) - y * sin(tilt),
        (1 - r / 2.5) * (0.3 + random()),
      ]);
    }
  }
  const scene = { seed, family, level, stars, points };
  fields.set(ctx, scene);
  return scene;
}

export function fallback(ctx, art, yaw = 0, pitch = 0, zoom = 1) {
  const { width, height } = ctx.canvas;
  const { family, level, seed, stars, points } = field(ctx, art);
  const [dark, middle, light] = palettes[family];
  const cx = width / 2,
    cy = height / 2,
    scale = (height * zoom) / 2.8;
  const sy = sin(yaw),
    ny = cos(yaw),
    sp = sin(pitch),
    np = cos(pitch);
  // Inverse of the camera rotations in space.mjs, with the same perspective.
  function project(x, y, z) {
    const u = x * ny - z * sy,
      v = x * sy + z * ny;
    const d = y * sp + v * np,
      k = (5 * scale) / (5 - d);
    return [cx + u * k, cy - (y * np - v * sp) * k, d, k];
  }
  function circle(x, y, r, fill) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * PI);
    ctx.fill();
  }
  function halo(x, y, r, tint) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, tint);
    g.addColorStop(1, tint.slice(0, 7) + "00");
    circle(x, y, r, g);
  }

  ctx.save();
  ctx.fillStyle = "#05081a";
  ctx.fillRect(0, 0, width, height);
  halo(cx, cy, height * 1.55, dark);
  ctx.fillStyle = "#d7e9ff";
  for (const [x, y, z, h] of stars) {
    const [u, v, , k] = project(x, y, z);
    if (k <= 0 || u < 0 || v < 0 || u >= width || v >= height) continue;
    const s = Math.max(0.85, (height / 170) * h * h);
    ctx.globalAlpha = 0.23 + 0.72 * h * h;
    ctx.fillRect(u, v, s, s);
  }
  ctx.globalAlpha = 1;

  if (level === 3) {
    const hole = family === 2;
    ctx.globalCompositeOperation = "lighter";
    halo(cx, cy, scale * 1.27, middle + "66");
    if (family === 1) {
      const [x, y, , k] = project(-1.75, 0.35, -0.5);
      halo(x, y, 0.34 * k, middle + "b0");
      halo(x, y, 0.15 * k, light);
      halo(x, y, 0.072 * k, "#ffffff");
    }
    // Draw the back half, then the core, then the nearer particles.
    for (const front of [false, true]) {
      for (const [x, y, z, h] of points) {
        const [u, v, d, k] = project(x, y, z);
        if (d > 0 !== front) continue;
        const s = Math.max(0.95, k * (0.007 + 0.012 * h));
        ctx.fillStyle = h > 0.78 ? "#fff6ee" : light;
        ctx.globalAlpha = Math.min(0.95, h * 0.84);
        ctx.fillRect(u - s / 2, v - s / 2, s, s);
      }
      ctx.globalAlpha = 1;
      if (!front) {
        halo(cx, cy, 0.68 * scale, light);
        if (hole) {
          ctx.globalCompositeOperation = "source-over";
          circle(cx, cy, 0.451 * scale, "#fff4b0");
          circle(cx, cy, 0.43 * scale, "#090308");
          ctx.globalCompositeOperation = "lighter";
        } else halo(cx, cy, 0.24 * scale, "#ffffff");
      }
    }
  } else {
    const radius = level === 0 ? 0.82 : 0.77;
    const sun = project(-0.82, 0.6, 0.39);
    function globe([u, v, , k], r) {
      const size = k * r;
      halo(u, v, size * 1.31, light + "9a");
      const a = (sun[0] - cx) / scale,
        b = (sun[1] - cy) / scale;
      const fill = ctx.createRadialGradient(u + a * size * 0.68, v + b * size * 0.68, 0, u, v, size * 1.05);
      fill.addColorStop(0, "#f8fbff");
      fill.addColorStop(0.22, light);
      fill.addColorStop(0.52, middle);
      fill.addColorStop(0.92, dark);
      fill.addColorStop(1, light);
      circle(u, v, size, fill);
    }
    // A common tilted equator keeps weather bands and rings aligned.
    const tilt = 0.24 + seed * 0.15,
      roll = family === 2 ? -0.31 : 0.27;
    function loop(r, y, front) {
      ctx.beginPath();
      ctx.lineCap = "round";
      let previous;
      for (let i = 0; i <= 96; i++) {
        const a = (i * PI) / 48;
        const x = r * cos(a),
          z = r * sin(a);
        const lat = y + (front === undefined ? 0.014 * sin(5 * a + 2 * y + seed * 9) : 0);
        const t = lat * cos(tilt) - z * sin(tilt);
        const [u, v, d] = project(
          x * cos(roll) - t * sin(roll),
          x * sin(roll) + t * cos(roll),
          z * cos(tilt) + lat * sin(tilt),
        );
        if (previous && (front === undefined ? d > (radius * radius) / 5 : d > 0 === front)) {
          ctx.moveTo(previous[0], previous[1]);
          ctx.lineTo(u, v);
        }
        previous = [u, v];
      }
      ctx.stroke();
    }
    // Project the orbit and split at the planet's depth for correct occlusion.
    function rings(front) {
      ctx.strokeStyle = light;
      for (let band = 0; band < 14; band++) {
        const r = 1.04 + band * 0.055;
        ctx.globalAlpha = band === 9 ? 0.08 : 0.19 + 0.36 * sin(band * 2) ** 2;
        ctx.lineWidth = Math.max(0.6, scale * 0.034);
        loop(r, 0, front);
      }
      ctx.globalAlpha = 1;
    }
    const flip = family === 2 ? -1 : 1,
      s = seed * PI * 2;
    const moons =
      level === 0
        ? []
        : level === 1
          ? [
              [
                project(1.29 + 0.14 * sin(s), flip * (0.36 + 0.23 * cos(s)), -0.34 + 0.4 * cos(s)),
                [0.23, 0.3, 0.365][family],
              ],
              [project(-1.41 + 0.14 * cos(s), flip * (-0.54 + 0.18 * sin(s)), 0.34), 0.115],
            ]
          : [
              [project(1.59, flip * (-0.57 + 0.22 * sin(s)), 0.29), 0.135],
              [project(-1.52, flip * (0.68 + 0.21 * cos(s)), -0.16), 0.083],
            ];
    for (const front of [false, true]) {
      if (level === 2) rings(front);
      for (const [center, r] of moons) if (center[2] > 0 === front) globe(center, r);
      if (front) break;
      globe(project(0, 0, 0), radius);
      ctx.save();
      ctx.clip();
      if (level === 2) {
        for (let i = -28; i <= 28; i++) {
          const y = (radius * i) / 29;
          ctx.strokeStyle = sin(i * 1.7 + seed * 12) > 0 ? "#fffbe9" : dark;
          ctx.globalAlpha = 0.08 + 0.25 * sin(i * 2.36) ** 2;
          ctx.lineWidth = scale * (0.009 + 0.023 * cos(i * 1.65) ** 2);
          loop(Math.sqrt(radius * radius - y * y), y);
        }
      }
      for (const [x, y, z, h] of points) {
        const [u, v, d, k] = project(x * radius, y * radius, z * radius);
        if (d < (radius * radius) / 5) continue;
        ctx.globalAlpha = 0.08 + 0.095 * Math.max(0, h);
        circle(u, v, k * radius * 0.028, h > 0.57 ? "#fff3d0" : dark);
      }
      ctx.restore();
    }
  }
  ctx.restore();
}
