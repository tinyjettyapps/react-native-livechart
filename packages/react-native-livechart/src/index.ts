/**
 * Public API — stable exports for `react-native-livechart` consumers.
 *
 * @remarks Conceptually inspired by [liveline](https://github.com/benjitaylor/liveline)
 * (Benji Taylor) — live charts for React. This package is a separate React Native
 * implementation on Skia and Reanimated, not a fork of the web library.
 */

// ── Components ───────────────────────────────────────────────────────────────

import { LiveChart } from "./components/LiveChart";
import { LiveChartSeries } from "./components/LiveChartSeries";
import { LiveChartTransition } from "./components/LiveChartTransition";

export { LiveChart, LiveChartSeries, LiveChartTransition };
export type { LiveChartTransitionProps } from "./components/LiveChartTransition";

// ── Indicators (children of the charts) ──────────────────────────────────────

export { BollingerBands, Indicator, MovingAverage, Vwap } from "./components/Indicator";
export { Atr, IndicatorBars, IndicatorPanel, Macd, Rsi, Stochastic, Volume } from "./components/IndicatorPanel";
export { createIndicator } from "./components/createIndicator";
export { atr, ema, rsi, sma } from "./math/customIndicator";

// ── Drawings (children of either chart) ──────────────────────────────────────

export { FibonacciLevels, HorizontalLine, Measure, Rectangle, TrendLine } from "./components/Drawing";

// ── Utilities ────────────────────────────────────────────────────────────────

export { formatTime, formatValue } from "./lib/format";
export { MONO_FONT_FAMILY } from "./lib/monoFontFamily";

// ── Optional hooks (degen / trade markers — see README) ───────────────────────

export { useDegen } from "./hooks/useDegen";
export { useTradeStream } from "./hooks/useTradeStream";

// ── renderOverlay bridge hooks (reactive price→Y / time→X for custom overlays) ──

export { usePriceY, useTimeX } from "./hooks/useChartOverlayContext";

// ── Types ────────────────────────────────────────────────────────────────────

export type {
  AreaDotsConfig,
  AxisAutoHideConfig,
  AxisLabelConfig,
  BadgeConfig,
  BadgeMetrics,
  BadgeStyleConfig,
  BadgeVariant,
  BollingerBandsProps,
  CandleGap,
  CandleGapBandStyle,
  CandleGapBridgeStyle,
  CandleGapKind,
  CandleGapLabelStyle,
  CandleGapStyle,
  CandleGapsConfig,
  CandleMetrics,
  CandlePoint,
  CanvasMode,
  ChartGap,
  ChartGapBandStyle,
  ChartGapBridgeStyle,
  ChartGapKind,
  ChartGapLabelStyle,
  ChartGapsConfig,
  ChartGapStyle,
  ChartInsets,
  ChartOverlayContext,
  ChartPlotRect,
  ChartScale,
  ChartSegment,
  ChartViewportControl,
  ClosedHoursSpan,
  CustomIndicatorOptions,
  CustomIndicatorPanel,
  CustomIndicatorParams,
  CustomIndicatorProps,
  DegenOptions,
  DegenShakePayload,
  DotConfig,
  DotGlowConfig,
  DotRingConfig,
  Drawing,
  EmptyStateMetrics,
  FibonacciLevelsProps,
  FontConfig,
  FreeCrosshairConfig,
  FontWeight,
  GradientConfig,
  GridMetrics,
  GridStyleConfig,
  HorizontalLineProps,
  IndicatorBarsProps,
  IndicatorInput,
  IndicatorLineStyle,
  IndicatorPanelLayout,
  IndicatorPanelProps,
  IndicatorPrice,
  IndicatorProps,
  IndicatorValue,
  LeftEdgeFadeConfig,
  LegendConfig,
  LegendStyle,
  LineConfig,
  LineStyleConfig,
  LiveChartCoreProps,
  LiveChartFrameStats,
  LiveChartHandle,
  LiveChartMetrics,
  LiveChartMetricsOverride,
  LiveChartPalette,
  LiveChartPoint,
  LiveChartProps,
  LiveChartSeriesProps,
  LoadingConfig,
  Marker,
  MarkerClusterConfig,
  MarkerGroupBadge,
  MarkerKind,
  MarkerPressEvent,
  MarkerRenderContext,
  MarkerSide,
  MeasureProps,
  Momentum,
  MomentumConfig,
  MotionMetrics,
  MovingAverageProps,
  MultiSeriesDotConfig,
  PerSeriesTooltipConfig,
  PriceCrossEvent,
  PriceScrollConfig,
  PriceScaleConfig,
  PriceScaleMode,
  SeriesPriceScaleConfig,
  PulseConfig,
  RangeAnimationConfig,
  RectangleProps,
  SeriesRangeAnimationConfig,
  ReferenceLine,
  ReferenceLineBadgeConfig,
  ReferenceLineValueBadgeConfig,
  ReferenceLineGroupingConfig,
  ReferenceLineRenderProps,
  ResetButtonConfig,
  ResetButtonRenderProps,
  ReturnToLiveConfig,
  ScrubActionConfig,
  ScrubActionPoint,
  ScrubConfig,
  ScrubMarkerConfig,
  ScrubPoint,
  ScrubPointCore,
  ScrubPointMulti,
  ScrubSeriesValue,
  SelectionDotConfig,
  SelectionDotProps,
  SelectionDotRingConfig,
  SeriesConfig,
  ThemeMode,
  ThresholdConfig,
  ThresholdBadgeRenderProps,
  ThresholdFillConfig,
  ThresholdLineConfig,
  TimeScrollConfig,
  TooltipRenderProps,
  TradeEvent,
  TransitionConfig,
  TrendLineProps,
  ValueLineConfig,
  ViewportConfig,
  VisibleRange,
  VolumeConfig,
  VwapProps,
  AtrProps,
  MacdProps,
  RsiProps,
  StochasticProps,
  ScrubIndicator,
  VolumeProps,
  XAxisConfig,
  YAxisConfig,
  YAxisScaleGestureConfig,
  ZoomConfig,
} from "./types";
