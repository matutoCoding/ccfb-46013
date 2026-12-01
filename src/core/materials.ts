// Glass catalogue (Cauchy coefficients fitted around the visible band).
// n(λ µm) = A + B/λ² + C/λ⁴. Values are representative of common glasses;
// the optical layouts here are primarily reflective, glass matters for the
// Schmidt corrector and any future refractive elements.

import type { Glass } from './types';

export const GLASSES: Glass[] = [
  {
    id: 'air',
    name: '空气 Air',
    nD: 1.0,
    abbe: 0,
    cauchy: [1.0, 0.0, 0.0],
    note: 'n = 1',
  },
  {
    id: 'bk7',
    name: 'BK7 冕牌玻璃',
    nD: 1.5168,
    abbe: 64.2,
    // Cauchy fit consistent with n(550nm)≈1.5187, n(486nm)≈1.5224
    cauchy: [1.5046, 0.00435, 0.000028],
    note: '最常用的望远镜改正镜材料',
  },
  {
    id: 'k9',
    name: 'K9 玻璃',
    nD: 1.5163,
    abbe: 64.1,
    cauchy: [1.5041, 0.00432, 0.000028],
    note: '国产 BK7 等价牌号',
  },
  {
    id: 'f2',
    name: 'F2 火石玻璃',
    nD: 1.6200,
    abbe: 36.4,
    cauchy: [1.6030, 0.0103, 0.00011],
    note: '高色散，用于消色差',
  },
  {
    id: 'sf11',
    name: 'SF11 重火石',
    nD: 1.7847,
    abbe: 25.8,
    cauchy: [1.7540, 0.0185, 0.00035],
    note: '高折射率高色散',
  },
  {
    id: 'silica',
    name: '熔融石英 SiO2',
    nD: 1.4585,
    abbe: 67.8,
    cauchy: [1.4449, 0.00342, 0.000012],
    note: '低膨胀，紫外可用',
  },
  {
    id: 'zerodur',
    name: 'Zerodur 微晶玻璃',
    nD: 1.5424,
    abbe: 55.0,
    cauchy: [1.5290, 0.0046, 0.00002],
    note: '零膨胀镜坯，主镜材料',
  },
  {
    id: 'pyrex',
    name: 'Pyrex 硼硅酸盐',
    nD: 1.4740,
    abbe: 65.4,
    cauchy: [1.4620, 0.0036, 0.000015],
    note: '磨镜爱好者常用镜坯',
  },
];

export const GLASS_MAP: Map<string, Glass> = new Map(GLASSES.map((g) => [g.id, g]));

export function glassName(id: string | undefined): string {
  if (!id) return '—';
  return GLASS_MAP.get(id)?.name ?? id;
}
