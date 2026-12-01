# 望远镜光学实验室 · Telescope Optics Lab

一个运行在浏览器里的**反射望远镜光学设计与像质分析系统**。TypeScript + Vite 构建，
光线追迹的高性能热核用 **WGSL compute shader** 写在 **WebGPU** 上，并提供与 WGSL
逐行同构的 **TypeScript CPU 回退核**（无 WebGPU 的浏览器/环境自动使用，数值结果一致）。
设计数据持久化在 **IndexedDB**，支持 JSON 导入/导出与自动保存。

面向「自己磨 200mm 主镜、靠星点/傅科检验判断面形」的业余天文场景：从结构选型、
镜片参数录入、可拖拽光路图，到点列图/像差分解、衍射星点、傅科刀口模拟与公差分析，
全部在一个页面应用内完成，不需要商业光学软件。

## 快速开始

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5180
npm run build      # 类型无关的 Vite 生产构建 -> dist/
npm run preview    # 预览构建产物 http://127.0.0.1:4173
npm run typecheck  # tsc --noEmit 严格类型检查
npm run verify     #  Node 数值验收：近轴焦距误差 + 百万光线性能（见下）
npm run wgsl:check # 用 wgsl_reflect 对 WGSL 做静态解析校验
```

推荐使用支持 WebGPU 的 Chrome/Edge 113+（Windows 上通常可用 D3D12/SwiftShader）。
不支持 WebGPU 时应用自动切换 CPU 核，所有分析功能照常工作（页面右上角徽章显示当前后端）。

### 浏览器内自检

右上角「🧪 精度/性能自检」会：

1. 对三套内置设计计算**近轴追迹 EFL vs 解析公式**的相对误差；
2. 用当前后端（WebGPU 或 CPU）实际追迹 **1,000,000 条**瞳孔光线并计时、报告命中率。

`scripts/smoke.mjs` 是基于 CDP 的无头浏览器端到端冒烟（需要先用
`chrome --headless=new --remote-debugging-port=9222` 启动 Chrome，并 `npm run preview`），
它会遍历全部 7 个页面、检查画布与数据、并运行自检的百万光线基准。

## 七个页面（对应需求）

| 页面 | 路由 | 功能 |
|---|---|---|
| 镜筒方案 | `#/tube` | 牛顿 / 卡塞格林 / 施密特卡塞格林三种结构卡片切换；镜筒长度、内径、蜘蛛支架叶片/宽度、调焦座说明；近轴精度报告；IndexedDB 设计库（保存/载入/删除） |
| 镜片参数 | `#/elements` | 每张光学面录入曲率半径 R、平面开关、圆锥系数 K、口径、中央遮挡、位置 x/z、玻璃材料（Cauchy 折射率随波长解析）、四/六/八/十次非球面系数、间距 Δz；顶部实时显示近轴 EFL 与误差 |
| 光路图 | `#/layout` | XZ 子午截面绘制镜筒、conic/asphere 曲面、轴上/视场光线扇；**拖拽镜片手柄即改位置并实时重算**；遮挡光线红色虚线标注 |
| 点列图·像差 | `#/spot` | 5 个预设视场的点列图（含艾里半径参考圈）、RMS/GEO/EE50/80/90、角秒；最小二乘 Seidel 分解；**彗差、像散、场曲(T/S) 三条按视场分离的曲线**与系数表 |
| 星点模拟 | `#/star` | 由 Seidel 系数生成瞳孔波前相位 + 中央遮挡/蜘蛛纹掩膜，二维 FFT 求 Fraunhofer PSF；Strehl/FWHM/EE；**离焦滑块 + 对焦前后 7 帧序列**；可切换理想艾里 |
| 磨镜检测 | `#/foucault` | 傅科刀口阴影物理模拟：理想球面/抛物面/边缘下垂 TDE/环带/中心凸起/像散/粗糙 7 种预置，ROC、纵向离焦、刀口切深/方向/锐度/缺陷幅度可调，自动扫刀口；**上传实拍傅科照片做归一化互相关(NCC)对比** |
| 公差分析 | `#/tolerance` | 对任一镜片扫描偏心 X/Y、倾斜绕 X/Y（角分）、间距、曲率半径误差；轴上/边缘 RMS 曲线 + 0.05 mm「星点变坏」判定线与插值公差极限；单扰动实时点列与像点平移 |

顶部栏还提供：设计下拉（内置 + IndexedDB 用户设计）、波长切换（486/550/656 nm，
玻璃折射率实时重算）、后端徽章、自检、保存、JSON 导出/导入。工作副本防抖自动保存到
IndexedDB（`__autosave__`），刷新不丢失。

## 三套内置测试设计（均为 200 mm 口径，参数见 `src/core/designs.ts`）

| 设计 | 结构要点 | 解析 EFL | 近轴追迹 EFL | 误差 |
|---|---|---|---|---|
| 牛顿 `builtin-newton-200f5` | 主镜 R=2000、K=−1 抛物面（f/5）；45° 平面副镜 Φ52 折转至侧面焦面 (150,0,150)；4 叶支架 | 1000.000 mm | 1000.000 mm | 3.2e-12 % |
| 卡塞格林 `builtin-cass-200f10` | 主镜 R=1000、K=−1 抛物面 f1=500；副镜 R=−320、K=−25/9 双曲面（m=4）；d=380、L=480、b=100；主镜 Φ60 中孔、副镜 Φ72 | 2000.000 mm | 2000.000166 mm | 8.3e-6 % |
| 施密特卡塞 `builtin-sct-200f10` | BK7 施密特改正板（R=∞ 基底 + a4=−1e-9 r⁴）；球面主镜 R=800（f1=400, K=0）；副镜 R=−250、K=−2.75（m=5）；d=300、L=500、b=200 | 2000.000 mm | 2000.000112 mm | 5.6e-6 % |

SCT 的改正板非球面系数与副镜 K 由 `scripts/tune.ts`（细网格 + Nelder-Mead）与
`scripts/eval-field.ts` 用 CPU 核优化得到：轴上 RMS ≈ 0.02 mm（≈2″），
0.3° 视场 RMS ≈ 0.06 mm，0.42° 对角视场 ≈ 0.11 mm。

## 验收指标实测（本机 Node 22 / Chrome 158）

`npm run verify`（esbuild 打包核心到 Node 运行）最近一次结果：

- 三套设计「近轴追迹焦距 vs 独立复算的解析公式」相对误差最大 **8.3×10⁻⁶ %**
  （要求 < 0.01%，余量 > 1000 倍）；轴上近轴光线残差 < 1e-6 mm。
- **1,000,000 条光线**（牛顿 200/f5 全孔径圆盘采样、3 面/最多 3 次弹跳）：
  CPU 热核内核计时约 **0.66–1.25 s**（要求 ≤ 3 s），吞吐约 0.8–1.5 M rays/s；
  命中探测器约 95.2%（其余为副镜背面遮挡），轴上点列 RMS = 0（抛物面完美会聚）。
- 浏览器真实 WebGPU 路径（CDP 冒烟实测）：同一百万光线基准 WGSL 内核 **164 ms**
  （约 6.1 M rays/s），命中 96.5%；WGSL 经 Chrome/Tint 编译与管线创建零错误。
- `npx tsc --noEmit` 严格模式零错误；`vite build` 成功（JS ≈ 108 kB / gzip ≈ 41 kB）；
  CDP 无头冒烟遍历 7 页、0 异常、0 控制台错误。

> 性能数字随机器负载/GPU 变化；CPU 核为无分配热循环（扁平 typed array + 标量求交），
> WebGPU 核为每线程一条光线、64 线程/workgroup。

## 光学模型与坐标约定

- 全局 **Z 为光轴**，入射光沿 +Z（前端 z 小、主镜 z 大），横向 X/Y；牛顿式折转面把
  光路折向 +X（在「光路图」中映射为屏幕右方）。
- 每个面是局部坐标系中的**旋转二次曲面 + 可选偶数次非球面**：
  `r² − 2R z + (1+K) z² = 0`，sag
  `z(r) = r² / (R(1+√(1−(1+K)r²/R²))) + Σ a_{2i} r^{2i}`。
  `R` 在局部轴 `axis` 方向带符号（球心在局部 z=R 处）；`R=±∞` 表示平面/仅非球面基底。
- 反射镜的 `axis` 同时指向镀膜/有效侧：从背面入射的光线判为遮挡（副镜/斜镜背面）。
- 求交：二次方程解析根（含 A≈0 线性退化、双根），非球面用基底根做 6 次 Newton 精化；
  每个根做 **sag 分支一致性检验**（拒绝双叶二次曲面的另一叶，如双曲副镜的第二叶）、
  孔径环检验（外径 + 中央遮挡/中孔），取最近有效事件；之后按反射定律 / Snell 折射
  （Cauchy 折射率）推进，最多 12 次弹跳。
- 近轴焦距由独立的**线性化近轴追迹**（顶点切平面 + 顶点法线）得到；解析公式：
  牛顿 `f = |R主|/2`；卡塞/SCT `f = f1·L/(f1−d)`，`f1=|R主|/2`，
  `d` 为主镜–副镜轴向间距，`L` 为副镜–焦面距离。改正板基底 R=∞、r⁴ 项在顶点无光焦度，
  不改变近轴 EFL。
- 点列像差分解：对质心化的横向像差做 6 基最小二乘（离焦/像散×2/彗差×2/球差的
  Seidel 导数基），法方程 6×6 高斯消元；PSF 相位按 `TRA = −(F/Rp)·∇W` 把拟合系数
  换算为瞳孔波前，FFT 时瞳孔 P=256 采样零填充进 N=512/1024 网格以过采样艾里斑。
- 傅科模拟：镜面面形误差 e(x,y) 的中心差分梯度叠加理想球面会聚几何，刀口面落点
  `x_land = −x·Δ/ROC + 2·(ROC+Δ)·e_x`，sigmoid 软刀口 + 颗粒/照度纹理。

## 目录结构

```
src/
  core/            # 纯 TypeScript 光学内核（可在 Node 中直接验证，无 DOM 依赖）
    types.ts       # 光学系统/面/光线结果类型
    math.ts        # 向量、conic/asphere sag、局部求交、法线、玻璃折射率
    materials.ts   # BK7/K9/F2/SF11/熔融石英/Zerodur/Pyrex/空气 Cauchy 目录
    designs.ts     # 三套内置设计 + clone + 解析 EFL
    trace.ts       # CPU 批量光线追迹（热循环）+ 单光线分段路径
    paraxial.ts    # 近轴线性化追迹 + 精度报告
    analysis.ts    # 点列统计、Seidel 最小二乘分解、视场扫描、光线扇
    diffraction.ts # 瞳孔掩膜/波前相位/2D FFT PSF/Strehl/FWHM/EE
    foucault.ts    # 傅科刀口阴影模拟 + 实拍 NCC 对比
    vignetting.ts  # 渐晕曲线（追迹存活 + 镜筒圆柱挡光）
    tolerance.ts   # 偏心/倾斜/间距/曲率公差扫描 + 实时扰动点列
    storage.ts     # IndexedDB 设计库 + 自动保存 + Infinity 安全 JSON
  gpu/
    raytrace-wgsl.ts # WGSL compute 内核（与 CPU 同构，已通过 Tint 编译/管线校验）
    webgpu.ts      # WebGPU 设备/缓冲/dispatch/回读 + CPU 自动回退 + 奇偶校验
  ui/
    dom.ts plot.ts store.ts selfcheck.ts
    pages/         # tube / elements / layout / spot / star / foucault / tolerance
  main.ts styles.css
scripts/           # verify / tune / wgsl-parse / smoke / extras-check 等验证脚本
```

## 说明与边界

- 这是**设计与教学/分析工具**：几何追迹为精确的三维 conic + 非球面求交，衍射为
  标量 Fraunhofer FFT（单波长，可切 486/550/656 nm），傅科/公差为工程近似模型；
  不替代 Zemax/Code V 等商业软件的完整像差优化与镀膜/杂散光分析。
- WebGPU 不可用或着色器运行失败时自动回退 CPU 核，功能与数值结论不受影响；
  浏览器控制台会输出 WGSL 编译信息便于排查。
- IndexedDB 数据仅保存在当前浏览器/源（origin）下；JSON 导出可跨机器迁移设计
  （`Infinity` 平面半径用 `__INF__` 标记安全序列化）。
