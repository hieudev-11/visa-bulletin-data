# Visa Bulletin GitHub Fetcher

This repository runs Playwright on GitHub Actions and writes parsed Visa Bulletin data to `data/YYYY-MM.json`.

## Setup

1. Create a new GitHub repository.
2. Upload all files in this folder to the repository root.
3. Open **Actions** → **Fetch Visa Bulletin** → **Run workflow**.
4. After a successful run, confirm that `data/YYYY-MM.json` exists.
5. Use this raw base URL in WordPress:

   `https://raw.githubusercontent.com/OWNER/REPOSITORY/main/data`

The workflow runs once per day and can also be started manually.
