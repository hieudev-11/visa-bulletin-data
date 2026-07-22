import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const categories = ['F1', 'F2A', 'F2B', 'F3', 'F4'];
const monthNames = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

function monthInfo(offset) {
  const now = new Date();
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const key = `${year}-${String(month).padStart(2, '0')}`;
  const monthName = monthNames[month - 1];
  const url = `https://travel.state.gov/content/dam/visas/Bulletins/visabulletin_${monthName}${year}.pdf`;
  return { year, month, key, monthName, url };
}

function normalizeText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/[\u00a0\u2000-\u200b]/g, ' ')
    .replace(/\u000c/g, '\n');
}

function sectionBetween(text, startPattern, endPattern) {
  const start = text.search(startPattern);
  if (start < 0) return '';
  const rest = text.slice(start);
  const endMatch = rest.slice(1).search(endPattern);
  return endMatch >= 0 ? rest.slice(0, endMatch + 1) : rest;
}

function parseFamilyTable(section, label) {
  const output = {};
  for (const category of categories) {
    const regex = new RegExp(`^\\s*${category}\\s+([^\\s]+)`, 'mi');
    const match = section.match(regex);
    if (match) output[category] = match[1].trim();
  }

  const count = Object.keys(output).length;
  if (count !== categories.length) {
    throw new Error(`${label}: expected 5 categories, parsed ${count}`);
  }
  return output;
}

function parsePdfText(rawText) {
  const text = normalizeText(rawText);
  const finalSection = sectionBetween(
    text,
    /Final Action Dates for Family-Sponsored Preference/i,
    /Dates for Filing Family-Sponsored/i
  );
  const filingSection = sectionBetween(
    text,
    /Dates for Filing Family-Sponsored/i,
    /Employment-Based Preferences|Final Action Dates for Employment-Based/i
  );

  if (!finalSection || !filingSection) {
    throw new Error('Family-sponsored table headings were not found in PDF text');
  }

  return {
    finalAction: parseFamilyTable(finalSection, 'final action'),
    datesForFiling: parseFamilyTable(filingSection, 'dates for filing')
  };
}

async function downloadPdf(url, destination) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
      Accept: 'application/pdf,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9'
    }
  });

  if (!response.ok) {
    throw new Error(`PDF HTTP ${response.status}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get('content-type') || '';
  if (buffer.length < 10000 || !buffer.subarray(0, 4).equals(Buffer.from('%PDF'))) {
    throw new Error(`Response is not a valid PDF: type=${contentType}, bytes=${buffer.length}`);
  }

  await fs.writeFile(destination, buffer);
}

async function fetchOne(info) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'visa-bulletin-'));
  const pdfPath = path.join(tempDir, `${info.key}.pdf`);
  const textPath = path.join(tempDir, `${info.key}.txt`);

  try {
    await downloadPdf(info.url, pdfPath);
    await execFileAsync('pdftotext', ['-layout', '-enc', 'UTF-8', pdfPath, textPath], {
      timeout: 60000,
      maxBuffer: 10 * 1024 * 1024
    });

    const text = await fs.readFile(textPath, 'utf8');
    const parsed = parsePdfText(text);
    const rows = {};

    for (const category of categories) {
      rows[category] = {
        final_action: parsed.finalAction[category],
        dates_for_filing: parsed.datesForFiling[category]
      };
    }

    return {
      bulletin_month: info.key,
      source_url: info.url,
      fetched_at: new Date().toISOString(),
      rows
    };
  } catch (error) {
    await fs.mkdir('debug', { recursive: true });
    try { await fs.copyFile(pdfPath, path.join('debug', `${info.key}.pdf`)); } catch {}
    try { await fs.copyFile(textPath, path.join('debug', `${info.key}.txt`)); } catch {}
    throw error;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

await fs.mkdir('data', { recursive: true });
let successCount = 0;
const failures = [];

for (const offset of [-1, 0, 1, 2]) {
  const info = monthInfo(offset);
  try {
    const result = await fetchOne(info);
    await fs.writeFile(path.join('data', `${info.key}.json`), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    await fs.writeFile(path.join('data', 'latest.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    console.log(`Saved ${info.key} from PDF: ${info.url}`);
    successCount += 1;
  } catch (error) {
    const message = `${info.key}: ${error?.message || error}`;
    failures.push(message);
    console.warn(`Skipped ${message}`);
  }
}

if (successCount === 0) {
  throw new Error(`No Visa Bulletin PDF could be fetched. ${failures.join(' | ')}`);
}
