# Image Uploader

A small Cloudflare Worker with a mobile-friendly upload form. It accepts JPEG files up to 10 MB, finds the highest matching number in a GitHub directory, and creates the next filename (for example, nail54.jpg → nail55.jpg). Uploaded JPEG bytes are preserved.

Each upload is saved as **one commit** that contains four files, so the website (taeyeongbeauty.com) can show the new photo right away:

| File | Made by | Used for |
|---|---|---|
| `nail/nailN.jpg` | original upload | untouched original |
| `thumbs/nailN.webp` | the browser (max 480×600) | gallery grid |
| `view/nailN.webp` | the browser (max 1200×1200) | home slideshow and enlarged view |
| `gallery.json` | the Worker (new entry added at the top) | list of photos the site reads |

The thumbnails are created in the browser before upload, so no image service or GitHub Action is needed. If a browser cannot encode WebP (some older iOS versions), it uses JPEG and the files get a `.jpg` extension; `gallery.json` records the real paths.

**Order of deployment:** the website branch that adds `gallery.json`, `thumbs/` and `view/` must be merged to `main` first. Until `gallery.json` exists in the destination repository, uploads fail on purpose (HTTP 502) instead of writing a partial list.

## Destination

The configuration in wrangler.jsonc points to [leeyu01/taeyeongbeauty.com, main/nail](https://github.com/leeyu01/taeyeongbeauty.com/tree/main/nail). The repository, branch, folder and prefix settings are configurable, as are `THUMB_FOLDER`, `VIEW_FOLDER` and `GALLERY_FILE` (defaults: `thumbs`, `view`, `gallery.json`). The destination folder and `gallery.json` must already exist. This source repository is separate.

## Setup (Windows PowerShell)

1. Install Node.js 22 or newer, Git and npm.
2. Clone this repository and run:

       git clone https://github.com/leeyu01/image-uploader.git
       cd image-uploader
       npm install
       npm test

3. Create a GitHub fine-grained personal access token limited to the destination repository with Contents: Read and write permission. Do not paste it into source files or commit it. See [GitHub Contents API](https://docs.github.com/en/rest/repos/contents).
4. Copy .dev.vars.example to .dev.vars for local development and replace the placeholder with the token:

       Copy-Item .dev.vars.example .dev.vars

5. Run:

       npm run dev

   Open http://localhost:8787. A request without an image should return JSON:

       curl.exe -X POST http://localhost:8787/api/upload

   Local testing with a real token writes to the configured GitHub branch. Use a separate test branch or repository if you do not want to modify the live image folder.

## Production deployment

1. Run npx wrangler login if needed. Deploy a new Worker without a production GitHub token first:

       npm run deploy

   The upload API returns 503 until a token is configured. If updating an already deployed Worker, ensure Access is in place before deployment.
2. Enable Cloudflare Zero Trust and open Workers & Pages → image-uploader → Settings → Access. Enable protection for the Worker and choose All traffic (production and previews). Create an Allow policy with Include → Emails, entering only your exact approved email address. Enable One-time PIN or your preferred identity provider. Remove broad Allow/Bypass policies. Verify every associated hostname and API route is covered, including custom domains. See [Cloudflare Workers Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).
3. In a private window confirm that anonymous requests to the homepage and POST /api/upload are blocked or redirected to login. Verify an unapproved email is denied and an approved email can sign in.
4. Only after verifying Access, set the production secret:

       npx wrangler secret put GITHUB_TOKEN

5. Test with an approved account and verify the new JPEG on GitHub. Repeat the anonymous access checks. Never expose the secret to browser code. Local development does not use Cloudflare Access.

## Custom domain (optional)

For a domain already in your Cloudflare account, add a Worker custom domain in Settings → Domains & Routes. Keep Access enabled on all associated domains and previews. If you use only the custom domain, consider disabling workers.dev and preview URLs. Test the final configuration before enabling uploads.

## Notes and limitations

- JPEG only for the original: the server checks the MIME type and JPEG start/end markers, not a full image decode. It does not convert PNG, WebP, or HEIC, or strip EXIF metadata. Images in the public destination repository are public; do not upload private images.
- No existing image is overwritten: the number is taken from the latest commit and the branch is moved with a non-forced update. If someone else committed in the meantime, the Worker starts over from the new commit (up to 5 attempts). Extremely busy workloads may need a Durable Object.
- Deleting a photo is not supported here. Remove it on GitHub (original, thumbnail, view image and its entry in `gallery.json`), or delete the original and run `python3 scripts/build_gallery.py` in the website repository.
- Directory listings of 1,000 or more entries are rejected to avoid assigning a number from an incomplete listing. For larger directories, migrate to the Git Trees API or a coordinated counter.
- Deleting the highest numbered file permits reuse of its number on the next upload.
- Cloudflare Access is an external security control, not an authentication implementation in this source code. Do not enable the production token on an unprotected Worker.
- Token permissions and branch rules must permit file creation. The Worker logs upstream status codes without returning GitHub error bodies to visitors.
- Thumbnails must be WebP or JPEG; the server checks their file signatures and the thumbnail size fields.
- Tests use mock responses, so they do not write to GitHub.
