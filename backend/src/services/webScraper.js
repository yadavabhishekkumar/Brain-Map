'use strict';

const fs = require('fs');
const { chromium } = require('playwright');

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

function findChrome() {
  if (process.env.EPAPER_CHROME_PATH) return process.env.EPAPER_CHROME_PATH;
  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch (e) {
    /* ignore */
  }
  return (
    CHROME_CANDIDATES.find((p) => {
      try {
        return fs.existsSync(p);
      } catch (e) {
        return false;
      }
    }) || null
  );
}

// Basic guard against obvious internal/private targets (prevents SSRF).
function isBlockedHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h.endsWith('.local')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(h)) return true;
  if (/^[0:]+$/.test(h)) return true;
  return false;
}

// Open `url` in a headless browser, let JavaScript run, and return the rendered
// text plus any JSON/API responses the page itself requested (so SPA content
// that is loaded via XHR/fetch is captured too).
async function scrapePage(rawUrl, options = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch (e) {
    return { error: 'A valid URL is required.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { error: 'Only http:// and https:// URLs are allowed.' };
  }
  if (isBlockedHost(url.hostname)) {
    return { error: 'This URL points to a private/local address and is not allowed.' };
  }

  const waitMs = Number(options.wait_ms) > 0 ? Number(options.wait_ms) : 3000;
  const chrome = findChrome();
  if (!chrome) {
    return { error: 'No Chrome/Chromium found. Install Chrome, or run `npx playwright install chromium`.' };
  }

  let browser;
  try {
    browser = await chromium.launch({
      executablePath: chrome,
      headless: true,
      args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
    });
  } catch (e) {
    try {
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    } catch (e2) {
      return { error: 'Could not launch a headless browser: ' + e2.message };
    }
  }

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

    // Listen to the page's outgoing requests and capture JSON/API responses.
    const captured = [];
    page.on('response', (resp) => {
      if (captured.length >= 12) return;
      const ct = (resp.headers()['content-type'] || '').toLowerCase();
      const u = resp.url();
      const interesting = ct.includes('json') || ct.includes('xml') || /\/api\//i.test(u) || /graphql/i.test(u);
      if (!interesting) return;
      captured.push(
        resp
          .text()
          .then((body) => ({ url: u, status: resp.status(), body: String(body || '').slice(0, 4000) }))
          .catch(() => ({ url: u, status: resp.status(), body: '' }))
      );
    });

    try {
      await page.goto(url.href, { waitUntil: 'networkidle', timeout: 40000 });
    } catch (e) {
      try {
        await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 40000 });
      } catch (e2) {
        /* navigation may abort for downloads/redirects */
      }
    }
    await page.waitForTimeout(waitMs);

    const title = await page.title().catch(() => '');
    const text = await page.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => '');

    const settled = await Promise.allSettled(captured);
    const apiResponses = settled
      .filter((r) => r.status === 'fulfilled')
      .map((r) => r.value)
      .slice(0, 8);

    return {
      url: url.href,
      title,
      text: String(text || '').slice(0, 12000),
      api_responses: apiResponses,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = { scrapePage };
