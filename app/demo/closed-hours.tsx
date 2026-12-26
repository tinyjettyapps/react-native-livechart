import { useState } from "react";
import { Text } from "react-native";
import {
  LiveChart,
  type CandlePoint,
  type ClosedHoursSpan,
  type LiveChartPoint,
  type ScrubPoint,
} from "react-native-livechart";
import { useSharedValue } from "react-native-reanimated";

import { Chip, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { ACCENT } from "../../demo-lib/shared";
import { demoStyles } from "../../demo-lib/styles";
import { APP_THEME } from "../../demo-lib/theme";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const EASTERN = -5 * HOUR; // New York in winter
const SESSION = 6.5 * HOUR;
const CANDLE = 15 * MINUTE;

// New York sessions around Presidents' Day 2026: Wed, Thu, Fri, a three-day
// weekend, Tue, Wed. The last one is still open at 13:00.
const OPENS = [11, 12, 13, 17, 18].map(
  (day) => Date.UTC(2026, 1, day, 14, 30) / 1000,
);
const NOW = OPENS[OPENS.length - 1] + 3.5 * HOUR;
const CLOSED: ClosedHoursSpan[] = OPENS.slice(1).map((open, i) => ({
  from: OPENS[i] + SESSION,
  to: open,
}));

/** One price a minute while the market is open, with a jump over each night. */
function seedSessions() {
  let seed = 7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };
  const points: LiveChartPoint[] = [];
  let price = 184;
  for (const open of OPENS) {
    if (open !== OPENS[0]) price += random() * 5;
    const end = Math.min(open + SESSION, NOW);
    for (let time = open; time <= end; time += MINUTE) {
      points.push({ time, value: price });
      price += random() * 0.42 + 0.002;
    }
  }
  return points;
}

function toCandles(points: LiveChartPoint[]) {
  const candles: CandlePoint[] = [];
  for (const { time, value } of points) {
    // The closing print belongs to the session's last candle, not to a new one.
    const closing = CLOSED.some((span) => span.from === time);
    const bucket = Math.floor((closing ? time - 1 : time) / CANDLE) * CANDLE;
    const last = candles[candles.length - 1];
    if (last?.time !== bucket) {
      candles.push({ time: bucket, open: value, high: value, low: value, close: value });
    } else {
      last.high = Math.max(last.high, value);
      last.low = Math.min(last.low, value);
      last.close = value;
    }
  }
  return candles;
}

const DAYS = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"]; // 1970 began on a Thursday

/** Clock time in New York, with the weekday at the open. */
function formatTime(time: number) {
  "worklet";
  const local = time + EASTERN;
  const minutes = Math.floor((local % DAY) / MINUTE);
  const clock = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
  return minutes === 9 * 60 + 30
    ? `${DAYS[Math.floor(local / DAY) % 7]} ${clock}`
    : clock;
}

function describe(point: ScrubPoint | null) {
  if (!point) return "Scrub the chart: callbacks report real times.";
  const local = new Date((point.time + EASTERN) * 1000);
  return `${local.toUTCString().slice(0, 22)} New York · $${point.value?.toFixed(2) ?? "–"}`;
}

const SESSIONS = [
  { label: "Hours", count: 1 },
  { label: "3 sessions", count: 3 },
  { label: "All 5", count: 5 },
];

export default function ClosedHoursScreen() {
  const [hidden, setHidden] = useState(true);
  const [candleMode, setCandleMode] = useState(false);
  const [sessions, setSessions] = useState(3);
  const [scrubbed, setScrubbed] = useState<ScrubPoint | null>(null);

  const [seed] = useState(() => {
    const points = seedSessions();
    return { points, candles: toCandles(points) };
  });
  const data = useSharedValue(seed.points);
  const value = useSharedValue(seed.points[seed.points.length - 1].value);
  const candles = useSharedValue(seed.candles.slice(0, -1));
  const liveCandle = useSharedValue<CandlePoint | null>(
    seed.candles[seed.candles.length - 1],
  );

  // The same sessions either way: `timeWindow` counts open time once closed
  // hours are hidden.
  const first = OPENS[OPENS.length - sessions];
  const openTime = (sessions - 1) * SESSION + (NOW - OPENS[OPENS.length - 1]);

  return (
    <DemoScreen
      title="Closed hours"
      docs="guides/closed-hours"
      description="closedHours: five New York sessions around a holiday weekend, side by side or spread over real time. Drag to scroll, pinch to zoom."
      chart={
        <LiveChart
          mode={candleMode ? "candle" : "line"}
          data={data}
          value={value}
          candles={candles}
          liveCandle={liveCandle}
          candleWidth={CANDLE}
          accentColor={ACCENT}
          theme={APP_THEME}
          closedHours={hidden ? CLOSED : undefined}
          timeWindow={hidden ? openTime : NOW - first}
          nowOverride={NOW}
          pulse={false}
          timeScroll
          zoom
          formatTime={formatTime}
          onScrub={setScrubbed}
        />
      }
    >
      <Text style={demoStyles.scrubReadout}>{describe(scrubbed)}</Text>
      <ControlRow label="Closed hours">
        <ToggleChip label="Hide them" value={hidden} onChange={setHidden} />
      </ControlRow>
      <ControlRow label="Chart">
        <Chip label="Line" active={!candleMode} onPress={() => setCandleMode(false)} />
        <Chip label="Candles" active={candleMode} onPress={() => setCandleMode(true)} />
      </ControlRow>
      <ControlRow label="Window">
        {SESSIONS.map(({ label, count }) => (
          <Chip
            key={label}
            label={label}
            active={sessions === count}
            onPress={() => setSessions(count)}
          />
        ))}
      </ControlRow>
    </DemoScreen>
  );
}
