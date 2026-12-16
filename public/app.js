const form = document.getElementById("uploadForm");
const input = document.getElementById("imageInput");
const button = document.getElementById("uploadButton");
const preview = document.getElementById("preview");
const status = document.getElementById("status");
let previewURL;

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

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = input.files[0];
  if (!file || button.disabled) return;
  const data = new FormData();
  data.append("image", file);
  button.disabled = true;
  input.disabled = true;
  status.textContent = "Uploading...";
  try {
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
