const form = document.getElementById("uploadForm");
const input = document.getElementById("imageInput");
const button = document.getElementById("uploadButton");
const preview = document.getElementById("preview");
const status = document.getElementById("status");
let previewURL;

// Same sizes the website expects: gallery thumbnail and larger "view" image.
const THUMB_BOX = [480, 600];
const VIEW_BOX = [1200, 1200];

function clearPreview() {
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = undefined;
  preview.removeAttribute("src");
  preview.hidden = true;
}
input.addEventListener("change", () => {
  clearPreview();
  status.textContent = "";
  const file = input.files[0];
  button.disabled = !file || file.type !== "image/jpeg" || file.size > 10 * 1024 * 1024;
  if (!file) return;
  if (button.disabled) { status.textContent = "Choose a JPG image up to 10 MB."; return; }
  previewURL = URL.createObjectURL(file);
  preview.src = previewURL;
  preview.hidden = false;
});

async function decode(file) {
  // createImageBitmap applies the EXIF rotation by default in current browsers.
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch { /* fall through to <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toBlob(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

// Fit inside box without enlarging. WebP when the browser can encode it, otherwise JPEG.
async function resize(source, [maxW, maxH], quality) {
  const sw = source.naturalWidth || source.width;
  const sh = source.naturalHeight || source.height;
  const scale = Math.min(maxW / sw, maxH / sh, 1);
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  let blob = await toBlob(canvas, "image/webp", quality);
  if (!blob || blob.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", 0.82);
  if (!blob) throw new Error("Could not create a resized image in this browser.");
  return { blob, width, height };
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = input.files[0];
  if (!file || button.disabled) return;
  button.disabled = true;
  input.disabled = true;
  try {
    status.textContent = "Preparing thumbnails...";
    const source = await decode(file);
    const thumb = await resize(source, THUMB_BOX, 0.75);
    const view = await resize(source, VIEW_BOX, 0.8);
    if (source.close) source.close();

    const data = new FormData();
    data.append("image", file);
    data.append("thumb", thumb.blob, "thumb");
    data.append("view", view.blob, "view");
    data.append("thumbWidth", String(thumb.width));
    data.append("thumbHeight", String(thumb.height));

    status.textContent = "Uploading...";
    const response = await fetch("/api/upload", { method: "POST", body: data });
    if (response.redirected || !response.headers.get("Content-Type")?.includes("application/json")) {
      throw new Error("Unexpected server response. Refresh the page and check your login or Worker logs.");
    }
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || "Upload failed.");
    status.textContent = "Upload successful!\nFilename: " + result.filename + "\nGitHub path: " + result.path;
    input.value = "";
    clearPreview();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    input.disabled = false;
    button.disabled = !input.files[0];
  }
});
