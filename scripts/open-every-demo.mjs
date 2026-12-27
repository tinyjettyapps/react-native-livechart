// Opens every demo screen of an installed-from-scratch release app on the connected Android
// device or emulator, touches what is on it, and fails when the app dies. A worklet that
// Hermes cannot run ends the whole process, which no test in Jest or a browser shows.
//
//   node scripts/open-every-demo.mjs <app.apk> [folder for screenshots] [screen ...]
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [apk, folder = "screens", ...only] = process.argv.slice(2);
if (!apk) throw new Error("Usage: open-every-demo.mjs <app.apk> [folder] [screen ...]");
const root = new URL("..", import.meta.url).pathname;
const { scheme, android } = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo;
const app = android.package;

const adb = (...args) => execFileSync("adb", args, { maxBuffer: 1 << 28, timeout: 120_000 });
const shell = (command) => adb("shell", command).toString();
/** Undefined once the app is gone. `pidof` fails then. */
const pid = () => shell(`pidof ${app} || true`).trim() || undefined;

const screens = ["demo", "showcase"]
  .flatMap((group) =>
    readdirSync(join(root, "app", group))
      .filter((file) => file.endsWith(".tsx") && !file.startsWith("_"))
      .map((file) => `${group}/${file.replace(".tsx", "")}`),
  )
  .filter((screen) => only.length === 0 || only.some((name) => screen.endsWith(name)));

mkdirSync(folder, { recursive: true });
adb("install", "-r", apk);
shell("settings put global hide_error_dialogs 1");
const [width, height] = shell("wm size").match(/(\d+)x(\d+)/).slice(1).map(Number);
const x = (part) => Math.round(width * part);
const y = (part) => Math.round(height * part);
const swipe = (x1, y1, x2, y2, ms) => shell(`input swipe ${x(x1)} ${y(y1)} ${x(x2)} ${y(y2)} ${ms}`);

/** What went wrong on one screen, or null. */
async function open(screen) {
  const picture = (name) =>
    writeFileSync(join(folder, `${screen.replace("/", "-")}${name}.png`), adb("exec-out", "screencap", "-p"));
  shell(`am force-stop ${app}`);
  adb("logcat", "-b", "all", "-c");
  shell(`am start -W -a android.intent.action.VIEW -d ${scheme}:///${screen} ${app}`);
  await sleep(5000);
  const started = pid();
  picture("");
  const steps = {
    opening: () => {},
    "holding a finger on it": () => swipe(0.45, 0.35, 0.45, 0.35, 1200),
    "dragging sideways": () => swipe(0.3, 0.35, 0.7, 0.35, 700),
    "scrolling down": () => swipe(0.5, 0.75, 0.5, 0.25, 400),
    "holding a finger further down": () => swipe(0.45, 0.5, 0.45, 0.5, 1200),
    "dragging further down": () => swipe(0.3, 0.5, 0.7, 0.5, 700),
  };
  for (const [name, step] of Object.entries(steps)) {
    step();
    await sleep(400);
    if (started && pid() === started) continue;
    const log = adb("logcat", "-b", "main,crash", "-d", "-v", "brief").toString();
    const why = log.split("\n").filter((line) => /AndroidRuntime|ReactNativeJS|libc\s*\(|DEBUG\s*\(|Error:/.test(line));
    return [`crashed after ${name}`, ...why.slice(0, 25)].join("\n    ");
  }
  picture("-touched");
  // The release app reports an uncaught error of its own code here, and can live on.
  const errors = adb("logcat", "-d", "-v", "brief", "ReactNativeJS:E", "*:S").toString().split("\n")
    .filter((line) => line.startsWith("E/"));
  return errors.length > 0 ? ["reported errors", ...errors.slice(0, 10)].join("\n    ") : null;
}

const failed = [];
for (const screen of screens) {
  const problem = await open(screen);
  console.log(`${problem ? "FAIL" : "ok  "} ${screen}${problem ? `: ${problem}` : ""}`);
  if (problem) failed.push(screen);
}
console.log(`\n${screens.length - failed.length} of ${screens.length} screens work`);
if (screens.length === 0 || failed.length > 0) {
  if (failed.length > 0) console.log(`Not working: ${failed.join(", ")}`);
  process.exit(1);
}
