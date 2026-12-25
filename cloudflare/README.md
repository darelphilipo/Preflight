# Feed proxy for My Feeds

`rss-proxy-worker.js` is a small Cloudflare Worker that fetches RSS and Atom feeds, and one photo per story, for **My Feeds**, because browsers block most sites from being read directly. My Feeds stays switched off until the site knows the Worker's address.

## Put it online

1. In the Cloudflare dashboard, create a Worker from the "Hello World" starter, name it (for example `preflight-feeds`) and deploy it.
2. Open **Edit code**, delete everything there, paste all of `rss-proxy-worker.js`, and deploy again.
3. Open the Worker's address (it ends in `.workers.dev`). It should say *Preflight feed proxy is running.*

## Connect the site

1. On GitHub, under **Settings → Secrets and variables → Actions → Variables**, add `VITE_RSS_PROXY_URL` with the Worker's full `https://` address.
2. In `.github/workflows/deploy-pages.yml`, under **Build static PWA**, add this line below `VITE_SUPPORT_URL`:

   ```yaml
             VITE_RSS_PROXY_URL: ${{ vars.VITE_RSS_PROXY_URL }}
   ```

3. Push it. The next deploy switches My Feeds on. To switch it off again, delete the variable and redeploy.

## Change it later

Edit the file here first, then paste it into Cloudflare again. Pushing to GitHub does not update the Worker. If an older version is still in Cloudflare, feeds keep working and stories simply have no photo.

To allow another site, such as a test site, add its address to `ALLOWED_ORIGINS` in the file, or add an `EXTRA_ORIGINS` variable in the Worker's settings. Separate several with commas.

## Limits

- 1 MB per feed, 8 MB per photo, 12 seconds per request, about 400 requests a minute per visitor.
- Every feed and every photo is one request: a download with 25 feeds and 150 photos (the most the app asks for) uses 175 of your daily allowance. Photos already on the phone are not fetched again, and **Text only** skips them.
- The site check stops other websites from using the proxy. A script can fake it, but would still only get public feeds and photos.
- The per-visitor limit is a light brake, not a guarantee. The daily request limit on your Cloudflare plan is the hard stop.
