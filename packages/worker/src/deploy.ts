// Settings the Worker is deployed with: the daemon's upload (packages/kostprobe/src/share) and the
// tests use the same values, so the tested Worker is the deployed one.

export const COMPATIBILITY_DATE = "2026-12-01";

/**
 * Every request runs the Worker first, so expiry (410), the host split and the CSP sandbox apply
 * to every file; assets are reached only through the `ASSETS` binding, with their exact paths.
 */
export const ASSETS_CONFIG = {
  run_worker_first: true,
  html_handling: "none",
  not_found_handling: "none",
} as const;
