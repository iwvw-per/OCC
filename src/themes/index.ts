/**
 * 主题系统
 *
 * 架构说明：
 * - 每个"主题风格"（ThemePreset）包含 light 和 dark 两套配色
 * - 用户选择 主题风格 + 日夜模式（system/light/dark）
 * - 自定义主题通过用户提供的 CSS 覆盖 CSS 变量实现
 *
 * 颜色格式：HSL 不带 hsl() 包装，如 '210 90% 50%'
 */

// ============================================
// Types
// ============================================

export interface ThemeColors {
  /** 背景色 */
  background: {
    bg000: string
    bg100: string
    bg200: string
    bg300: string
    bg400: string
  }
  /** 文本色 */
  text: {
    text000: string
    text100: string
    text200: string
    text300: string
    text400: string
    text500: string
    text600: string
  }
  /** 品牌色 */
  accent: {
    brand: string
    main000: string
    main100: string
    main200: string
    secondary100: string
  }
  /** 语义化颜色 */
  semantic: {
    success100: string
    success200: string
    successBg: string
    warning100: string
    warning200: string
    warningBg: string
    danger000: string
    danger100: string
    danger200: string
    dangerBg: string
    danger900: string
    info100: string
    info200: string
    infoBg: string
  }
  /** 边框色 */
  border: {
    border100: string
    border200: string
    border300: string
  }
  /** 特殊色 */
  special?: {
    alwaysBlack?: string
    alwaysWhite?: string
    oncolor100?: string
  }
  /**
   * 主操作面(按钮/勾选/开关的实色填充)。
   * 缺省时回退到 accent.main000 + oncolor100(保留彩色主题品牌色按钮);
   * Default 主题显式设为中性近黑/近白,对齐 ZCode 的 primary 按钮。
   */
  primary?: {
    fill: string
    foreground: string
  }
  /**
   * 语义表面覆盖。缺省时由 index.css 的 :root 从 bg-* 与 border-* 推导;
   * 全部内置主题均显式定义该块,保证底托/卡片/浮层/边框/选中态层级一致。
   */
  surface?: {
    background?: string
    backgroundAlt?: string
    card?: string
    cardBorder?: string
    raised?: string
    raisedBorder?: string
    popover?: string
    popoverBorder?: string
    /** 全局短暂提示面。缺省回落到 popover;需要更高不透明度的主题可单独给值。 */
    toast?: string
    menu?: string
    menuHover?: string
    input?: string
    inputBorder?: string
    inputBorderHover?: string
    header?: string
    panel?: string
    sidebar?: string
    hover?: string
    selected?: string
    secondary?: string
  }
}

export interface ThemePreset {
  id: string
  name: string
  description: string
  light: ThemeColors
  dark: ThemeColors
}

// 默认主题 ID(Default:中性沉稳表面 + 克制钢蓝点缀)
export const DEFAULT_THEME_ID = 'default'

// ============================================
// Default 主题 - 中性表面 + 克制钢蓝点缀
// ============================================
// 设计理念(取自 ZCode DESIGN.md):
// - 「calm, dense, operational rather than decorative」
// - 主按钮是中性近黑/近白,品牌色(sky)只做链接、激活点等稀疏点缀
// - 页面 / card / popover / menu / input 是不同层级的表面,而不是同一灰阶
// - 侧栏/面板形成外框底托,衬托略深/更净的主内容阅读区

const defaultLight: ThemeColors = {
  background: {
    bg000: '0 0% 100%', // card / popover / input(最亮)
    bg100: '0 0% 99%', // 页面背景(清爽近白)
    bg200: '0 0% 95%', // header / panel / sidebar(轻盈浅灰)
    bg300: '0 0% 90%', // neutral-200
    bg400: '0 0% 83%', // neutral-300
  },
  text: {
    text000: '0 0% 100%',
    text100: '0 0% 9%', // neutral-900(主正文清晰墨黑)
    text200: '0 0% 22%', // neutral-700(次级正文可读)
    text300: '0 0% 38%', // neutral-600(标签与图标清晰)
    text400: '0 0% 48%', // neutral-500(时间戳/弱元数据在 95.5% 侧栏上仍可读)
    text500: '0 0% 64%',
    text600: '0 0% 82%',
  },
  accent: {
    brand: '212 56% 45%', // 克制钢蓝，稀疏点缀且与图标文字协调
    main000: '212 58% 38%',
    main100: '212 56% 45%',
    main200: '212 54% 52%',
    secondary100: '212 44% 50%',
  },
  semantic: {
    success100: '142 72% 29%', // green-600
    success200: '142 72% 24%',
    successBg: '142 60% 95%',
    warning100: '32 95% 44%', // amber-600
    warning200: '32 90% 36%',
    warningBg: '40 90% 94%',
    danger000: '0 72% 45%',
    danger100: '0 72% 51%', // red-600
    danger200: '0 72% 58%',
    dangerBg: '0 70% 96%',
    danger900: '0 50% 93%',
    info100: '212 56% 44%',
    info200: '212 52% 52%',
    infoBg: '212 45% 95%',
  },
  border: {
    border100: '0 0% 90%',
    border200: '0 0% 87%',
    border300: '0 0% 80%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  primary: {
    fill: '0 0% 9%',
    foreground: '0 0% 98%',
  },
  surface: {
    background: '0 0% 99%',
    backgroundAlt: '0 0% 96%',
    card: '0 0% 100%',
    cardBorder: '0 0% 90%',
    raised: '0 0% 100%',
    raisedBorder: '0 0% 92%',
    popover: '0 0% 100%',
    toast: '0 0% 100%',
    popoverBorder: '0 0% 88%',
    menu: '0 0% 100%',
    menuHover: '0 0% 95%',
    input: '0 0% 100%',
    inputBorder: '0 0% 88%',
    inputBorderHover: '0 0% 78%',
    header: '0 0% 95.5%',
    panel: '0 0% 95.5%',
    sidebar: '0 0% 95.5%',
    selected: '0 0% 89%',
    secondary: '0 0% 92%',
  },
}

const defaultDark: ThemeColors = {
  background: {
    bg000: '0 0% 13%', // card / popover / input(微抬起)
    bg100: '0 0% 6.5%', // 主画布(深沉哑光底，对齐 Antigravity 暗色阅读区)
    bg200: '0 0% 4.5%', // 下沉次级面
    bg300: '0 0% 3%',
    bg400: '0 0% 1.5%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '0 0% 95%', // neutral-100
    text200: '0 0% 82%', // neutral-300
    text300: '0 0% 66%', // neutral-400(更清晰的图标与标签)
    text400: '0 0% 52%', // neutral-500(时间戳与弱元数据清晰可读)
    text500: '0 0% 38%',
    text600: '0 0% 25%',
  },
  accent: {
    brand: '212 52% 58%', // 低饱和钢蓝：暗底清晰不刺眼，不与图标/正文抢焦
    main000: '212 50% 42%',
    main100: '212 54% 48%', // 保证白字（oncolor-100）对比度清晰可读
    main200: '212 54% 55%',
    secondary100: '212 40% 54%',
  },
  semantic: {
    success100: '142 60% 50%',
    success200: '142 60% 58%',
    successBg: '142 30% 14%',
    warning100: '32 90% 55%',
    warning200: '32 85% 65%',
    warningBg: '32 30% 15%',
    danger000: '0 70% 55%',
    danger100: '0 70% 60%',
    danger200: '0 70% 68%',
    dangerBg: '0 30% 15%',
    danger900: '0 25% 22%',
    info100: '212 52% 58%',
    info200: '212 48% 66%',
    infoBg: '212 24% 15%',
  },
  border: {
    border100: '0 0% 16%',
    border200: '0 0% 20%',
    border300: '0 0% 28%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  primary: {
    fill: '0 0% 96%',
    foreground: '0 0% 9%',
  },
  surface: {
    background: '0 0% 6%',
    backgroundAlt: '0 0% 8%',
    card: '0 0% 11%',
    cardBorder: '0 0% 19%',
    raised: '0 0% 11%',
    raisedBorder: '0 0% 18%',
    popover: '0 0% 12%',
    toast: '0 0% 14%',
    popoverBorder: '0 0% 22%',
    menu: '0 0% 11%',
    menuHover: '0 0% 16%',
    input: '0 0% 10.5%',
    inputBorder: '0 0% 20%',
    inputBorderHover: '0 0% 28%',
    header: '0 0% 9.5%',
    panel: '0 0% 9.5%',
    sidebar: '0 0% 9.5%',
    selected: '0 0% 17%',
    secondary: '0 0% 17%',
  },
}

export const defaultTheme: ThemePreset = {
  id: 'default',
  name: 'Default',
  description: 'Neutral surfaces with a restrained steel-blue accent',
  light: defaultLight,
  dark: defaultDark,
}

// ============================================
// Eucalyptus 主题 - 莫兰迪色系，清爽护眼
// ============================================

const eucalyptusLight: ThemeColors = {
  background: {
    bg000: '150 10% 99.5%',
    bg100: '150 12% 98%',
    bg200: '150 11% 95%',
    bg300: '150 10% 90%',
    bg400: '150 10% 84%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '170 16% 12%',
    text200: '170 11% 26%',
    text300: '170 9% 40%',
    text400: '170 8% 51%',
    text500: '170 6% 65%',
    text600: '170 8% 82%',
  },
  accent: {
    brand: '165 46% 40%',
    main000: '165 44% 35%',
    main100: '165 46% 40%',
    main200: '165 50% 47%',
    secondary100: '200 45% 48%',
  },
  semantic: {
    success100: '140 42% 38%',
    success200: '140 38% 30%',
    successBg: '140 30% 94%',
    warning100: '35 82% 44%',
    warning200: '35 72% 37%',
    warningBg: '35 60% 94%',
    danger000: '5 58% 42%',
    danger100: '5 62% 53%',
    danger200: '5 65% 60%',
    dangerBg: '5 60% 96%',
    danger900: '5 50% 93%',
    info100: '200 50% 48%',
    info200: '200 45% 58%',
    infoBg: '200 40% 95%',
  },
  border: {
    border100: '160 10% 90%',
    border200: '160 10% 86%',
    border300: '160 10% 78%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '150 12% 98%',
    backgroundAlt: '150 11% 95.5%',
    card: '150 10% 99.5%',
    cardBorder: '160 10% 90%',
    raised: '150 10% 99.5%',
    raisedBorder: '160 10% 91.5%',
    popover: '0 0% 100%',
    toast: '0 0% 100%',
    popoverBorder: '160 10% 87%',
    menu: '0 0% 100%',
    menuHover: '150 11% 94.5%',
    input: '0 0% 100%',
    inputBorder: '160 10% 87%',
    inputBorderHover: '160 10% 78%',
    header: '150 11% 95%',
    panel: '150 11% 95%',
    sidebar: '150 11% 95%',
    selected: '155 11% 88.5%',
    secondary: '150 10% 91.5%',
  },
}

const eucalyptusDark: ThemeColors = {
  background: {
    bg000: '208 18% 14%',
    bg100: '208 18% 7.5%',
    bg200: '208 18% 5.5%',
    bg300: '208 18% 3.5%',
    bg400: '208 20% 2%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '210 15% 94%',
    text200: '210 10% 81%',
    text300: '210 8% 65%',
    text400: '210 8% 51%',
    text500: '210 6% 38%',
    text600: '210 10% 25%',
  },
  accent: {
    brand: '165 48% 52%',
    main000: '165 46% 42%',
    main100: '165 48% 52%',
    main200: '165 52% 60%',
    secondary100: '200 48% 58%',
  },
  semantic: {
    success100: '140 50% 54%',
    success200: '140 45% 62%',
    successBg: '140 30% 14%',
    warning100: '35 80% 58%',
    warning200: '35 75% 66%',
    warningBg: '35 30% 14%',
    danger000: '5 65% 58%',
    danger100: '5 70% 63%',
    danger200: '5 72% 70%',
    dangerBg: '5 30% 14%',
    danger900: '5 28% 22%',
    info100: '200 58% 62%',
    info200: '200 52% 70%',
    infoBg: '200 30% 14%',
  },
  border: {
    border100: '210 14% 17%',
    border200: '210 14% 21%',
    border300: '210 14% 29%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '208 18% 7%',
    backgroundAlt: '208 18% 9%',
    card: '208 18% 12%',
    cardBorder: '210 14% 20%',
    raised: '208 18% 12%',
    raisedBorder: '210 14% 19%',
    popover: '208 18% 13%',
    toast: '208 18% 15%',
    popoverBorder: '210 14% 23%',
    menu: '208 18% 12%',
    menuHover: '208 16% 17%',
    input: '208 18% 11.5%',
    inputBorder: '210 14% 21%',
    inputBorderHover: '210 14% 29%',
    header: '208 18% 10.5%',
    panel: '208 18% 10.5%',
    sidebar: '208 18% 10.5%',
    selected: '208 16% 18%',
    secondary: '208 16% 18%',
  },
}

export const eucalyptusTheme: ThemePreset = {
  id: 'eucalyptus',
  name: 'Eucalyptus',
  description: 'Morandi tones, fresh and eye-friendly',
  light: eucalyptusLight,
  dark: eucalyptusDark,
}

// ============================================
// Claude 主题 - 暖调橙色品牌风格
// ============================================

const claudeLight: ThemeColors = {
  background: {
    bg000: '42 38% 99.5%',
    bg100: '42 32% 98%',
    bg200: '40 24% 94.5%',
    bg300: '40 20% 90%',
    bg400: '40 16% 84%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '30 12% 12%',
    text200: '30 9% 26%',
    text300: '30 7% 40%',
    text400: '30 6% 51%',
    text500: '30 4% 65%',
    text600: '30 4% 82%',
  },
  accent: {
    brand: '24 85% 48%',
    main000: '24 82% 43%',
    main100: '24 85% 48%',
    main200: '24 90% 54%',
    secondary100: '210 80% 48%',
  },
  semantic: {
    success100: '142 68% 36%',
    success200: '142 62% 29%',
    successBg: '142 58% 94%',
    warning100: '38 92% 45%',
    warning200: '32 88% 38%',
    warningBg: '48 88% 92%',
    danger000: '0 68% 40%',
    danger100: '0 72% 50%',
    danger200: '0 76% 58%',
    dangerBg: '0 72% 95%',
    danger900: '0 55% 92%',
    info100: '210 80% 46%',
    info200: '210 75% 56%',
    infoBg: '210 85% 95%',
  },
  border: {
    border100: '36 16% 89.5%',
    border200: '36 14% 85.5%',
    border300: '36 16% 77%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '42 32% 98%',
    backgroundAlt: '40 26% 95.5%',
    card: '42 38% 99.5%',
    cardBorder: '36 16% 89.5%',
    raised: '42 38% 99.5%',
    raisedBorder: '36 16% 91%',
    popover: '0 0% 100%',
    toast: '0 0% 100%',
    popoverBorder: '36 14% 86.5%',
    menu: '0 0% 100%',
    menuHover: '40 22% 94%',
    input: '0 0% 100%',
    inputBorder: '36 14% 86.5%',
    inputBorderHover: '36 16% 77%',
    header: '40 24% 94.5%',
    panel: '40 24% 94.5%',
    sidebar: '40 24% 94.5%',
    selected: '38 20% 88.5%',
    secondary: '40 20% 91%',
  },
}

const claudeDark: ThemeColors = {
  background: {
    bg000: '30 4% 14%',
    bg100: '30 4% 7.5%',
    bg200: '30 4% 5.5%',
    bg300: '30 4% 3.5%',
    bg400: '30 4% 2%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '40 16% 95%',
    text200: '40 10% 82%',
    text300: '40 6% 65%',
    text400: '40 4% 52%',
    text500: '40 3% 38%',
    text600: '40 2% 25%',
  },
  accent: {
    brand: '24 72% 55%',
    main000: '24 74% 48%',
    main100: '24 76% 55%',
    main200: '24 82% 62%',
    secondary100: '210 75% 58%',
  },
  semantic: {
    success100: '142 65% 50%',
    success200: '142 60% 58%',
    successBg: '142 40% 14%',
    warning100: '38 88% 55%',
    warning200: '38 82% 64%',
    warningBg: '38 40% 14%',
    danger000: '0 78% 60%',
    danger100: '0 72% 58%',
    danger200: '0 74% 66%',
    dangerBg: '0 40% 14%',
    danger900: '0 38% 22%',
    info100: '210 80% 58%',
    info200: '210 75% 68%',
    infoBg: '210 40% 14%',
  },
  border: {
    border100: '35 5% 17%',
    border200: '35 5% 21%',
    border300: '35 5% 29%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '30 4% 7%',
    backgroundAlt: '30 4% 9%',
    card: '30 4% 12%',
    cardBorder: '35 5% 20%',
    raised: '30 4% 12%',
    raisedBorder: '35 5% 19%',
    popover: '30 4% 13%',
    toast: '30 4% 15%',
    popoverBorder: '35 5% 23%',
    menu: '30 4% 12%',
    menuHover: '30 4% 17%',
    input: '30 4% 11.5%',
    inputBorder: '35 5% 21%',
    inputBorderHover: '35 5% 29%',
    header: '30 4% 10.5%',
    panel: '30 4% 10.5%',
    sidebar: '30 4% 10.5%',
    selected: '30 4% 18%',
    secondary: '30 4% 18%',
  },
}

export const claudeTheme: ThemePreset = {
  id: 'claude',
  name: 'Claude',
  description: 'Warm orange tones, the classic look',
  light: claudeLight,
  dark: claudeDark,
}

// ============================================
// Breeze 主题 - 现代化清新护眼
// ============================================

const breezeLight: ThemeColors = {
  background: {
    bg000: '210 20% 99.5%',
    bg100: '210 16% 98%',
    bg200: '210 13% 95%',
    bg300: '210 11% 90%',
    bg400: '210 9% 84%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '215 16% 12%',
    text200: '215 11% 26%',
    text300: '215 8% 40%',
    text400: '215 6% 51%',
    text500: '215 4% 65%',
    text600: '215 4% 82%',
  },
  accent: {
    brand: '187 70% 39%',
    main000: '187 68% 34%',
    main100: '187 70% 39%',
    main200: '187 74% 46%',
    secondary100: '230 62% 54%',
  },
  semantic: {
    success100: '152 60% 36%',
    success200: '152 55% 29%',
    successBg: '152 50% 94%',
    warning100: '42 86% 44%',
    warning200: '36 80% 38%',
    warningBg: '48 80% 93%',
    danger000: '4 62% 40%',
    danger100: '4 66% 48%',
    danger200: '4 70% 56%',
    dangerBg: '4 65% 95%',
    danger900: '4 50% 92%',
    info100: '215 72% 47%',
    info200: '215 68% 56%',
    infoBg: '215 80% 95%',
  },
  border: {
    border100: '210 10% 90%',
    border200: '210 10% 86%',
    border300: '210 12% 78%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '210 16% 98%',
    backgroundAlt: '210 14% 95.5%',
    card: '210 20% 99.5%',
    cardBorder: '210 10% 90%',
    raised: '210 20% 99.5%',
    raisedBorder: '210 10% 91.5%',
    popover: '0 0% 100%',
    toast: '0 0% 100%',
    popoverBorder: '210 10% 87%',
    menu: '0 0% 100%',
    menuHover: '210 13% 94.5%',
    input: '0 0% 100%',
    inputBorder: '210 10% 87%',
    inputBorderHover: '210 12% 78%',
    header: '210 13% 95%',
    panel: '210 13% 95%',
    sidebar: '210 13% 95%',
    selected: '210 12% 88.5%',
    secondary: '210 11% 91.5%',
  },
}

const breezeDark: ThemeColors = {
  background: {
    bg000: '215 10% 14%',
    bg100: '215 10% 7.5%',
    bg200: '215 10% 5.5%',
    bg300: '215 10% 3.5%',
    bg400: '215 10% 2%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '210 15% 94%',
    text200: '210 8% 81%',
    text300: '210 6% 65%',
    text400: '210 4% 51%',
    text500: '210 3% 38%',
    text600: '210 3% 25%',
  },
  accent: {
    brand: '187 64% 50%',
    main000: '187 62% 42%',
    main100: '187 64% 50%',
    main200: '187 68% 58%',
    secondary100: '230 58% 62%',
  },
  semantic: {
    success100: '152 55% 48%',
    success200: '152 50% 58%',
    successBg: '152 40% 14%',
    warning100: '42 82% 54%',
    warning200: '42 78% 64%',
    warningBg: '42 40% 14%',
    danger000: '4 72% 60%',
    danger100: '4 66% 56%',
    danger200: '4 68% 64%',
    dangerBg: '4 40% 14%',
    danger900: '4 38% 22%',
    info100: '215 72% 58%',
    info200: '215 68% 68%',
    infoBg: '215 40% 14%',
  },
  border: {
    border100: '215 8% 17%',
    border200: '215 8% 21%',
    border300: '215 8% 29%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '215 10% 7%',
    backgroundAlt: '215 10% 9%',
    card: '215 10% 12%',
    cardBorder: '215 8% 20%',
    raised: '215 10% 12%',
    raisedBorder: '215 8% 19%',
    popover: '215 10% 13%',
    toast: '215 10% 15%',
    popoverBorder: '215 8% 23%',
    menu: '215 10% 12%',
    menuHover: '215 9% 17%',
    input: '215 10% 11.5%',
    inputBorder: '215 8% 21%',
    inputBorderHover: '215 8% 29%',
    header: '215 10% 10.5%',
    panel: '215 10% 10.5%',
    sidebar: '215 10% 10.5%',
    selected: '215 9% 18%',
    secondary: '215 9% 18%',
  },
}

export const breezeTheme: ThemePreset = {
  id: 'breeze',
  name: 'Breeze',
  description: 'Cool teal tones, easy on the eyes',
  light: breezeLight,
  dark: breezeDark,
}

// ============================================
// Sakura 主题 - 柔粉色调，温柔温暖
// ============================================

const sakuraLight: ThemeColors = {
  background: {
    bg000: '350 28% 99.5%',
    bg100: '350 22% 98%',
    bg200: '350 18% 95%',
    bg300: '350 16% 90%',
    bg400: '350 14% 84%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '340 18% 13%',
    text200: '340 14% 27%',
    text300: '340 10% 41%',
    text400: '340 8% 52%',
    text500: '340 6% 66%',
    text600: '340 6% 82%',
  },
  accent: {
    brand: '340 68% 52%',
    main000: '340 65% 45%',
    main100: '340 68% 52%',
    main200: '340 72% 59%',
    secondary100: '320 58% 49%',
  },
  semantic: {
    success100: '140 50% 38%',
    success200: '140 45% 31%',
    successBg: '140 40% 94%',
    warning100: '35 85% 45%',
    warning200: '35 80% 38%',
    warningBg: '35 70% 93%',
    danger000: '350 65% 43%',
    danger100: '350 70% 52%',
    danger200: '350 75% 60%',
    dangerBg: '350 60% 95%',
    danger900: '350 50% 92%',
    info100: '200 68% 48%',
    info200: '200 64% 56%',
    infoBg: '200 60% 95%',
  },
  border: {
    border100: '350 14% 90%',
    border200: '350 13% 86%',
    border300: '350 12% 78%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '350 22% 98%',
    backgroundAlt: '350 19% 95.5%',
    card: '350 28% 99.5%',
    cardBorder: '350 14% 90%',
    raised: '350 28% 99.5%',
    raisedBorder: '350 14% 91.5%',
    popover: '0 0% 100%',
    toast: '0 0% 100%',
    popoverBorder: '350 13% 87%',
    menu: '0 0% 100%',
    menuHover: '350 16% 94.5%',
    input: '0 0% 100%',
    inputBorder: '350 13% 87%',
    inputBorderHover: '350 12% 78%',
    header: '350 18% 95%',
    panel: '350 18% 95%',
    sidebar: '350 18% 95%',
    selected: '350 16% 88.5%',
    secondary: '350 16% 91.5%',
  },
}

const sakuraDark: ThemeColors = {
  background: {
    bg000: '340 12% 14%',
    bg100: '340 12% 7.5%',
    bg200: '340 12% 5.5%',
    bg300: '340 10% 3.5%',
    bg400: '340 10% 2%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '350 15% 94%',
    text200: '350 10% 82%',
    text300: '350 8% 65%',
    text400: '350 6% 52%',
    text500: '350 5% 38%',
    text600: '350 4% 25%',
  },
  accent: {
    brand: '340 62% 60%',
    main000: '340 58% 49%',
    main100: '340 62% 60%',
    main200: '340 68% 67%',
    secondary100: '320 55% 62%',
  },
  semantic: {
    success100: '140 55% 52%',
    success200: '140 50% 60%',
    successBg: '140 32% 14%',
    warning100: '35 85% 58%',
    warning200: '35 80% 65%',
    warningBg: '35 30% 14%',
    danger000: '350 72% 60%',
    danger100: '350 68% 58%',
    danger200: '350 72% 68%',
    dangerBg: '350 30% 14%',
    danger900: '350 25% 22%',
    info100: '200 72% 60%',
    info200: '200 68% 68%',
    infoBg: '200 30% 14%',
  },
  border: {
    border100: '340 10% 17%',
    border200: '340 10% 21%',
    border300: '340 8% 29%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '340 12% 7%',
    backgroundAlt: '340 12% 9%',
    card: '340 12% 12%',
    cardBorder: '340 10% 20%',
    raised: '340 12% 12%',
    raisedBorder: '340 10% 19%',
    popover: '340 12% 13%',
    toast: '340 12% 15%',
    popoverBorder: '340 10% 23%',
    menu: '340 12% 12%',
    menuHover: '340 10% 17%',
    input: '340 12% 11.5%',
    inputBorder: '340 10% 21%',
    inputBorderHover: '340 10% 29%',
    header: '340 12% 10.5%',
    panel: '340 12% 10.5%',
    sidebar: '340 12% 10.5%',
    selected: '340 11% 18%',
    secondary: '340 11% 18%',
  },
}

export const sakuraTheme: ThemePreset = {
  id: 'sakura',
  name: 'Sakura',
  description: 'Soft pink tones, gentle and warm',
  light: sakuraLight,
  dark: sakuraDark,
}

// ============================================
// Ocean 主题 - 深蓝色调，沉静专注
// ============================================

const oceanLight: ThemeColors = {
  background: {
    bg000: '215 36% 99.5%',
    bg100: '215 28% 98%',
    bg200: '215 24% 95%',
    bg300: '215 20% 90%',
    bg400: '215 16% 84%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '220 24% 13%',
    text200: '220 18% 27%',
    text300: '220 14% 41%',
    text400: '220 12% 52%',
    text500: '220 10% 66%',
    text600: '220 8% 82%',
  },
  accent: {
    brand: '215 76% 50%',
    main000: '215 72% 44%',
    main100: '215 76% 50%',
    main200: '215 80% 56%',
    secondary100: '200 68% 48%',
  },
  semantic: {
    success100: '155 58% 38%',
    success200: '155 52% 31%',
    successBg: '155 50% 94%',
    warning100: '40 90% 45%',
    warning200: '35 85% 38%',
    warningBg: '40 80% 93%',
    danger000: '0 70% 44%',
    danger100: '0 74% 53%',
    danger200: '0 78% 60%',
    dangerBg: '0 70% 95%',
    danger900: '0 55% 92%',
    info100: '215 76% 48%',
    info200: '215 72% 56%',
    infoBg: '215 70% 95%',
  },
  border: {
    border100: '215 18% 90%',
    border200: '215 16% 86%',
    border300: '215 15% 78%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '215 28% 98%',
    backgroundAlt: '215 24% 95.5%',
    card: '215 36% 99.5%',
    cardBorder: '215 18% 90%',
    raised: '215 36% 99.5%',
    raisedBorder: '215 18% 91.5%',
    popover: '0 0% 100%',
    toast: '0 0% 100%',
    popoverBorder: '215 16% 87%',
    menu: '0 0% 100%',
    menuHover: '215 22% 94.5%',
    input: '0 0% 100%',
    inputBorder: '215 16% 87%',
    inputBorderHover: '215 15% 78%',
    header: '215 24% 95%',
    panel: '215 24% 95%',
    sidebar: '215 24% 95%',
    selected: '215 20% 88.5%',
    secondary: '215 20% 91.5%',
  },
}

const oceanDark: ThemeColors = {
  background: {
    bg000: '220 24% 14%',
    bg100: '220 26% 7.5%',
    bg200: '220 26% 5.5%',
    bg300: '220 24% 3.5%',
    bg400: '220 22% 2%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '215 20% 94%',
    text200: '215 15% 82%',
    text300: '215 12% 65%',
    text400: '215 10% 52%',
    text500: '215 8% 38%',
    text600: '215 6% 25%',
  },
  accent: {
    brand: '215 72% 58%',
    main000: '215 68% 48%',
    main100: '215 72% 58%',
    main200: '215 76% 65%',
    secondary100: '200 64% 60%',
  },
  semantic: {
    success100: '155 62% 54%',
    success200: '155 58% 62%',
    successBg: '155 32% 14%',
    warning100: '40 88% 58%',
    warning200: '40 82% 66%',
    warningBg: '40 30% 14%',
    danger000: '0 78% 60%',
    danger100: '0 72% 58%',
    danger200: '0 75% 68%',
    dangerBg: '0 30% 14%',
    danger900: '0 25% 22%',
    info100: '215 76% 60%',
    info200: '215 72% 68%',
    infoBg: '215 30% 14%',
  },
  border: {
    border100: '220 18% 17%',
    border200: '220 16% 21%',
    border300: '220 14% 29%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '220 26% 7%',
    backgroundAlt: '220 25% 9%',
    card: '220 24% 12%',
    cardBorder: '220 16% 20%',
    raised: '220 24% 12%',
    raisedBorder: '220 16% 19%',
    popover: '220 23% 13%',
    toast: '220 23% 15%',
    popoverBorder: '220 16% 23%',
    menu: '220 24% 12%',
    menuHover: '220 20% 17%',
    input: '220 24% 11.5%',
    inputBorder: '220 16% 21%',
    inputBorderHover: '220 15% 29%',
    header: '220 24% 10.5%',
    panel: '220 24% 10.5%',
    sidebar: '220 24% 10.5%',
    selected: '220 20% 18%',
    secondary: '220 20% 18%',
  },
}

export const oceanTheme: ThemePreset = {
  id: 'ocean',
  name: 'Ocean',
  description: 'Deep blue tones, calm and focused',
  light: oceanLight,
  dark: oceanDark,
}

// ============================================
// Dracula 主题 - Alucard 日间与 Dracula 夜间
// ============================================

const draculaLight: ThemeColors = {
  background: {
    bg000: '48 90% 98.5%',
    bg100: '48 72% 96%',
    bg200: '46 48% 92.5%',
    bg300: '240 16% 88.5%',
    bg400: '240 16% 84%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '240 12% 13%',
    text200: '46 16% 27%',
    text300: '46 12% 41%',
    text400: '46 10% 52%',
    text500: '240 10% 66%',
    text600: '240 12% 81%',
  },
  accent: {
    brand: '252 54% 52%',
    main000: '252 54% 46%',
    main100: '252 54% 52%',
    main200: '262 72% 65%',
    secondary100: '198 85% 36%',
  },
  semantic: {
    success100: '114 70% 28%',
    success200: '120 75% 32%',
    successBg: '120 45% 94%',
    warning100: '24 78% 40%',
    warning200: '36 78% 36%',
    warningBg: '46 75% 92%',
    danger000: '6 66% 45%',
    danger100: '12 72% 52%',
    danger200: '0 85% 62%',
    dangerBg: '6 65% 95%',
    danger900: '6 45% 91%',
    info100: '198 85% 36%',
    info200: '204 88% 44%',
    infoBg: '198 60% 94%',
  },
  border: {
    border100: '45 18% 88%',
    border200: '45 16% 84%',
    border300: '45 16% 76%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '48 72% 96%',
    backgroundAlt: '46 55% 93.5%',
    card: '48 90% 98.5%',
    cardBorder: '45 18% 88%',
    raised: '48 90% 98.5%',
    raisedBorder: '45 18% 90%',
    popover: '48 90% 99%',
    toast: '48 90% 99%',
    popoverBorder: '45 16% 85%',
    menu: '48 90% 99%',
    menuHover: '46 48% 93%',
    input: '48 90% 99%',
    inputBorder: '45 16% 85%',
    inputBorderHover: '45 16% 76%',
    header: '46 48% 92.5%',
    panel: '46 48% 92.5%',
    sidebar: '46 48% 92.5%',
    selected: '46 38% 86%',
    secondary: '46 42% 89%',
  },
}

const draculaDark: ThemeColors = {
  background: {
    bg000: '232 16% 17%',
    bg100: '233 16% 10.5%',
    bg200: '233 17% 8%',
    bg300: '233 18% 6%',
    bg400: '233 20% 4%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '60 30% 96%',
    text200: '60 20% 85%',
    // Dracula 的次要文本(#6272A4)放在 text400，保证 text300 -> text400 单调递增变淡。
    text300: '228 18% 67%',
    text400: '225 27% 53%',
    text500: '232 14% 38%',
    text600: '233 15% 25%',
  },
  accent: {
    brand: '265 80% 74%',
    main000: '258 60% 56%',
    main100: '265 76% 68%',
    main200: '265 84% 76%',
    secondary100: '225 27% 58%',
  },
  semantic: {
    success100: '135 80% 58%',
    success200: '135 72% 65%',
    successBg: '135 28% 15%',
    warning100: '31 95% 65%',
    warning200: '38 90% 70%',
    warningBg: '31 30% 15%',
    danger000: '0 85% 64%',
    danger100: '0 78% 62%',
    danger200: '0 88% 70%',
    dangerBg: '0 30% 15%',
    danger900: '230 15% 24%',
    info100: '191 85% 65%',
    info200: '191 80% 74%',
    infoBg: '191 28% 15%',
  },
  border: {
    border100: '232 15% 20%',
    border200: '232 15% 24%',
    border300: '232 16% 32%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '233 16% 9.5%',
    backgroundAlt: '233 16% 11.5%',
    card: '232 16% 15%',
    cardBorder: '232 15% 23%',
    raised: '232 16% 15%',
    raisedBorder: '232 15% 22%',
    popover: '232 16% 16%',
    toast: '232 16% 18%',
    popoverBorder: '232 15% 26%',
    menu: '232 16% 15%',
    menuHover: '232 15% 20%',
    input: '232 16% 14%',
    inputBorder: '232 15% 24%',
    inputBorderHover: '232 16% 32%',
    header: '232 16% 13%',
    panel: '232 16% 13%',
    sidebar: '232 16% 13%',
    selected: '232 16% 21%',
    secondary: '232 16% 20%',
  },
}

export const draculaTheme: ThemePreset = {
  id: 'dracula',
  name: 'Dracula',
  description: 'Official Dracula preset with Alucard day and monochrome night',
  light: draculaLight,
  dark: draculaDark,
}

// ============================================
// Obsidian 主题 - 中性灰度 + 紫色点缀
// ============================================

const obsidianLight: ThemeColors = {
  background: {
    bg000: '0 0% 100%',
    bg100: '0 0% 98.5%',
    bg200: '0 0% 95%',
    bg300: '0 0% 90%',
    bg400: '0 0% 84%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '0 0% 11%',
    text200: '0 0% 25%',
    text300: '0 0% 39%',
    text400: '0 0% 50%',
    text500: '0 0% 65%',
    text600: '0 0% 82%',
  },
  accent: {
    brand: '254 76% 62%',
    main000: '255 72% 54%',
    main100: '254 76% 62%',
    main200: '258 88% 70%',
    secondary100: '212 85% 46%',
  },
  semantic: {
    success100: '144 76% 36%',
    success200: '144 72% 30%',
    successBg: '144 65% 94%',
    warning100: '30 95% 45%',
    warning200: '31 79% 40%',
    warningBg: '46 95% 94%',
    danger000: '353 78% 46%',
    danger100: '353 78% 53%',
    danger200: '358 88% 62%',
    dangerBg: '353 90% 96%',
    danger900: '353 70% 92%',
    info100: '212 85% 46%',
    info200: '212 90% 54%',
    infoBg: '212 90% 96%',
  },
  border: {
    border100: '0 0% 90%',
    border200: '0 0% 86.5%',
    border300: '0 0% 78%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '0 0% 98.5%',
    backgroundAlt: '0 0% 96%',
    card: '0 0% 100%',
    cardBorder: '0 0% 90%',
    raised: '0 0% 100%',
    raisedBorder: '0 0% 91.5%',
    popover: '0 0% 100%',
    toast: '0 0% 100%',
    popoverBorder: '0 0% 87%',
    menu: '0 0% 100%',
    menuHover: '0 0% 94.5%',
    input: '0 0% 100%',
    inputBorder: '0 0% 87%',
    inputBorderHover: '0 0% 78%',
    header: '0 0% 95%',
    panel: '0 0% 95%',
    sidebar: '0 0% 95%',
    selected: '0 0% 88.5%',
    secondary: '0 0% 91.5%',
  },
}

const obsidianDark: ThemeColors = {
  background: {
    bg000: '0 0% 14%',
    bg100: '0 0% 7.5%',
    bg200: '0 0% 5.5%',
    bg300: '0 0% 3.5%',
    bg400: '0 0% 2%',
  },
  text: {
    text000: '0 0% 100%',
    text100: '0 0% 93%',
    text200: '0 0% 80%',
    text300: '0 0% 65%',
    text400: '0 0% 51%',
    text500: '0 0% 38%',
    text600: '0 0% 25%',
  },
  accent: {
    brand: '254 76% 68%',
    main000: '255 72% 58%',
    main100: '254 76% 68%',
    main200: '258 88% 75%',
    secondary100: '212 90% 58%',
  },
  semantic: {
    success100: '138 59% 54%',
    success200: '138 59% 60%',
    successBg: '138 24% 16%',
    warning100: '31 82% 58%',
    warning200: '38 74% 66%',
    warningBg: '46 24% 16%',
    danger000: '358 86% 58%',
    danger100: '358 82% 62%',
    danger200: '358 88% 69%',
    dangerBg: '353 24% 16%',
    danger900: '353 18% 24%',
    info100: '212 90% 58%',
    info200: '212 90% 66%',
    infoBg: '212 24% 16%',
  },
  border: {
    border100: '0 0% 17%',
    border200: '0 0% 21%',
    border300: '0 0% 29%',
  },
  special: {
    alwaysBlack: '0 0% 0%',
    alwaysWhite: '0 0% 100%',
    oncolor100: '0 0% 100%',
  },
  surface: {
    background: '0 0% 7%',
    backgroundAlt: '0 0% 9%',
    card: '0 0% 12%',
    cardBorder: '0 0% 20%',
    raised: '0 0% 12%',
    raisedBorder: '0 0% 19%',
    popover: '0 0% 13%',
    toast: '0 0% 15%',
    popoverBorder: '0 0% 23%',
    menu: '0 0% 12%',
    menuHover: '0 0% 17%',
    input: '0 0% 11.5%',
    inputBorder: '0 0% 21%',
    inputBorderHover: '0 0% 29%',
    header: '0 0% 10.5%',
    panel: '0 0% 10.5%',
    sidebar: '0 0% 10.5%',
    selected: '0 0% 18%',
    secondary: '0 0% 18%',
  },
}

export const obsidianTheme: ThemePreset = {
  id: 'obsidian',
  name: 'Obsidian',
  description: 'Obsidian-inspired grayscale with purple accent',
  light: obsidianLight,
  dark: obsidianDark,
}

// ============================================
// Theme Registry
// ============================================

export const builtinThemes: ThemePreset[] = [
  defaultTheme,
  eucalyptusTheme,
  claudeTheme,
  breezeTheme,
  sakuraTheme,
  oceanTheme,
  draculaTheme,
  obsidianTheme,
]

export function getThemePreset(id: string): ThemePreset | undefined {
  const resolvedId = id === 'zai' ? DEFAULT_THEME_ID : id
  return builtinThemes.find(t => t.id === resolvedId)
}

/**
 * 将 ThemeColors 转换为 CSS 变量赋值字符串
 */
export function themeColorsToCSSVars(theme: ThemeColors): string {
  const lines: string[] = []

  // Background
  lines.push(`--bg-000: ${theme.background.bg000};`)
  lines.push(`--bg-100: ${theme.background.bg100};`)
  lines.push(`--bg-200: ${theme.background.bg200};`)
  lines.push(`--bg-300: ${theme.background.bg300};`)
  lines.push(`--bg-400: ${theme.background.bg400};`)

  // Text
  lines.push(`--text-000: ${theme.text.text000};`)
  lines.push(`--text-100: ${theme.text.text100};`)
  lines.push(`--text-200: ${theme.text.text200};`)
  lines.push(`--text-300: ${theme.text.text300};`)
  lines.push(`--text-400: ${theme.text.text400};`)
  lines.push(`--text-500: ${theme.text.text500};`)
  lines.push(`--text-600: ${theme.text.text600};`)

  // Accent
  lines.push(`--accent-brand: ${theme.accent.brand};`)
  lines.push(`--accent-main-000: ${theme.accent.main000};`)
  lines.push(`--accent-main-100: ${theme.accent.main100};`)
  lines.push(`--accent-main-200: ${theme.accent.main200};`)
  lines.push(`--accent-secondary-100: ${theme.accent.secondary100};`)

  // Semantic
  lines.push(`--success-100: ${theme.semantic.success100};`)
  lines.push(`--success-200: ${theme.semantic.success200};`)
  lines.push(`--success-bg: ${theme.semantic.successBg};`)
  lines.push(`--warning-100: ${theme.semantic.warning100};`)
  lines.push(`--warning-200: ${theme.semantic.warning200};`)
  lines.push(`--warning-bg: ${theme.semantic.warningBg};`)
  lines.push(`--danger-000: ${theme.semantic.danger000};`)
  lines.push(`--danger-100: ${theme.semantic.danger100};`)
  lines.push(`--danger-200: ${theme.semantic.danger200};`)
  lines.push(`--danger-bg: ${theme.semantic.dangerBg};`)
  lines.push(`--danger-900: ${theme.semantic.danger900};`)
  lines.push(`--info-100: ${theme.semantic.info100};`)
  lines.push(`--info-200: ${theme.semantic.info200};`)
  lines.push(`--info-bg: ${theme.semantic.infoBg};`)

  // Border
  lines.push(`--border-100: ${theme.border.border100};`)
  lines.push(`--border-200: ${theme.border.border200};`)
  lines.push(`--border-300: ${theme.border.border300};`)

  // Special
  if (theme.special) {
    if (theme.special.alwaysBlack) lines.push(`--always-black: ${theme.special.alwaysBlack};`)
    if (theme.special.alwaysWhite) lines.push(`--always-white: ${theme.special.alwaysWhite};`)
    if (theme.special.oncolor100) lines.push(`--oncolor-100: ${theme.special.oncolor100};`)
  }

  // Primary action surface (neutral primary on Default)
  if (theme.primary) {
    lines.push(`--primary: ${theme.primary.fill};`)
    lines.push(`--primary-foreground: ${theme.primary.foreground};`)
  }

  // Semantic surfaces — 未提供的主题继续走 index.css :root 的灰阶推导。
  if (theme.surface) {
    const s = theme.surface
    const map: Array<[string, string | undefined]> = [
      ['--surface-background', s.background],
      ['--surface-background-alt', s.backgroundAlt],
      ['--surface-card', s.card],
      ['--surface-card-border', s.cardBorder],
      ['--surface-raised', s.raised],
      ['--surface-raised-border', s.raisedBorder],
      ['--surface-popover', s.popover],
      ['--surface-popover-border', s.popoverBorder],
      ['--surface-toast', s.toast],
      ['--surface-menu', s.menu],
      ['--surface-menu-hover', s.menuHover],
      ['--surface-input', s.input],
      ['--surface-input-border', s.inputBorder],
      ['--surface-input-border-hover', s.inputBorderHover],
      ['--surface-header', s.header],
      ['--surface-panel', s.panel],
      ['--surface-sidebar', s.sidebar],
      ['--surface-hover', s.hover],
      ['--surface-selected', s.selected],
      ['--surface-secondary', s.secondary],
    ]
    for (const [name, value] of map) {
      if (value) lines.push(`${name}: ${value};`)
    }
  }

  return lines.join('\n  ')
}
