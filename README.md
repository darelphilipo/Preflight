# Preflight — Mobile Browser-Only Offline Magazine

Preflight curates RSS feeds into a static, CORS-free offline magazine edition hosted on **GitHub Pages**, built autonomously with **OpenCode v2** and **GitHub Actions**.

## 5-Minute GitHub Setup

1. **Create a new GitHub repo** named `preflight` and push this starter folder to `main`.
2. **Add your OpenCode secret:** Go to **Settings → Secrets and variables → Actions → New repository secret** and add `OPENCODE_KEY`.
3. **Enable GitHub Pages & Action write permissions:**
   - **Settings → Pages → Build and deployment → Source:** `GitHub Actions`
   - **Settings → Actions → General → Workflow permissions:** `Read and write permissions` + check **Allow GitHub Actions to create and approve pull requests**
4. **Kick off your first runs:**
   - Go to **Actions → Sync RSS Feeds → Run workflow** to generate your first `public/data/catalog.json` + compressed WebP images.
   - Go to **Actions → OpenCode Autopilot → Run workflow** (leave `task_hint` blank or enter `T1`) to let OpenCode scaffold the mobile PWA shell.
   - Or open any GitHub Issue and comment `/opencode <your instruction>` to trigger **OpenCode GitHub Bot** from your phone.

## Included Workflows
- `.github/workflows/sync-feeds.yml` — Fetches curated RSS feeds from `feeds.json` every 6 hours, extracts full articles with Readability, sanitizes HTML with DOMPurify, compresses images to WebP (<= 800px), and triggers Pages deploy.
- `.github/workflows/deploy-pages.yml` — Builds and deploys the static PWA to GitHub Pages.
- `.github/workflows/opencode-autopilot.yml` — Runs `@opencode/cli@latest` (`opencode/deepseek-v4.1-flash-free`) every 6 hours against `TASKS.md`, with `wip/opencode-checkpoint` fallback if a build fails.
- `.github/workflows/opencode-bot.yml` — Listens for `/opencode ...` comments from the repo owner on Issues/PRs and opens a PR with the requested changes.
