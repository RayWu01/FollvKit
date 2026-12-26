/**
 * 画幅提醒的计算：已选平台里，哪些的画幅要求与当前封面不一致。
 *
 * 抽成纯函数是因为这条逻辑最容易悄悄坏掉：平台多了、封面换了、视频没有画幅，
 * 每种情况都要给出正确结论，而在组件里只能靠点界面去试。
 *
 * 依赖通过 `lookup` 注入，函数本身不 import 任何东西，便于单独测试。
 */
export interface AspectWarning {
  key: string;
  label: string;
  /** 该平台要求的画幅，例如 '3:4' */
  need: string;
}

export interface PlatformAspectLookup {
  label: string;
  /** 平台要求的画幅；没有要求时为 undefined */
  aspect?: string | null;
}

export function coverAspectWarnings(
  platforms: string[],
  coverAspect: string | null | undefined,
  lookup: (key: string) => PlatformAspectLookup,
): AspectWarning[] {
  // 没有封面、或封面读不出画幅（例如损坏的文件）时不提醒：
  // 宁可不提示，也不要因为读不到尺寸就误报一次。
  if (!coverAspect) return [];

  const warnings: AspectWarning[] = [];
  const seen = new Set<string>();

  for (const key of platforms) {
    if (seen.has(key)) continue;
    seen.add(key);

    const info = lookup(key);
    const need = info?.aspect;
    if (!need || need === coverAspect) continue;

    warnings.push({ key, label: info.label || key, need });
  }

  return warnings;
}
