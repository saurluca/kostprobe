import Module from "node:module";

const THEME = "nativewind/theme";
type Select = Record<string | number, unknown>;
const px = (v = 1) => `${v}px`;

/**
 * Browser values for the RN-only helpers of `nativewind/theme` (4.x). Its own web build returns
 * unitless numbers (`hairlineWidth()` is `1`), which are invalid CSS lengths.
 */
const SHIMS: Record<string, unknown> = {
  hairlineWidth: () => "1px",
  platformSelect: (s: Select) => s.web ?? s.default,
  pixelScaleSelect: (s: Select) => s[1] ?? s.default,
  fontScaleSelect: (s: Select) => s[1] ?? s.default,
  pixelScale: px,
  fontScale: px,
  getPixelSizeForLayoutSize: px,
  roundToNearestPixel: px,
  // Platform colours don't exist in a browser; the last argument is the fallback.
  platformColor: (...colors: unknown[]) => colors.at(-1),
};

const warned = new Set<string>();

/**
 * When the project has NativeWind, put the shims in Node's require cache as `nativewind/theme`, so
 * the project's tailwind.config gets them. Unknown helpers warn once on stderr and give `initial`.
 */
export function shimNativewind(configPath: string): void {
  const require = Module.createRequire(configPath);
  let path: string;
  try {
    path = require.resolve(THEME);
  } catch {
    return; // Not a NativeWind project.
  }
  const exports = new Proxy(SHIMS, {
    get(target, key) {
      if (typeof key !== "string" || key in target || key === "__esModule" || key === "default")
        return Reflect.get(target, key);
      if (!warned.has(key)) {
        warned.add(key);
        console.warn(`kostprobe: nativewind/theme ${key}() has no browser shim; using "initial".`);
      }
      return () => "initial";
    },
  });
  require.cache[path] = Object.assign(new Module(path), { filename: path, loaded: true, exports });
}
