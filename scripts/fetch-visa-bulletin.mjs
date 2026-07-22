import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const categories = ['F1', 'F2A', 'F2B', 'F3', 'F4'];
const monthNames = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'
];

function monthInfo(offset) {
  const now = new Date();
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const key = `${year}-${String(month).padStart(2, '0')}`;
  const slug = monthNames[month - 1];
  const url = `https://travel.state.gov/content/travel/en/legal/visa-law0/visa-bulletin/${year}/visa-bulletin-for-${slug}-${year}.html`;
  return { year, month, key, slug, url };
}

async function parseTables(page) {
  return page.evaluate(({ categories }) => {
    const clean = (value) => String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    const upper = (value) => clean(value).toUpperCase();
    const allTables = [...document.querySelectorAll('table')];

    function tableScore(table) {
      const firstCells = [...table.querySelectorAll('tr')]
        .map((row) => row.querySelector('th,td'))
        .filter(Boolean)
        .map((cell) => upper(cell.textContent));
      return categories.filter((category) => firstCells.includes(category)).length;
    }

    function precedingText(table) {
      let node = table.previousElementSibling;
      const chunks = [];
      let count = 0;
      while (node && count < 8) {
        chunks.unshift(upper(node.textContent));
        node = node.previousElementSibling;
        count += 1;
      }
      return chunks.join(' ');
    }

    function selectTable(kind) {
      const ranked = allTables
        .map((table) => ({ table, score: tableScore(table), heading: precedingText(table) }))
        .filter((item) => item.score >= 3);

      const matcher = kind === 'final'
        ? /FINAL ACTION DATES.*FAMILY-SPONSORED/
        : /DATES FOR FILING.*FAMILY-SPONSORED/;

      return ranked.find((item) => matcher.test(item.heading))?.table || null;
    }

    function readTable(table) {
      if (!table) return {};
      const rows = [...table.querySelectorAll('tr')];
      let headerCells = [];
      let familyIndex = -1;
      let allIndex = -1;

      for (const row of rows) {
        const cells = [...row.querySelectorAll('th,td')];
        if (!cells.length) continue;
        const labels = cells.map((cell) => upper(cell.textContent));
        const familyCandidate = labels.findIndex((label) => label.includes('FAMILY') || label.includes('SPONSORED'));
        const allCandidate = labels.findIndex((label) => label.includes('ALL CHARGEABILITY'));
        if (familyCandidate >= 0 || allCandidate >= 0) {
          headerCells = cells;
          familyIndex = familyCandidate;
          allIndex = allCandidate;
          if (familyIndex >= 0 && allIndex >= 0) break;
        }
      }

      if (familyIndex < 0) {
        const firstDataRow = rows.find((row) => {
          const first = row.querySelector('td,th');
          return first && categories.includes(upper(first.textContent));
        });
        if (firstDataRow) familyIndex = 0;
      }
      if (allIndex < 0 && familyIndex >= 0) allIndex = familyIndex + 1;

      const output = {};
      for (const row of rows) {
        const cells = [...row.querySelectorAll('td,th')];
        if (cells.length <= Math.max(familyIndex, allIndex)) continue;
        const category = upper(cells[familyIndex]?.textContent);
        if (!categories.includes(category)) continue;
        output[category] = clean(cells[allIndex]?.textContent);
      }
      return output;
    }

    return {
      finalAction: readTable(selectTable('final')),
      datesForFiling: readTable(selectTable('filing')),
      title: document.title,
      bodyText: clean(document.body?.innerText).slice(0, 1000)
    };
  }, { categories });
}

async function fetchOne(browser, info) {
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'en-US',
    timezoneId: 'America/New_York',
    viewport: { width: 1440, height: 1000 },
    extraHTTPHeaders: {
      'Accept-Language': 'en-US,en;q=0.9',
      'Upgrade-Insecure-Requests': '1'
    }
  });

  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  try {
    const response = await page.goto(info.url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const status = response?.status() ?? 0;
    await page.waitForTimeout(5000);

    const parsed = await parseTables(page);
    const finalCount = Object.keys(parsed.finalAction).length;
    const filingCount = Object.keys(parsed.datesForFiling).length;

    if (status !== 200 || finalCount < 5 || filingCount < 5) {
      await fs.mkdir('debug', { recursive: true });
      await page.screenshot({ path: `debug/${info.key}.png`, fullPage: true });
      await fs.writeFile(`debug/${info.key}.html`, await page.content(), 'utf8');
      throw new Error(`Unable to parse ${info.key}: HTTP ${status}, final=${finalCount}, filing=${filingCount}, title=${parsed.title}, body=${parsed.bodyText}`);
    }

    const rows = {};
    for (const category of categories) {
      rows[category] = {
        final_action: parsed.finalAction[category] || '',
        dates_for_filing: parsed.datesForFiling[category] || ''
      };
    }

    return {
      bulletin_month: info.key,
      source_url: info.url,
      fetched_at: new Date().toISOString(),
      rows
    };
  } finally {
    await context.close();
  }
}

await fs.mkdir('data', { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: [
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
    '--no-sandbox'
  ]
});

let successCount = 0;
const failures = [];
try {
  for (const offset of [-1, 0, 1, 2]) {
    const info = monthInfo(offset);
    try {
      const result = await fetchOne(browser, info);
      await fs.writeFile(path.join('data', `${info.key}.json`), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      await fs.writeFile(path.join('data', 'latest.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      console.log(`Saved ${info.key}: ${info.url}`);
      successCount += 1;
    } catch (error) {
      failures.push(String(error?.message || error));
      console.warn(`Skipped ${info.key}: ${error?.message || error}`);
    }
  }
} finally {
  await browser.close();
}

if (successCount === 0) {
  throw new Error(`No Visa Bulletin month could be fetched. ${failures.join(' | ')}`);
}
