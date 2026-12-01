// WGSL compute kernel for batch ray tracing. Structurally mirrors the CPU
// kernel in src/core/trace.ts (same conic quadric coefficients, sag-branch
// check, aperture ring, mirror back-face block, reflection/refraction and
// bounce loop). One invocation traces one pupil ray; the UI dispatches
// ceil(count/64) workgroups of 64 threads.

export const RAYTRACE_WGSL = /* wgsl */ `
struct Params {
  p0: vec4<f32>, // x: count, y: mode (0 disk, 1 grid), z: gridN, w: seed
  p1: vec4<f32>, // xyz: incoming direction, w: pupil radius
  p2: vec4<f32>, // xyz: pupil center
  p3: vec4<f32>, // xyz: pupil U basis
  p4: vec4<f32>, // xyz: pupil V basis
};

struct Surface {
  c: vec4<f32>,    // xyz center; w kind (0 mirror, 1 refractor, 2 detector)
  axR: vec4<f32>,  // xyz frame axis a; w signed R (|R|>=1e20 => plane)
  uD: vec4<f32>,   // xyz frame u; w diameter
  vO: vec4<f32>,   // xyz frame v; w obscuration diameter
  p: vec4<f32>,    // x K; y asphere coeff count; z nBefore; w nAfter
  asp: vec4<f32>,  // a4, a6, a8, a10
};

struct RayResult {
  p: vec4<f32>,    // xyz detector hit global; w status
  img: vec4<f32>,  // xy detector image coords; zw normalized pupil uv
  info: vec4<f32>, // x bounces
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(2) var<storage, read_write> results: array<RayResult>;

const PI: f32 = 3.141592653589793;

fn lcg(seed: u32) -> f32 {
  var s = seed;
  s = s * 1664525u + 1013904223u;
  return f32(s >> 8u) / 16777216.0;
}

// WGSL has no hypot() builtin; provide sqrt-based lengths.
fn len2(x: f32, y: f32) -> f32 { return sqrt(x * x + y * y); }
fn len3(x: f32, y: f32, z: f32) -> f32 { return sqrt(x * x + y * y + z * z); }

fn conic_sag(R: f32, K: f32, r: f32) -> f32 {
  if (R > 1e20 || R < -1e20) { return 0.0; }
  let r2 = r * r;
  let disc = 1.0 - (1.0 + K) * r2 / (R * R);
  let sq = sqrt(max(0.0, disc));
  return r2 / (R * (1.0 + sq));
}

fn asph_sag(s: Surface, r: f32) -> f32 {
  let n = i32(s.p.y);
  var sum = 0.0;
  var rp = r * r * r * r;
  let c = array<f32, 4>(s.asp.x, s.asp.y, s.asp.z, s.asp.w);
  for (var i = 0; i < 4; i++) {
    if (i >= n) { break; }
    sum = sum + c[i] * rp;
    rp = rp * r * r;
  }
  return sum;
}

fn full_sag(s: Surface, r: f32) -> f32 {
  return conic_sag(s.axR.w, s.p.x, r) + asph_sag(s, r);
}

fn asph_deriv(s: Surface, r: f32) -> f32 {
  if (r <= 1e-12) { return 0.0; }
  let n = i32(s.p.y);
  var sum = 0.0;
  var power = 4.0;
  var rp = r * r * r;
  let c = array<f32, 4>(s.asp.x, s.asp.y, s.asp.z, s.asp.w);
  for (var i = 0; i < 4; i++) {
    if (i >= n) { break; }
    sum = sum + power * c[i] * rp;
    power = power + 2.0;
    rp = rp * r * r;
  }
  return sum;
}

fn conic_deriv(R: f32, K: f32, r: f32, zc: f32) -> f32 {
  if (R > 1e20 || R < -1e20) { return 0.0; }
  let denom = R - (1.0 + K) * zc;
  if (abs(denom) < 1e-12) { return 0.0; }
  return r / denom;
}

struct Hit {
  valid: bool,
  t: f32,
  px: f32, py: f32, pz: f32, // global hit point
  r: f32,
  nx: f32, ny: f32, nz: f32, // global normal
  blocked: bool,
  surfIdx: i32,
}

fn no_hit() -> Hit {
  return Hit(false, 1e30, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, false, -1);
}

// Intersect one surface; returns the nearest aperture/branch-valid root.
fn hit_surface(s: Surface, idx: i32, ox: f32, oy: f32, oz: f32,
               dx: f32, dy: f32, dz: f32, tMin: f32, ldz: f32) -> Hit {
  let isPlane = s.axR.w > 1e20 || s.axR.w < -1e20;
  let halfD = s.uD.w * 0.5;
  let halfO = s.vO.w * 0.5;
  let isBlocked = s.c.w == 0.0 && ldz > 1e-6;
  let hasAsph = s.p.y > 0.5;

  var seeds: array<f32, 2> = array<f32, 2>(0.0, 0.0);
  var nSeeds: i32 = 0;
  if (isPlane) {
    if (abs(dz) > 1e-14) {
      let t = -oz / dz;
      if (t > tMin) { seeds[0] = t; nSeeds = 1; }
    }
  } else {
    let K = s.p.x;
    let R = s.axR.w;
    let A = dx * dx + dy * dy + (1.0 + K) * dz * dz;
    let B = 2.0 * (ox * dx + oy * dy - R * dz + (1.0 + K) * oz * dz);
    let C = ox * ox + oy * oy - 2.0 * R * oz + (1.0 + K) * oz * oz;
    if (abs(A) < 1e-14) {
      if (abs(B) > 1e-14) {
        let t = -C / B;
        if (t > tMin) { seeds[0] = t; nSeeds = 1; }
      }
    } else {
      let disc = B * B - 4.0 * A * C;
      if (disc >= -1e-9 * (1.0 + abs(B * B))) {
        let sq = sqrt(max(0.0, disc));
        let ta = (-B - sq) / (2.0 * A);
        let tb = (-B + sq) / (2.0 * A);
        if (ta > tMin) { seeds[0] = ta; nSeeds = 1; }
        if (tb > tMin && abs(tb - ta) > 1e-9) {
          if (nSeeds == 0) { seeds[0] = tb; nSeeds = 1; }
          else { seeds[1] = tb; nSeeds = 2; }
        }
      }
    }
  }

  var bestT = 1e30;
  var bx = 0.0; var by = 0.0; var bz = 0.0; var br = 0.0;
  var have = false;

  for (var ri = 0; ri < 2; ri++) {
    if (ri >= nSeeds) { break; }
    var t = seeds[ri];
    if (hasAsph) {
      for (var it = 0; it < 6; it++) {
        let hx = ox + t * dx;
        let hy = oy + t * dy;
        let zr = oz + t * dz;
        let rr = len2(hx, hy);
        let zs = full_sag(s, rr);
        let g = zr - zs;
        var drdt = 0.0;
        if (rr > 1e-12) { drdt = (hx * dx + hy * dy) / rr; }
        let zp = conic_deriv(s.axR.w, s.p.x, rr, conic_sag(s.axR.w, s.p.x, rr)) + asph_deriv(s, rr);
        let dg = dz - zp * drdt;
        if (abs(dg) < 1e-14) { break; }
        let tn = t - g / dg;
        if (tn != tn || tn > 1e20 || tn < -1e20) { break; }
        t = tn;
        if (abs(g) < 1e-10) { break; }
      }
    }
    let hx = ox + t * dx;
    let hy = oy + t * dy;
    let hz = oz + t * dz;
    let hr = len2(hx, hy);
    if (!isPlane || hasAsph) {
      let zBranch = full_sag(s, hr);
      if (abs(hz - zBranch) > 1e-2) { continue; }
    }
    if (hr > halfD + 1e-6) { continue; }
    if (hr < halfO - 1e-6) { continue; }
    if (t < bestT) {
      bestT = t; have = true;
      bx = hx; by = hy; bz = hz; br = hr;
    }
  }

  if (!have) { return no_hit(); }

  var nlx: f32 = 0.0;
  var nly: f32 = 0.0;
  var nlz: f32 = 0.0;
  if (!hasAsph) {
    if (isPlane) {
      nlx = 0.0; nly = 0.0; nlz = 1.0;
    } else {
      nlx = 2.0 * bx;
      nly = 2.0 * by;
      nlz = -2.0 * s.axR.w + 2.0 * (1.0 + s.p.x) * bz;
      var l = len3(nlx, nly, nlz);
      if (l < 1e-12) { l = 1.0; }
      nlx = nlx / l; nly = nly / l; nlz = nlz / l;
    }
  } else {
    let zp = conic_deriv(s.axR.w, s.p.x, br, conic_sag(s.axR.w, s.p.x, br)) + asph_deriv(s, br);
    if (br < 1e-12) { nlx = 0.0; nly = 0.0; nlz = 1.0; }
    else {
      nlx = (-zp * bx) / br;
      nly = (-zp * by) / br;
      nlz = 1.0;
      let l = len3(nlx, nly, nlz);
      nlx = nlx / l; nly = nly / l; nlz = nlz / l;
    }
  }
  var nx = nlx * s.uD.x + nly * s.vO.x + nlz * s.axR.x;
  var ny = nlx * s.uD.y + nly * s.vO.y + nlz * s.axR.y;
  var nz = nlx * s.uD.z + nly * s.vO.z + nlz * s.axR.z;
  let nl = len3(nx, ny, nz);
  nx = nx / nl; ny = ny / nl; nz = nz / nl;

  let px = s.c.x + bx * s.uD.x + by * s.vO.x + bz * s.axR.x;
  let py = s.c.y + bx * s.uD.y + by * s.vO.y + bz * s.axR.y;
  let pz = s.c.z + bx * s.uD.z + by * s.vO.z + bz * s.axR.z;

  return Hit(true, bestT, px, py, pz, br, nx, ny, nz, isBlocked, idx);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let count = u32(params.p0.x);
  if (i >= count) { return; }
  let mode = u32(params.p0.y);
  let gridN = u32(params.p0.z);
  let seed = u32(params.p0.w);

  var pu: f32 = 0.0;
  var pv: f32 = 0.0;
  if (mode == 1u) {
    let gx = i % gridN;
    let gy = i / gridN;
    let denom = max(1u, gridN - 1u);
    pu = (f32(gx) / f32(denom)) * 2.0 - 1.0;
    pv = (f32(gy) / f32(denom)) * 2.0 - 1.0;
  } else {
    let r1 = lcg(seed + i * 2u + 1u);
    let r2 = lcg(seed + i * 2u + 2u);
    let rr = sqrt(r1);
    let phi = 2.0 * PI * r2;
    pu = rr * cos(phi);
    pv = rr * sin(phi);
  }

  let Rp = params.p1.w;
  var ox = params.p2.x + pu * Rp * params.p3.x + pv * Rp * params.p4.x;
  var oy = params.p2.y + pu * Rp * params.p3.y + pv * Rp * params.p4.y;
  var oz = params.p2.z + pu * Rp * params.p3.z + pv * Rp * params.p4.z;
  var dx = params.p1.x;
  var dy = params.p1.y;
  var dz = params.p1.z;
  let dl = len3(dx, dy, dz);
  dx = dx / dl; dy = dy / dl; dz = dz / dl;

  var status: f32 = 2.0;
  var bounces: f32 = 0.0;
  var hpx = 0.0; var hpy = 0.0; var hpz = 0.0;
  var ix = 0.0; var iy = 0.0;
  var exclude: i32 = -1;

  for (var b = 0; b < 12; b++) {
    var best: Hit = no_hit();
    let nSurf = arrayLength(&surfaces);
    for (var si = 0u; si < nSurf; si = si + 1u) {
      let sii = i32(si);
      if (sii == exclude) { continue; }
      let s = surfaces[si];
      let rx = ox - s.c.x; let ry = oy - s.c.y; let rz = oz - s.c.z;
      let lox = rx * s.uD.x + ry * s.uD.y + rz * s.uD.z;
      let loy = rx * s.vO.x + ry * s.vO.y + rz * s.vO.z;
      let loz = rx * s.axR.x + ry * s.axR.y + rz * s.axR.z;
      let ldx = dx * s.uD.x + dy * s.uD.y + dz * s.uD.z;
      let ldy = dx * s.vO.x + dy * s.vO.y + dz * s.vO.z;
      let ldz = dx * s.axR.x + dy * s.axR.y + dz * s.axR.z;
      let h = hit_surface(s, sii, lox, loy, loz, ldx, ldy, ldz, 1e-4, ldz);
      if (h.valid && h.t < best.t) { best = h; }
    }
    if (!best.valid) { break; }
    bounces = bounces + 1.0;
    let s = surfaces[best.surfIdx];
    if (s.c.w == 2.0) {
      status = 0.0;
      hpx = best.px; hpy = best.py; hpz = best.pz;
      ix = (best.px - s.c.x) * s.uD.x + (best.py - s.c.y) * s.uD.y + (best.pz - s.c.z) * s.uD.z;
      iy = (best.px - s.c.x) * s.vO.x + (best.py - s.c.y) * s.vO.y + (best.pz - s.c.z) * s.vO.z;
      break;
    }
    if (best.blocked) { status = 1.0; break; }
    if (s.c.w == 0.0) {
      let nd = best.nx * dx + best.ny * dy + best.nz * dz;
      dx = dx - 2.0 * nd * best.nx;
      dy = dy - 2.0 * nd * best.ny;
      dz = dz - 2.0 * nd * best.nz;
      let l2 = len3(dx, dy, dz);
      dx = dx / l2; dy = dy / l2; dz = dz / l2;
    } else {
      var nx = best.nx; var ny = best.ny; var nz = best.nz;
      if (nx * dx + ny * dy + nz * dz > 0.0) { nx = -nx; ny = -ny; nz = -nz; }
      let cosi = -(nx * dx + ny * dy + nz * dz);
      let eta = s.p.z / s.p.w;
      let sin2t = eta * eta * (1.0 - cosi * cosi);
      if (sin2t > 1.0) { status = 3.0; break; }
      let cost = sqrt(max(0.0, 1.0 - sin2t));
      dx = eta * dx + (eta * cosi - cost) * nx;
      dy = eta * dy + (eta * cosi - cost) * ny;
      dz = eta * dz + (eta * cosi - cost) * nz;
      let l2 = len3(dx, dy, dz);
      dx = dx / l2; dy = dy / l2; dz = dz / l2;
    }
    ox = best.px; oy = best.py; oz = best.pz;
    exclude = best.surfIdx;
  }

  results[i] = RayResult(
    vec4<f32>(hpx, hpy, hpz, status),
    vec4<f32>(ix, iy, pu, pv),
    vec4<f32>(bounces, 0.0, 0.0, 0.0),
  );
}
`;
