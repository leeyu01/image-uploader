import test from "node:test";
import assert from "node:assert/strict";
import worker, { nextNumber } from "../src/index.js";
const file = name => ({ name, type: "file" });
test("highest existing number, not file count", () => {
  assert.equal(nextNumber(["nail1.jpg","nail54.jpg","nail9.jpg","nail100.png"].map(file),"nail"),55);
  assert.equal(nextNumber([], "nail"),1);
  assert.equal(nextNumber([file("HAIR12.JPG"),file("nail99.jpg")],"hair"),13);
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
test("upload uses configured repo and next available filename", async t => {
  const calls = [];
  t.mock.method(globalThis,"fetch",async (url,options) => {
    calls.push([String(url),options]);
    if (options.method === "PUT") return new Response("{}",{status:201});
    return Response.json([file("nail54.jpg")]);
  });
  const form = new FormData();
  form.append("image",new Blob([new Uint8Array([255,216,255,224,255,217])],{type:"image/jpeg"}),"original.jpg");
  const r = await worker.fetch(new Request("http://localhost/api/upload",{method:"POST",body:form}),env);
  assert.equal(r.status,200);
  assert.equal((await r.json()).path,"nail/nail55.jpg");
  assert.equal(calls[1][0],"https://api.github.com/repos/owner/repo/contents/nail/nail55.jpg");
  assert.equal(JSON.parse(calls[1][1].body).sha,undefined);
});
