// Load Playwright from the project (CI) or from a globally installed copy (NODE_PATH).
import { createRequire } from 'node:module';

export async function loadChromium() {
  try {
    return (await import('playwright')).chromium;
  } catch {
    return createRequire(import.meta.url)('playwright').chromium;
  }
}
