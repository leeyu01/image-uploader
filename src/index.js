const MAX_BYTES = 10 * 1024 * 1024;
const json = (data, status = 200) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store" }
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/upload") {
      if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
      return handleUpload(request, env);
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "Not found." }, 404);
    return env.ASSETS.fetch(request);
  }
};

async function handleUpload(request, env) {
  try {
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) {
      return json({ error: "Cross-origin uploads are not allowed." }, 403);
    }
    if (!env.GITHUB_TOKEN) return json({ error: "Upload is not configured." }, 503);
    if (!request.headers.get("Content-Type")?.startsWith("multipart/form-data")) {
      return json({ error: "No image received." }, 400);
    }
    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > MAX_BYTES + 65536) return json({ error: "Maximum image size is 10 MB." }, 413);
    let form;
    try { form = await request.formData(); }
    catch { return json({ error: "Invalid upload form." }, 400); }
    const file = form.get("image");
    if (!file || typeof file === "string") return json({ error: "No image received." }, 400);
    if (file.type !== "image/jpeg") return json({ error: "Please upload a JPG or JPEG image." }, 400);
    if (file.size > MAX_BYTES) return json({ error: "Maximum image size is 10 MB." }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 ||
        bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) {
      return json({ error: "The file does not appear to be a JPEG." }, 400);
    }
    const content = toBase64(bytes);
    let number = await findNextNumber(env);
    for (let attempt = 0; attempt < 5; attempt++) {
      const filename = env.FILE_PREFIX + number + ".jpg";
      const path = env.GITHUB_FOLDER + "/" + filename;
      const response = await github(env, path, {
        method: "PUT",
        body: JSON.stringify({ message: "Upload " + filename, content, branch: env.GITHUB_BRANCH })
      });
      if (response.ok) return json({ success: true, filename, path });
      if (response.status === 409 || response.status === 422) {
        const next = await findNextNumber(env);
        // Re-read the highest number; never overwrite an existing file (no SHA in PUT).
        if (response.status === 422 && next <= number) {
          throw new Error("GitHub rejected the upload (422). Check branch rules and permissions.");
        }
        number = next;
        continue;
      }
      throw new Error("GitHub upload failed (" + response.status + ").");
    }
    return json({ error: "Upload conflicted with another change. Please retry." }, 409);
  } catch (error) {
    console.error("Upload error:", error.message);
    return json({ error: "Upload failed. Check Worker logs and GitHub configuration." }, 502);
  }
}

function github(env, path, options = {}) {
  const repo = [env.GITHUB_OWNER, env.GITHUB_REPO].map(encodeURIComponent).join("/");
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const url = new URL("https://api.github.com/repos/" + repo + "/contents/" + encodedPath);
  if (!options.method) url.searchParams.set("ref", env.GITHUB_BRANCH);
  return fetch(url, {
    ...options,
    headers: {
      Authorization: "Bearer " + env.GITHUB_TOKEN,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Cloudflare-Image-Uploader",
      "Content-Type": "application/json"
    }
  });
}

async function findNextNumber(env) {
  const response = await github(env, env.GITHUB_FOLDER);
  if (!response.ok) throw new Error("GitHub folder lookup failed (" + response.status + ").");
  const files = await response.json();
  if (!Array.isArray(files)) throw new Error("GitHub folder is not a directory.");
  // Contents API lists at most 1,000 entries. Fail closed rather than assign a wrong number.
  if (files.length >= 1000) throw new Error("GitHub folder listing limit reached.");
  return nextNumber(files, env.FILE_PREFIX);
}

export function nextNumber(files, prefix) {
  const normalizedPrefix = prefix.toLowerCase();
  let max = 0;
  for (const file of files) {
    if (file.type !== "file") continue;
    const name = file.name.toLowerCase();
    if (!name.startsWith(normalizedPrefix) || !name.endsWith(".jpg")) continue;
    const suffix = name.slice(prefix.length, -4);
    if (!/^\d+$/.test(suffix)) continue;
    const n = Number(suffix);
    if (!Number.isSafeInteger(n) || n >= Number.MAX_SAFE_INTEGER) throw new Error("Invalid filename number.");
    max = Math.max(max, n);
  }
  return max + 1;
}

function toBase64(bytes) {
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(""));
}
