import test from "node:test";
import assert from "node:assert/strict";
import worker, { nextNumber, detectType } from "../src/index.js";

const file = name => ({ name, type: "file" });
const JPEG = new Uint8Array([255, 216, 255, 224, 255, 217]);
const WEBP = new Uint8Array([...Buffer.from("RIFF"), 4, 0, 0, 0, ...Buffer.from("WEBP")]);

test("highest existing number, not file count", () => {
  assert.equal(nextNumber(["nail1.jpg","nail54.jpg","nail9.jpg","nail100.png"].map(file),"nail"),55);
  assert.equal(nextNumber([], "nail"),1);
  assert.equal(nextNumber([file("HAIR12.JPG"),file("nail99.jpg")],"hair"),13);
});

test("detectType uses file signatures", () => {
  assert.equal(detectType(JPEG), "jpg");
  assert.equal(detectType(WEBP), "webp");
  assert.equal(detectType(new Uint8Array([1, 2, 3, 4, 5])), null);
  assert.equal(detectType(new Uint8Array([255, 216, 255, 224])), null); // no end marker
});

const env = { GITHUB_TOKEN: "test", GITHUB_OWNER: "owner", GITHUB_REPO: "repo", GITHUB_BRANCH: "main", GITHUB_FOLDER: "nail", FILE_PREFIX: "nail" };

test("empty POST returns JSON", async () => {
  const r = await worker.fetch(new Request("http://localhost/api/upload",{method:"POST"}),env);
  assert.equal(r.status,400);
  assert.equal((await r.json()).error,"No image received.");
});

test("missing token fails closed", async () => {
  const r = await worker.fetch(new Request("http://localhost/api/upload",{method:"POST"}),{});
  assert.equal(r.status,503);
});

function uploadRequest({ thumb = WEBP, view = WEBP, w = "480", h = "600", skip = [] } = {}) {
  const form = new FormData();
  form.append("image", new Blob([JPEG],{type:"image/jpeg"}), "original.jpg");
  if (!skip.includes("thumb")) form.append("thumb", new Blob([thumb]), "thumb");
  if (!skip.includes("view")) form.append("view", new Blob([view]), "view");
  form.append("thumbWidth", w);
  form.append("thumbHeight", h);
  return new Request("http://localhost/api/upload",{method:"POST",body:form});
}

const EXISTING_GALLERY = {
  images: [{ thumb: "thumbs/nail54.webp", view: "view/nail54.webp", full: "nail/nail54.jpg", w: 480, h: 523 }]
};

// Fake GitHub. `refUpdates` lists the status codes returned for successive ref PATCH calls.
function mockGitHub(t, { refUpdates = [200], gallery = EXISTING_GALLERY, galleryStatus = 200 } = {}) {
  const calls = [];
  let headSha = "head1";
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    const method = options.method || "GET";
    calls.push({ url: u, method, body: options.body ? JSON.parse(options.body) : undefined, headers: options.headers });
    const path = u.replace("https://api.github.com/repos/owner/repo", "");
    if (method === "GET" && path === "/git/ref/heads/main") return Response.json({ object: { sha: headSha } });
    if (method === "GET" && path.startsWith("/git/commits/")) return Response.json({ tree: { sha: "tree-of-" + path.split("/").pop() } });
    if (method === "GET" && path.startsWith("/contents/nail?")) return Response.json([file("nail53.jpg"), file("nail54.jpg")]);
    if (method === "GET" && path.startsWith("/contents/gallery.json?")) {
      return galleryStatus === 200 ? new Response(JSON.stringify(gallery)) : new Response("{}", { status: galleryStatus });
    }
    if (method === "POST" && path === "/git/blobs") return Response.json({ sha: "blob" + calls.length });
    if (method === "POST" && path === "/git/trees") return Response.json({ sha: "newtree" });
    if (method === "POST" && path === "/git/commits") return Response.json({ sha: "newcommit" });
    if (method === "PATCH" && path === "/git/refs/heads/main") {
      const status = refUpdates.shift() ?? 200;
      if (status === 200) return Response.json({});
      headSha = "head2"; // someone else committed
      return Response.json({ message: "not a fast forward" }, { status });
    }
    throw new Error("unexpected request " + method + " " + path);
  });
  return calls;
}

test("upload creates one commit with original, thumb, view and gallery.json", async t => {
  const calls = mockGitHub(t);
  const r = await worker.fetch(uploadRequest(), env);
  assert.equal(r.status, 200);
  const result = await r.json();
  assert.equal(result.path, "nail/nail55.jpg");
  assert.equal(result.filename, "nail55.jpg");

  assert.equal(calls.filter(c => c.url.endsWith("/git/blobs")).length, 3);
  const tree = calls.find(c => c.url.endsWith("/git/trees")).body;
  assert.equal(tree.base_tree, "tree-of-head1");
  assert.deepEqual(tree.tree.map(e => e.path),
    ["nail/nail55.jpg", "thumbs/nail55.webp", "view/nail55.webp", "gallery.json"]);
  assert.ok(tree.tree.slice(0, 3).every(e => e.sha && !e.content));

  const galleryEntry = tree.tree[3];
  assert.equal(galleryEntry.sha, undefined);
  const gallery = JSON.parse(galleryEntry.content);
  assert.equal(gallery.images.length, 2);
  assert.deepEqual(gallery.images[0], { thumb: "thumbs/nail55.webp", view: "view/nail55.webp", full: "nail/nail55.jpg", w: 480, h: 600 });
  assert.equal(gallery.images[1].full, "nail/nail54.jpg");
  assert.ok(galleryEntry.content.endsWith("\n"));

  const commit = calls.find(c => c.url.endsWith("/git/commits") && c.method === "POST").body;
  assert.deepEqual(commit.parents, ["head1"]);
  assert.equal(commit.tree, "newtree");
  const ref = calls.find(c => c.method === "PATCH").body;
  assert.deepEqual(ref, { sha: "newcommit", force: false });
});

test("JPEG thumbnails (browser without WebP encoding) get a .jpg extension", async t => {
  const calls = mockGitHub(t);
  const r = await worker.fetch(uploadRequest({ thumb: JPEG, view: JPEG }), env);
  assert.equal(r.status, 200);
  const tree = calls.find(c => c.url.endsWith("/git/trees")).body;
  assert.equal(tree.tree[1].path, "thumbs/nail55.jpg");
  assert.equal(tree.tree[2].path, "view/nail55.jpg");
});

test("branch moved: retries from the new head and never forces", async t => {
  const calls = mockGitHub(t, { refUpdates: [422, 200] });
  const r = await worker.fetch(uploadRequest(), env);
  assert.equal(r.status, 200);
  const commits = calls.filter(c => c.url.endsWith("/git/commits") && c.method === "POST");
  assert.deepEqual(commits.map(c => c.body.parents[0]), ["head1", "head2"]);
  assert.ok(calls.filter(c => c.method === "PATCH").every(c => c.body.force === false));
});

test("gives up with 409 after repeated conflicts", async t => {
  mockGitHub(t, { refUpdates: [422, 422, 422, 422, 422] });
  const r = await worker.fetch(uploadRequest(), env);
  assert.equal(r.status, 409);
});

test("missing gallery.json fails closed without writing anything", async t => {
  const calls = mockGitHub(t, { galleryStatus: 404 });
  const r = await worker.fetch(uploadRequest(), env);
  assert.equal(r.status, 502);
  assert.equal(calls.filter(c => c.method !== "GET").length, 0);
});

test("rejects missing or invalid thumbnails", async t => {
  mockGitHub(t);
  let r = await worker.fetch(uploadRequest({ skip: ["thumb"] }), env);
  assert.equal(r.status, 400);
  r = await worker.fetch(uploadRequest({ view: new Uint8Array([1, 2, 3, 4, 5]) }), env);
  assert.equal(r.status, 400);
  r = await worker.fetch(uploadRequest({ w: "0" }), env);
  assert.equal(r.status, 400);
});
