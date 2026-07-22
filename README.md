# Visa Bulletin PDF fetcher

GitHub Actions downloads the official Department of State Visa Bulletin PDF, extracts the family-sponsored tables with `pdftotext`, and writes JSON files to `data/`.

## Run

Open **Actions → Fetch Visa Bulletin → Run workflow**.

The workflow checks the previous month, current month, next month, and the month after that. Missing future PDFs are skipped.
