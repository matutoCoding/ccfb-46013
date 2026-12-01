// Three built-in test designs, one per supported configuration.
//
// Coordinate convention (see types.ts): global Z is the main axis, incoming
// light travels +Z (front at low z, primary at high z); transverse X/Y.
// Each surface's `axis` is its local +sag axis. For mirrors `axis` points to
// the coated side (the side useful imaging rays arrive from); R is signed in
// that local frame (centre of curvature at local z = R).
//
// The paraxial numbers are chosen so the analytic EFL is exact/round and are
// independently checked by scripts/verify.ts (must agree within 0.01%).

import type { OpticalSystem } from './types';

const DEG = Math.PI / 180;

/** 1) Newtonian 200 mm f/5 — the exact mirror the user is grinding. */
export const NEWTONIAN_200F5: OpticalSystem = {
  id: 'builtin-newton-200f5',
  name: '牛顿式 200mm f/5（磨镜测试样例）',
  config: 'newtonian',
  description:
    '200 mm 口径、R=2000 mm 抛物面主镜（f/5，EFL=1000 mm），45° 平面副镜折转 90° 至侧面焦平面。' +
    '对应论坛里磨三个月的那块 200 主镜：抛物面 K=-1 轴上无球差，轴外彗差是牛顿式的固有像差。',
  wavelengthNm: 550,
  sysAxis: [0, 0, 1],
  sysU: [1, 0, 0],
  sysV: [0, 1, 0],
  pupilCenter: [0, 0, 0],
  pupilRadius: 100,
  pupilU: [1, 0, 0],
  pupilV: [0, 1, 0],
  targetEFL: 1000,
  builtin: true,
  tube: {
    length: 1000,
    innerDiameter: 220,
    spiderVanes: 4,
    spiderWidth: 1.6,
    focuser: '侧面 2" 调焦座，位于 z≈150、折转光轴 +X 方向',
    baffles: [180, 320, 500, 700],
  },
  fields: [
    { u: 0, v: 0, label: '轴上 0°' },
    { u: 0.25, v: 0, label: '0.25°' },
    { u: 0.5, v: 0, label: '0.5°' },
    { u: 0, v: 0.5, label: 'Y 0.5°' },
    { u: 0.5, v: 0.5, label: '对角 0.71°' },
  ],
  surfaces: [
    {
      id: 'newt-primary',
      name: '主镜（抛物面）',
      kind: 'mirror',
      role: 'primary',
      center: [0, 0, 1000],
      axis: [0, 0, -1], // coated face points toward front (-Z)
      R: 2000, // local R>0 -> CoC at C + R*axis = z=-1000; focus at z=0
      K: -1,
      diameter: 200,
      obscuration: 0,
      draggable: true,
      dragAxis: 'z',
      color: '#8fd0ff',
    },
    {
      id: 'newt-diagonal',
      name: '平面副镜（45°）',
      kind: 'mirror',
      role: 'diagonal',
      // normal = (1/√2,0,1/√2): post-primary ray (0,0,-1) -> (+1,0,0)
      center: [0, 0, 150],
      axis: [Math.SQRT1_2, 0, Math.SQRT1_2],
      R: Infinity,
      K: 0,
      diameter: 52,
      obscuration: 0,
      draggable: true,
      dragAxis: 'z',
      color: '#e8c87a',
    },
    {
      id: 'newt-image',
      name: '焦平面 / 相机',
      kind: 'detector',
      role: 'image',
      // folded focus of F0=(0,0,0) reflected across x+z=150 -> (150,0,150)
      center: [150, 0, 150],
      axis: [1, 0, 0], // output propagation +X
      R: Infinity,
      K: 0,
      diameter: 90,
      obscuration: 0,
      draggable: true,
      dragAxis: 'x',
      color: '#7CFC9A',
    },
  ],
};

/** 2) Classical Cassegrain 200 mm f/10: parabolic primary + hyperbolic secondary. */
export const CASSEGRAIN_200F10: OpticalSystem = {
  id: 'builtin-cass-200f10',
  name: '卡塞格林 200mm f/10（经典双反）',
  config: 'cassegrain',
  description:
    '主镜 R=1000 mm 抛物面（f1=500，f/2.5），副镜 R=-320 mm 双曲面（放大率 m=4），' +
    '系统 EFL=2000 mm（f/10）。主镜中央 Φ60 通光孔（容纳离轴回程光束），副镜 Φ72 遮挡约 36%。' +
    '经典卡塞格林轴上球差为零，轴外彗差由双曲面副镜部分校正。',
  wavelengthNm: 550,
  sysAxis: [0, 0, 1],
  sysU: [1, 0, 0],
  sysV: [0, 1, 0],
  pupilCenter: [0, 0, -60],
  pupilRadius: 100,
  pupilU: [1, 0, 0],
  pupilV: [0, 1, 0],
  targetEFL: 2000,
  builtin: true,
  tube: {
    length: 480,
    innerDiameter: 230,
    spiderVanes: 4,
    spiderWidth: 1.2,
    focuser: '后端中央孔调焦座（主镜后 100 mm 焦平面）',
    baffles: [120, 240],
  },
  fields: [
    { u: 0, v: 0, label: '轴上 0°' },
    { u: 0.15, v: 0, label: '0.15°' },
    { u: 0.3, v: 0, label: '0.3°' },
    { u: 0, v: 0.3, label: 'Y 0.3°' },
    { u: 0.3, v: 0.3, label: '对角 0.42°' },
  ],
  surfaces: [
    {
      id: 'cass-primary',
      name: '主镜（抛物面 + 中央孔）',
      kind: 'mirror',
      role: 'primary',
      center: [0, 0, 400],
      axis: [0, 0, -1],
      R: 1000, // f1 = 500; primary paraxial focus at z = 400-500 = -100
      K: -1,
      diameter: 200,
      obscuration: 60, // rear light passage hole (sized for off-axis return beam)
      draggable: true,
      dragAxis: 'z',
      color: '#8fd0ff',
    },
    {
      id: 'cass-secondary',
      name: '副镜（双曲面，凸）',
      kind: 'mirror',
      role: 'secondary',
      center: [0, 0, 20], // d = 400-20 = 380; q = f1-d = 120
      axis: [0, 0, 1], // coated face toward primary (+Z)
      R: -320, // convex in local frame; paraxial condition gives |R2|=320
      K: -(25 / 9), // hyperbola for m=4: K2 = -((m+1)/(m-1))^2
      diameter: 72,
      obscuration: 0,
      draggable: true,
      dragAxis: 'z',
      color: '#e8c87a',
    },
    {
      id: 'cass-image',
      name: '焦平面 / 相机',
      kind: 'detector',
      role: 'image',
      center: [0, 0, 500], // b = 100 behind primary; L = d+b = 480; EFL = L*f1/q = 2000
      axis: [0, 0, 1],
      R: Infinity,
      K: 0,
      diameter: 80,
      obscuration: 0,
      draggable: true,
      dragAxis: 'z',
      color: '#7CFC9A',
    },
  ],
};

/** 3) Schmidt-Cassegrain 200 mm f/10: BK7 Schmidt corrector + spherical primary + conic secondary. */
export const SCT_200F10: OpticalSystem = {
  id: 'builtin-sct-200f10',
  name: '施密特卡塞格林 200mm f/10（SCT）',
  config: 'sct',
  description:
    '前端 BK7 施密特改正板（R=∞ 基底 + 四/六次非球面），主镜 R=800 mm 球面（f1=400，f/2），' +
    '副镜 R=-250 mm 圆锥面（放大率 m=5），EFL 精确 2000 mm。改正板校正球面主镜球差，' +
    '副镜圆锥系数与改正板非球面共同平衡彗差/像散，是商用 SCT 的典型结构。',
  wavelengthNm: 550,
  sysAxis: [0, 0, 1],
  sysU: [1, 0, 0],
  sysV: [0, 1, 0],
  pupilCenter: [0, 0, -40],
  pupilRadius: 100,
  pupilU: [1, 0, 0],
  pupilV: [0, 1, 0],
  targetEFL: 2000,
  builtin: true,
  tube: {
    length: 420,
    innerDiameter: 232,
    spiderVanes: 0, // corrector plate supports the secondary
    spiderWidth: 0,
    focuser: '后端主镜孔调焦（主镜后 200 mm 焦平面）',
    baffles: [150, 260],
  },
  fields: [
    { u: 0, v: 0, label: '轴上 0°' },
    { u: 0.15, v: 0, label: '0.15°' },
    { u: 0.3, v: 0, label: '0.3°' },
    { u: 0, v: 0.3, label: 'Y 0.3°' },
    { u: 0.3, v: 0.3, label: '对角 0.42°' },
  ],
  surfaces: [
    {
      id: 'sct-corrector-front',
      name: '施密特改正板前表面（非球面）',
      kind: 'refractor',
      role: 'correctorFront',
      center: [0, 0, 0],
      axis: [0, 0, 1],
      R: Infinity,
      K: 0,
      // Optimised with scripts/tune.ts + scripts/eval-field.ts against the CPU
      // kernel: a4 ≈ -1e-9 mm^-3 cancels the spherical primary's SA ridge.
      asphere: [-1.0e-9], // a4 r^4 term (a6 found unnecessary)
      diameter: 200,
      obscuration: 0,
      nBefore: 1,
      nAfter: 1.5187, // BK7 @550 nm
      glassBeforeId: 'air',
      glassAfterId: 'bk7',
      draggable: false,
      color: '#b9a7ff',
    },
    {
      id: 'sct-corrector-back',
      name: '改正板后表面（平面，厚 8 mm）',
      kind: 'refractor',
      role: 'correctorBack',
      center: [0, 0, 8],
      axis: [0, 0, 1],
      R: Infinity,
      K: 0,
      diameter: 200,
      obscuration: 0,
      nBefore: 1.5187,
      nAfter: 1,
      glassBeforeId: 'bk7',
      glassAfterId: 'air',
      color: '#b9a7ff',
    },
    {
      id: 'sct-primary',
      name: '主镜（球面 + 中央孔）',
      kind: 'mirror',
      role: 'primary',
      center: [0, 0, 380],
      axis: [0, 0, -1],
      R: 800, // f1 = 400
      K: 0, // spherical primary (classic SCT)
      diameter: 200,
      obscuration: 60, // central baffle/hole for the returning beam
      draggable: true,
      dragAxis: 'z',
      color: '#8fd0ff',
    },
    {
      id: 'sct-secondary',
      name: '副镜（圆锥面，凸）',
      kind: 'mirror',
      role: 'secondary',
      center: [0, 0, 80], // d = 380-80 = 300; q = f1-d = 100
      axis: [0, 0, 1],
      R: -250, // paraxial: a=0.25, L=500 -> |R2|=250
      K: -2.75, // tuned hyperbolic conic (with the corrector a4) for on-axis correction
      diameter: 72,
      obscuration: 0,
      draggable: true,
      dragAxis: 'z',
      color: '#e8c87a',
    },
    {
      id: 'sct-image',
      name: '焦平面 / 相机',
      kind: 'detector',
      role: 'image',
      center: [0, 0, 580], // b = 200; L = d+b = 500; EFL = 500*400/100 = 2000
      axis: [0, 0, 1],
      R: Infinity,
      K: 0,
      diameter: 80,
      obscuration: 0,
      draggable: true,
      dragAxis: 'z',
      color: '#7CFC9A',
    },
  ],
};

export const BUILTIN_DESIGNS: OpticalSystem[] = [NEWTONIAN_200F5, CASSEGRAIN_200F10, SCT_200F10];

export function cloneSystem(sys: OpticalSystem): OpticalSystem {
  // structuredClone preserves Infinity (plane radii) which JSON would turn into null.
  return structuredClone(sys);
}

export function getBuiltin(id: string): OpticalSystem | undefined {
  return BUILTIN_DESIGNS.find((d) => d.id === id);
}

/** Analytic paraxial EFL from the chosen geometry (the "解析公式" reference). */
export function analyticEFL(sys: OpticalSystem): { efl: number; formula: string; detail: string } {
  const byRole = (role: string) => sys.surfaces.find((s) => s.role === role);
  const primary = byRole('primary');
  const image = byRole('image');
  if (!primary || !image) return { efl: sys.targetEFL, formula: 'target', detail: 'no primary/image' };

  const f1 = Math.abs(primary.R) / 2; // primary focal length magnitude

  if (sys.config === 'newtonian') {
    // Flat fold has zero power; EFL = primary focal length.
    return {
      efl: f1,
      formula: 'f = |R_primary| / 2',
      detail: `R=${primary.R} mm → f1=${f1} mm；45° 平面副镜无光焦度，仅折转光路`,
    };
  }

  // Cassegrain / SCT two-mirror paraxial relation (corrector plate has zero
  // paraxial power: base R=∞ + r^4 terms vanish at the vertex).
  const secondary = byRole('secondary');
  if (!secondary) return { efl: f1, formula: 'f = f1', detail: 'no secondary' };
  // axial separation primary vertex -> secondary vertex along sysAxis (+Z front->rear)
  const d =
    (primary.center[0] - secondary.center[0]) * sys.sysAxis[0] +
    (primary.center[1] - secondary.center[1]) * sys.sysAxis[1] +
    (primary.center[2] - secondary.center[2]) * sys.sysAxis[2];
  // secondary -> detector distance along the post-secondary axis (= sysAxis for coaxial)
  const L =
    (image.center[0] - secondary.center[0]) * sys.sysAxis[0] +
    (image.center[1] - secondary.center[1]) * sys.sysAxis[1] +
    (image.center[2] - secondary.center[2]) * sys.sysAxis[2];
  const q = f1 - d; // distance secondary -> primary paraxial focus
  const m = L / q; // secondary magnification
  const efl = f1 * m; // = L * f1 / (f1 - d)
  return {
    efl,
    formula: 'f = f1 · m = L · f1 / (f1 − d),  m = L / (f1 − d)',
    detail: `f1=${f1} mm, d=${d.toFixed(2)} mm, L=${L.toFixed(2)} mm, q=${q.toFixed(2)} mm, m=${m.toFixed(4)} → f=${efl.toFixed(3)} mm`,
  };
}

export { DEG };
