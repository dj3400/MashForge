import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import AdmZip from "adm-zip";
import { startServer } from "../index";

function makeMinecraftPackZip(label = "Chunked Pack"): Buffer {
  const zip = new AdmZip();
  zip.addFile(
    "pack.mcmeta",
    Buffer.from(
      JSON.stringify({
        pack: { pack_format: 34, description: label },
      }),
      "utf8",
    ),
  );
  // Incompressible random bytes so the archive spans multiple 64 KB chunks
  const blob = crypto.randomBytes(180 * 1024);
  zip.addFile("assets/minecraft/textures/block/custom.bin", blob);
  return zip.toBuffer();
}

async function createAuthedProfile(baseUrl: string, name: string, handle: string) {
  const res = await fetch(`${baseUrl}/api/profiles`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, handle }),
  });
  assert.equal(res.status, 201);
  const data = (await res.json()) as { profile: { id: string; handle: string }; sessionToken: string };
  return data;
}

test("chunked upload: init, multi-chunk PUT, complete, commit, and cross-user isolation", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-v155-chunked-"));
  const server = await startServer({ port: 0, host: "127.0.0.1", dataDir: dir, quiet: true });
  try {
    const alice = await createAuthedProfile(server.url, "Alice", "alice_v155");
    const bob = await createAuthedProfile(server.url, "Bob", "bob_v155");
    const zipBuf = makeMinecraftPackZip("Alice Chunked Pack");
    const chunkSize = 64 * 1024;

    const initRes = await fetch(`${server.url}/api/uploads/chunked/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${alice.sessionToken}`,
      },
      body: JSON.stringify({
        fileName: "alice-chunked.zip",
        sizeBytes: zipBuf.length,
        chunkSize,
        gameSlug: "minecraft-java",
      }),
    });
    assert.equal(initRes.status, 201);
    const init = (await initRes.json()) as { uploadId: string; chunkSize: number; totalChunks: number };
    assert.ok(init.totalChunks >= 2, `expected multiple chunks, got ${init.totalChunks}`);

    // Cross-user isolation: Bob cannot write a chunk or complete Alice's upload
    const bobChunk = await fetch(`${server.url}/api/uploads/chunked/${init.uploadId}/chunk?index=0`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${bob.sessionToken}` },
      body: new Uint8Array(zipBuf.subarray(0, init.chunkSize)),
    });
    assert.equal(bobChunk.status, 404);

    // Incomplete upload fails cleanly
    const earlyComplete = await fetch(`${server.url}/api/uploads/chunked/${init.uploadId}/complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${alice.sessionToken}` },
    });
    assert.equal(earlyComplete.status, 400);
    const earlyErr = (await earlyComplete.json()) as { error: { code: string } };
    assert.equal(earlyErr.error.code, "MISSING_CHUNK");

    // Upload all chunks (reverse order to verify order independence)
    for (let i = init.totalChunks - 1; i >= 0; i -= 1) {
      const start = i * init.chunkSize;
      const end = Math.min(zipBuf.length, start + init.chunkSize);
      const putRes = await fetch(`${server.url}/api/uploads/chunked/${init.uploadId}/chunk?index=${i}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          Authorization: `Bearer ${alice.sessionToken}`,
        },
        body: new Uint8Array(zipBuf.subarray(start, end)),
      });
      assert.equal(putRes.status, 200);
    }

    // Complete upload -> returns inspection
    const completeRes = await fetch(`${server.url}/api/uploads/chunked/${init.uploadId}/complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${alice.sessionToken}` },
    });
    assert.equal(completeRes.status, 201);
    const completeData = (await completeRes.json()) as { inspection: { id: string; canImport: boolean; detectedAdapterId: string } };
    assert.equal(completeData.inspection.canImport, true);
    assert.equal(completeData.inspection.detectedAdapterId, "minecraft-resourcepack");

    // Commit -> creates project
    const commitRes = await fetch(`${server.url}/api/uploads/${completeData.inspection.id}/commit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${alice.sessionToken}`,
      },
      body: JSON.stringify({
        gameSlug: "minecraft-java",
        name: "Alice Chunked Pack",
        mode: "new-project",
      }),
    });
    assert.equal(commitRes.status, 201);
    const committed = (await commitRes.json()) as { project: { id: string; name: string } };
    assert.equal(committed.project.name, "Alice Chunked Pack");
  } finally {
    await server.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test("staged upload persists across server restart and can be committed after restart", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-v155-persist-"));
  let server = await startServer({ port: 0, host: "127.0.0.1", dataDir: dir, quiet: true });
  try {
    const user = await createAuthedProfile(server.url, "PersistUser", "persist_v155");
    const zipBuf = makeMinecraftPackZip("Restart Safe Pack");
    const inspectRes = await fetch(`${server.url}/api/uploads/inspect`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        Authorization: `Bearer ${user.sessionToken}`,
        "x-file-name": "restart-safe.zip",
        "x-game-slug": "minecraft-java",
      },
      body: new Uint8Array(zipBuf),
    });
    assert.equal(inspectRes.status, 201);
    const { inspection } = (await inspectRes.json()) as { inspection: { id: string } };

    // Restart server against same dataDir
    await server.close();
    server = await startServer({ port: 0, host: "127.0.0.1", dataDir: dir, quiet: true });

    // Re-authenticate via local-signin (same profile)
    const signInRes = await fetch(`${server.url}/api/auth/local-signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profileId: user.profile.id }),
    });
    assert.equal(signInRes.status, 200);
    const { sessionToken } = (await signInRes.json()) as { sessionToken: string };

    // Staged upload should still be retrievable and committable!
    const getRes = await fetch(`${server.url}/api/uploads/${inspection.id}`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    assert.equal(getRes.status, 200);

    const commitRes = await fetch(`${server.url}/api/uploads/${inspection.id}/commit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({
        gameSlug: "minecraft-java",
        name: "Restart Safe Pack",
        mode: "new-project",
      }),
    });
    assert.equal(commitRes.status, 201);
  } finally {
    await server.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test("chunked upload abort removes partial session and rejects invalid chunk indices", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-v155-abort-"));
  const server = await startServer({ port: 0, host: "127.0.0.1", dataDir: dir, quiet: true });
  try {
    const user = await createAuthedProfile(server.url, "AbortUser", "abort_v155");
    const initRes = await fetch(`${server.url}/api/uploads/chunked/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${user.sessionToken}`,
      },
      body: JSON.stringify({ fileName: "big.zip", sizeBytes: 128 * 1024, chunkSize: 64 * 1024 }),
    });
    assert.equal(initRes.status, 201);
    const init = (await initRes.json()) as { uploadId: string };

    const badIdx = await fetch(`${server.url}/api/uploads/chunked/${init.uploadId}/chunk?index=99`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${user.sessionToken}` },
      body: Buffer.alloc(1024, 1),
    });
    assert.equal(badIdx.status, 400);

    const abortRes = await fetch(`${server.url}/api/uploads/chunked/${init.uploadId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${user.sessionToken}` },
    });
    assert.equal(abortRes.status, 200);

    const afterAbort = await fetch(`${server.url}/api/uploads/chunked/${init.uploadId}/complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${user.sessionToken}` },
    });
    assert.equal(afterAbort.status, 404);
  } finally {
    await server.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
