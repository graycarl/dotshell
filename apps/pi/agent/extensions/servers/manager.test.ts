// Run from the repo root: node --test apps/pi/agent/extensions/servers/manager.test.ts
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { ServerManager, type ListOptions, type ServerRecord } from "./manager.ts";

function project(t: TestContext) {
  const scratch = resolve(".pi");
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, "servers-test-"));
  const open = (sessionId: string) => {
    const manager = new ServerManager();
    manager.init(root, sessionId);
    return manager;
  };
  t.after(async () => {
    try {
      const cleanup = open("cleanup");
      await Promise.all(cleanup.list({ scope: "project" }).map(({ name }) => cleanup.stop(name)));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  return { open, registry: join(root, ".pi", "servers", "registry.json") };
}

function names(manager: ServerManager, options?: ListOptions) {
  return manager.list(options).map(({ name }) => name).sort();
}

const command = "exec sleep 60";

test("default list shows only running servers from this session", async (t) => {
  const { open } = project(t);
  const a = open("session-a");
  const b = open("session-b");
  a.start("dev", command);
  a.start("build", command);
  await a.stop("build");
  // A manager opened earlier can discover a server started later in another session.
  b.start("watch", command);

  assert.deepEqual(names(a), ["dev"]);
  assert.deepEqual(names(b), ["watch"]);
  assert.deepEqual(names(a, { includeExited: true }), ["build", "dev"]);
  assert.deepEqual(names(a, { scope: "project" }), ["dev", "watch"]);
  assert.deepEqual(names(a, { scope: "project", includeExited: true }), ["build", "dev", "watch"]);
  assert.match(a.tailLog("build").text, /pi servers: exit/);
  assert.match(a.tailLog("watch").text, /pi servers: start/);
});

test("reopening a session keeps ownership but does not take legacy or foreign servers", async (t) => {
  const { open, registry } = project(t);
  const a = open("session-a");
  const b = open("session-b");
  const dev = a.start("dev", command);
  const watch = b.start("watch", command);
  const legacy = b.start("legacy", command);
  const disk = JSON.parse(readFileSync(registry, "utf8")) as { servers: Record<string, ServerRecord> };
  delete disk.servers.legacy!.sessionId;
  writeFileSync(registry, JSON.stringify(disk));

  const resumed = open("session-a");
  assert.deepEqual(resumed.list().map(({ name, pid, interactive }) => ({ name, pid, interactive })), [
    { name: "dev", pid: dev.pid, interactive: false },
  ]);
  assert.deepEqual(names(open("new-session")), []);
  assert.deepEqual(await resumed.stopSessionServers(["dev", "watch", "legacy"]), ["dev"]);
  assert.deepEqual(names(resumed), []);
  assert.deepEqual(names(resumed, { scope: "project" }), ["legacy", "watch"]);
  assert.doesNotThrow(() => process.kill(watch.pid, 0));
  assert.doesNotThrow(() => process.kill(legacy.pid, 0));
});

test("quit cleanup skips a name replaced by another session while the prompt was open", async (t) => {
  const { open } = project(t);
  const a = open("session-a");
  const b = open("session-b");
  a.start("dev", command);
  const selected = names(a);
  const replacement = await b.restart("dev");

  assert.deepEqual(await a.stopSessionServers(selected), []);
  assert.deepEqual(names(a), []);
  assert.equal(b.list()[0]?.pid, replacement.pid);
});
