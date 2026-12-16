const MAX_BYTES = 10 * 1024 * 1024;          // original JPEG
const MAX_DERIVED_BYTES = 3 * 1024 * 1024;   // thumb / view image each
const MAX_TOTAL = MAX_BYTES + 2 * MAX_DERIVED_BYTES + 65536;
const MAX_ATTEMPTS = 5;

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

class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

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
    if (length > MAX_TOTAL) return json({ error: "Maximum image size is 10 MB." }, 413);
    let form;
    try { form = await request.formData(); }
    catch { return json({ error: "Invalid upload form." }, 400); }

    const upload = await readUpload(form);
    return await commitUpload(env, upload);
  } catch (error) {
    if (error instanceof UserError) return json({ error: error.message }, error.status);
    console.error("Upload error:", error.message);
    return json({ error: "Upload failed. Check Worker logs and GitHub configuration." }, 502);
  }
}

/* ---------- request validation ---------- */

async function readUpload(form) {
  const image = form.get("image");
  if (!image || typeof image === "string") throw new UserError("No image received.");
  if (image.type !== "image/jpeg") throw new UserError("Please upload a JPG or JPEG image.");
  if (image.size > MAX_BYTES) throw new UserError("Maximum image size is 10 MB.", 413);
  const original = new Uint8Array(await image.arrayBuffer());
  if (detectType(original) !== "jpg") throw new UserError("The file does not appear to be a JPEG.");

  const thumb = await readDerived(form.get("thumb"), "thumbnail");
  const view = await readDerived(form.get("view"), "preview");

  const w = Number(form.get("thumbWidth"));
  const h = Number(form.get("thumbHeight"));
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 4000 || h > 4000) {
    throw new UserError("Missing thumbnail dimensions.");
  }
  return { original, thumb, view, w, h };
}

async function readDerived(file, label) {
  if (!file || typeof file === "string") throw new UserError("Missing " + label + " image.");
  if (file.size > MAX_DERIVED_BYTES) throw new UserError("The " + label + " image is too large.", 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = detectType(bytes);
  if (!type) throw new UserError("The " + label + " image must be WebP or JPEG.");
  return { bytes, ext: type };
}

// "jpg" | "webp" | null, based on file signatures (not on the declared MIME type)
export function detectType(bytes) {
  const n = bytes.length;
  if (n >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
      bytes[n - 2] === 255 && bytes[n - 1] === 217) return "jpg";
  if (n >= 12 &&
      String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "webp";
  return null;
}

/* ---------- one commit with original + thumb + view + gallery.json ---------- */

async function commitUpload(env, upload) {
  const cfg = settings(env);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const head = await apiJson(env, "/git/ref/heads/" + branchPath(cfg.branch), "Branch lookup");
    const parentSha = head.object.sha;
    const parent = await apiJson(env, "/git/commits/" + parentSha, "Commit lookup");

    const number = await findNextNumber(env, parentSha);
    const name = cfg.prefix + number;
    const paths = {
      full: cfg.folder + "/" + name + ".jpg",
      thumb: cfg.thumbFolder + "/" + name + "." + upload.thumb.ext,
      view: cfg.viewFolder + "/" + name + "." + upload.view.ext
    };

    const gallery = await readGallery(env, cfg.galleryFile, parentSha);
    const entry = { thumb: paths.thumb, view: paths.view, full: paths.full, w: upload.w, h: upload.h };
    const images = [entry, ...gallery.images.filter(i => i.full !== entry.full)];
    const galleryText = JSON.stringify({ ...gallery, images }, null, 1) + "\n";

    const [fullBlob, thumbBlob, viewBlob] = await Promise.all([
      createBlob(env, upload.original),
      createBlob(env, upload.thumb.bytes),
      createBlob(env, upload.view.bytes)
    ]);

    const tree = await apiJson(env, "/git/trees", "Tree creation", {
      method: "POST",
      body: JSON.stringify({
        base_tree: parent.tree.sha,
        tree: [
          { path: paths.full, mode: "100644", type: "blob", sha: fullBlob },
          { path: paths.thumb, mode: "100644", type: "blob", sha: thumbBlob },
          { path: paths.view, mode: "100644", type: "blob", sha: viewBlob },
          { path: cfg.galleryFile, mode: "100644", type: "blob", content: galleryText }
        ]
      })
    });

    const commit = await apiJson(env, "/git/commits", "Commit creation", {
      method: "POST",
      body: JSON.stringify({ message: "Upload " + name + ".jpg", tree: tree.sha, parents: [parentSha] })
    });

    // force:false -> fails if someone else committed in the meantime; then we start over
    const update = await github(env, "/git/refs/heads/" + branchPath(cfg.branch), {
      method: "PATCH",
      body: JSON.stringify({ sha: commit.sha, force: false })
    });
    if (update.ok) {
      return json({ success: true, filename: name + ".jpg", path: paths.full, files: Object.values(paths) });
    }
    if (update.status === 409 || update.status === 422) continue;
    throw new Error("GitHub branch update failed (" + update.status + ").");
  }
  return json({ error: "Upload conflicted with another change. Please retry." }, 409);
}

function branchPath(branch) {
  return branch.split("/").map(encodeURIComponent).join("/");
}

function settings(env) {
  return {
    branch: env.GITHUB_BRANCH,
    folder: env.GITHUB_FOLDER,
    prefix: env.FILE_PREFIX,
    thumbFolder: env.THUMB_FOLDER || "thumbs",
    viewFolder: env.VIEW_FOLDER || "view",
    galleryFile: env.GALLERY_FILE || "gallery.json"
  };
}

async function readGallery(env, galleryFile, ref) {
  const response = await contents(env, galleryFile, ref, { Accept: "application/vnd.github.raw+json" });
  // Fail closed: never recreate the list from scratch and drop existing photos.
  if (!response.ok) throw new Error("GitHub " + galleryFile + " lookup failed (" + response.status + ").");
  let data;
  try { data = JSON.parse(await response.text()); }
  catch { throw new Error(galleryFile + " is not valid JSON."); }
  if (!data || !Array.isArray(data.images)) throw new Error(galleryFile + " has no images list.");
  return data;
}

async function createBlob(env, bytes) {
  const blob = await apiJson(env, "/git/blobs", "Blob creation", {
    method: "POST",
    body: JSON.stringify({ content: toBase64(bytes), encoding: "base64" })
  });
  return blob.sha;
}

/* ---------- GitHub helpers ---------- */

function github(env, apiPath, options = {}) {
  const repo = [env.GITHUB_OWNER, env.GITHUB_REPO].map(encodeURIComponent).join("/");
  return fetch("https://api.github.com/repos/" + repo + apiPath, {
    ...options,
    headers: {
      Authorization: "Bearer " + env.GITHUB_TOKEN,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Cloudflare-Image-Uploader",
      "Content-Type": "application/json",
      ...options.headers
    }
  });
}

async function apiJson(env, apiPath, label, options) {
  const response = await github(env, apiPath, options);
  if (!response.ok) throw new Error(label + " failed (" + response.status + ").");
  return response.json();
}

function contents(env, path, ref, headers) {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  return github(env, "/contents/" + encodedPath + "?ref=" + encodeURIComponent(ref), { headers });
}

async function findNextNumber(env, ref) {
  const response = await contents(env, env.GITHUB_FOLDER, ref);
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
