# Image Uploader

A small Cloudflare Worker with a mobile-friendly upload form. It accepts JPEG files up to 10 MB, finds the highest matching number in a GitHub directory, and creates the next filename (for example, nail54.jpg → nail55.jpg). Uploaded JPEG bytes are preserved.

## Destination

The configuration in wrangler.jsonc points to [leeyu01/taeyeongbeauty.com, main/nail](https://github.com/leeyu01/taeyeongbeauty.com/tree/main/nail). All five repository, branch, folder and prefix settings are configurable. The destination folder must already exist. This source repository is separate.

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

- JPEG only: the server checks the MIME type and JPEG start/end markers, not a full image decode. It does not convert PNG, WebP, or HEIC, or strip EXIF metadata. Images in the public destination repository are public; do not upload private images.
- No existing image is overwritten: the create request omits a file SHA. Concurrent conflicts trigger a fresh directory lookup and limited retries. Extremely busy workloads may need a Durable Object.
- Directory listings of 1,000 or more entries are rejected to avoid assigning a number from an incomplete listing. For larger directories, migrate to the Git Trees API or a coordinated counter.
- Deleting the highest numbered file permits reuse of its number on the next upload.
- Cloudflare Access is an external security control, not an authentication implementation in this source code. Do not enable the production token on an unprotected Worker.
- Token permissions and branch rules must permit file creation. The Worker logs upstream status codes without returning GitHub error bodies to visitors.
- Tests use mock responses, so they do not write to GitHub.
