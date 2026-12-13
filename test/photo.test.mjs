import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { Readable } from "node:stream";
import {
  parseTaskUploads,
  readUploadedAttachment,
  readUploadedPhoto,
  sendTaskPhoto,
  parseTaskUploads,
  readUploadedAttachment,
  readUploadedPhoto,
  sendTaskPhoto,
} from "../dist/middlewares/upload_middleware.js";

function response() {
  return {
    headers: {},
    set(headers) {
      Object.assign(this.headers, headers);
    },
    sendStatus(status) {
      this.statusCode = status;
    },
    send(bytes) {
      this.body = bytes;
    },
  };
}

const icon = await readFile(
  new URL("../public/images/project-ku-icon.png", import.meta.url),
);

async function upload(data) {
  const encoded = new Response(data);
  const body = Buffer.from(await encoded.arrayBuffer());
  const req = Readable.from([body]);
  req.headers = {
    "content-length": String(body.length),
    "content-type": encoded.headers.get("content-type"),
  };

  await new Promise((resolve, reject) =>
    parseTaskUploads(req, {}, (err) => (err ? reject(err) : resolve())),
  );
    parseTaskUploads(req, {}, (err) => (err ? reject(err) : resolve())),
  );

  return req.files;
}

describe("Task uploads", () => {
  it(
    "receives one screenshot and one attachment with its original name",
    async () => {
      const data = new FormData();
      data.set("photo", new Blob([icon]), "photo.png");
      data.set("attachment", new Blob(["작업 결과"]), "작업 결과.txt");
      const files = await upload(data);

      assert.deepEqual(files.photo[0].buffer, icon);
      assert.equal(files.photo[0].path, undefined);
      assert.deepEqual(readUploadedAttachment(files.attachment[0]), {
        filename: "작업 결과.txt",
        data: Buffer.from("작업 결과"),
      });
    },
  );

  it("limits each file to 5 MiB and each field to one file", async () => {
    const maxSize = 5 * 1024 * 1024;
    const both = new FormData();
    const full = new Blob([Buffer.alloc(maxSize)]);
    both.set("photo", full, "full.png");
    both.set("attachment", full, "full.bin");
    const files = await upload(both);

    assert.equal(files.photo[0].size, maxSize);
    assert.equal(files.attachment[0].size, maxSize);

    for (const field of ["photo", "attachment"]) {
      const data = new FormData();
      data.set(field, new Blob([Buffer.alloc(maxSize + 1)]), "large");
      await assert.rejects(upload(data), { status: 413 });
      data.set(field, new Blob([icon]), "first");
      data.append(field, new Blob([icon]), "second");
      await assert.rejects(upload(data), { status: 400 });
    }

    const unexpected = new FormData();
    unexpected.set("extra", new Blob([icon]), "extra");
    await assert.rejects(upload(unexpected), { status: 400 });
  });

  it("keeps only the attachment basename and rejects empty attachments", () => {
    const file = {
      originalname: "C:\\docs\\결과.txt",
      buffer: Buffer.from("done"),
    };

    assert.equal(readUploadedAttachment(file).filename, "결과.txt");
    assert.throws(
      () =>
        readUploadedAttachment({
          ...file,
          buffer: Buffer.alloc(0),
        }),
      { status: 400 },
    );

    assert.throws(
      () =>
        readUploadedAttachment({
          ...file,
          originalname: "a\rb",
        }),
      { status: 400 },
    );
  });

  it("reports incomplete multipart forms as invalid input", async () => {
    const req = Readable.from([Buffer.from("photo")]);
    req.headers = {
      "content-length": "5",
      "content-type": "multipart/form-data",
    };

    await assert.rejects(
      new Promise((resolve, reject) =>
        parseTaskUploads(req, {}, (err) => (err ? reject(err) : resolve())),
      ),
      { status: 400 },
    );
  });

  it("uses the image bytes for its media type and rejects text", () => {
    const photo = readUploadedPhoto({
      buffer: icon,
      mimetype: "text/plain",
    });

    assert.equal(photo.contentType, "image/png");
    assert.equal(photo.data, icon);
    assert.throws(
      () =>
        readUploadedPhoto({
          buffer: Buffer.from("grocery list"),
          mimetype: "image/png",
        }),
      { status: 400 },
    );
    assert.throws(
      () =>
        readUploadedPhoto({
          buffer: Buffer.from("grocery list"),
          mimetype: "image/png",
        }),
      { status: 400 },
    );
  });

  it(
    "serves an embedded image with a fixed media type and private cache",
    () => {
      const res = response();
      sendTaskPhoto(res, {
        data: icon,
        contentType: "text/plain",
      });

      assert.deepEqual(res.body, icon);
      assert.equal(res.headers["Content-Type"], "image/png");
      assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
      assert.match(res.headers["Cache-Control"], /no-store/);
    },
  );

  it("returns 404 for missing or invalid stored screenshot bytes", () => {
    for (const photo of [
      undefined,
      { contentType: "image/png" },
      { data: Buffer.alloc(0) },
      {
        data: Buffer.from("meeting notes"),
        contentType: "image/png",
      },
    ]) {
      const res = response();
      sendTaskPhoto(res, photo);
      assert.equal(res.statusCode, 404);
    }
  });
});
