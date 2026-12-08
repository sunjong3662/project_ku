import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { Readable, Writable } from "node:stream";
import { parseTaskPhoto, readUploadedPhoto, sendTaskPhoto }
  from "../dist/middlewares/upload_middleware.js";

function response(method = "GET") {
  const chunks = [];
  const res = new Writable({
    write(chunk, encoding, done) { chunks.push(chunk); done(); },
  });
  res.req = { method };
  res.headers = {};
  res.set = (key, value) => Object.assign(res.headers,
    typeof key === "string" ? { [key]: value } : key);
  res.sendStatus = (status) => { res.statusCode = status; res.end(); };
  res.send = (bytes) => res.end(bytes);
  res.bytes = () => Buffer.concat(chunks);
  return res;
}

const icon = await readFile(new URL("../public/images/project-ku-icon.png",
  import.meta.url));

describe("Task photos", () => {
  it("bounds uploaded photos and keeps an accepted upload in memory", async () => {
    async function upload(bytes) {
      const data = new FormData();
      data.set("photo", new Blob([bytes], { type: "image/png" }), "photo.png");
      const encoded = new Response(data);
      const body = Buffer.from(await encoded.arrayBuffer());
      const req = Readable.from([body]);
      req.headers = {
        "content-length": String(body.length),
        "content-type": encoded.headers.get("content-type"),
      };
      await new Promise((resolve, reject) =>
        parseTaskPhoto(req, {}, err => err ? reject(err) : resolve()));
      return req.file;
    }
    const file = await upload(icon);
    assert.deepEqual(file.buffer, icon);
    assert.equal(file.path, undefined);
    await assert.rejects(upload(Buffer.alloc(5 * 1024 * 1024 + 1)),
      { status: 413 });
  });

  it("reports incomplete multipart forms as invalid input", async () => {
    const req = Readable.from([Buffer.from("photo")]);
    req.headers = { "content-length": "5", "content-type": "multipart/form-data" };
    await assert.rejects(new Promise((resolve, reject) =>
      parseTaskPhoto(req, {}, err => err ? reject(err) : resolve())),
    { status: 400 });
  });

  it("uses the image bytes for its media type and rejects text", () => {
    const photo = readUploadedPhoto({ buffer: icon, mimetype: "text/plain" });
    assert.equal(photo.contentType, "image/png");
    assert.equal(photo.data, icon);
    assert.throws(() => readUploadedPhoto({
      buffer: Buffer.from("grocery list"), mimetype: "image/png",
    }), { status: 400 });
  });

  it("serves an embedded image with a fixed media type and private cache", async () => {
    const res = response();
    await sendTaskPhoto(res, { data: icon, contentType: "text/plain" });
    assert.deepEqual(res.bytes(), icon);
    assert.equal(res.headers["Content-Type"], "image/png");
    assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
    assert.match(res.headers["Cache-Control"], /no-store/);
  });

  it("reads existing attachments with generated filenames and checks their bytes", async () => {
    const dir = new URL("../public/uploads/", import.meta.url);
    const name = randomBytes(5).toString("hex") + ".jpg";
    const path = new URL(name, dir);
    await mkdir(dir, { recursive: true });
    await writeFile(path, icon, { flag: "wx" });
    try {
      const res = response();
      await sendTaskPhoto(res, undefined, "/uploads/" + name);
      assert.equal(res.headers["Content-Type"], "image/png");
      assert.deepEqual(res.bytes(), icon);

      await writeFile(path, "meeting notes");
      const nonImage = response();
      await sendTaskPhoto(nonImage, undefined, "/uploads/" + name);
      assert.equal(nonImage.statusCode, 404);
    } finally {
      await unlink(path);
    }
  });

  it("handles missing attachments and unrelated asset paths", async () => {
    for (const url of [undefined, "/uploads/undefined", "/images/project-ku-icon.png"]) {
      const res = response();
      await sendTaskPhoto(res, undefined, url);
      assert.equal(res.statusCode, 404);
    }
  });
});
