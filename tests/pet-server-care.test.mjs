// tests/pet-server-care.test.mjs
// Contract for the page server care API (Task 5): /api/state gains
// care/expedition/collection/daily/frame/frames, /api/command gains the
// pet-* whitelist with strict 400s, static files stay inside page/, and
// close() is idempotent and actually refuses new connections.
//
// All requests go through node:http directly to 127.0.0.1: the shell has
// HTTP_PROXY set with an empty NO_PROXY, so Bun's fetch would be answered
// by the proxy (502) and can neither prove the server is up nor down.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Database } from "bun:sqlite";

import { createPetAdapter, DIGIMON_DATA, stageThresholds } from "../lib/pet.adapter.mjs";
import { createPetServer } from "../lib/pet.server.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

let failures = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}`);
    console.error(error);
  }
}

const tempPaths = [];
function freshDbPath() {
  const filePath = join(tmpdir(), `pet-server-care-test-${randomUUID()}.db`);
  tempPaths.push(filePath);
  return filePath;
}
function cleanup() {
  for (const filePath of tempPaths) {
    for (const suffix of ["", "-shm", "-wal"]) {
      try {
        rmSync(filePath + suffix, { force: true });
      } catch {
        // best effort cleanup
      }
    }
  }
}
process.on("exit", cleanup);

let authToken = "";

// node:http request that never touches HTTP_PROXY.
function httpJson(port, path, { method = "GET", body, headers = {} } = {}) {
  const tokenHeaders = path.startsWith("/api/") && path !== "/api/ping" ? { "x-magpie-pet-token": authToken } : {};
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        timeout: 5000,
        headers: body === undefined ? { ...tokenHeaders, ...headers } : { "content-type": "application/json", ...tokenHeaders, ...headers },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // leave json null for non-JSON bodies
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("request timeout")));
    req.on("error", reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

function withRawDb(databasePath, fn) {
  const db = new Database(databasePath);
  db.run("PRAGMA busy_timeout = 5000");
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------- group A --
// server over a fresh db with one spawned partner
const dbA = freshDbPath();
const adapterA = createPetAdapter({ databasePath: dbA, notifyGate: () => false });
await adapterA.runCommand("digital-pet-spawn");
const serverA = createPetServer({ adapter: adapterA, port: 0, notifyGate: () => false });
assert.equal(await serverA.start(), true);
authToken = serverA.apiToken;

await test("local service is loopback-only and token-guarded", async () => {
  const state = await httpJson(serverA.port, "/api/state");
  assert.equal(state.status, 200);
  assert.notEqual(state.headers["access-control-allow-origin"], "*");

  const evil = await httpJson(serverA.port, "/api/state", {
    headers: { origin: "https://evil.example" },
  });
  assert.equal(evil.status, 403);

  const noToken = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-rename", args: "pwned" },
    headers: { "x-magpie-pet-token": "" },
  });
  assert.equal(noToken.status, 403);

  const preflight = await httpJson(serverA.port, "/api/command", {
    method: "OPTIONS",
    headers: {
      origin: "null",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type, x-magpie-pet-token",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers["access-control-allow-origin"], "null");
  assert.match(preflight.headers["access-control-allow-methods"], /POST/);
  assert.match(preflight.headers["access-control-allow-headers"], /x-magpie-pet-token/i);
});

// The dashboard HTML carries window.PET_TOKEN. A sandboxed iframe on any site
// can reach 127.0.0.1 with Host: 127.0.0.1:<port> and Origin: null, so if the
// HTML answer carried access-control-allow-origin, that page could read the
// token and drive every /api/* route. app.html and "/" must answer with no CORS
// headers at all; ordinary page assets keep them.
await test("dashboard HTML never carries CORS headers, even to Origin: null", async () => {
  for (const path of ["/", "/app.html"]) {
    const res = await httpJson(serverA.port, path, { headers: { origin: "null" } });
    assert.equal(res.status, 200);
    assert.equal(res.headers["access-control-allow-origin"], undefined, `${path} must not send ACAO`);
    assert.equal(res.headers["access-control-allow-methods"], undefined, `${path} must not send ACAM`);
    assert.match(res.text, /window\.PET_TOKEN=/, `${path} must still be the token-bearing dashboard`);
  }
  const asset = await httpJson(serverA.port, "/app.js", { headers: { origin: "null" } });
  assert.equal(asset.status, 200);
  assert.equal(asset.headers["access-control-allow-origin"], "null");
});

await test("state exposes default care snapshot, collection and frames after spawn", async () => {
  const res = await httpJson(serverA.port, "/api/state");
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /application\/json/);
  const state = res.json;
  assert.equal(state.ok, true);
  assert.equal(typeof state.partner.id, "string");

  const care = state.care;
  assert.equal(care.state.partnerId, state.partner.id);
  // a few milliseconds of natural decay may pass between spawn and this read
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.1, `${actual} !~ ${expected}`);
  near(care.state.satiety, 72);
  near(care.state.mood, 70);
  near(care.state.energy, 80);
  near(care.state.hygiene, 75);
  near(care.state.bond, 0);
  assert.equal(typeof care.summary.moodLabel, "string");

  assert.equal(state.expedition, null);
  assert.equal(typeof state.daily.date, "string");
  assert.equal(state.daily.goals.length, 3);

  assert.equal(state.collection.fragments, 0);
  // 新存档自带「阳光村落」
  assert.deepEqual(state.collection.unlocked, ["village"]);
  assert.equal(state.collection.equippedTheme, "village");

  // 帧目录已从上游 TUI 包恢复：当前物种应带一组具名像素帧
  assert.equal(typeof state.frame?.content, "string");
  assert.ok(state.frame.content.split("\n").length > 4, "expected multi-row pixel art");
  assert.ok(Object.keys(state.frames || {}).length >= 2, "expected several named frames");
  assert.equal(state.petName, null);
  assert.equal(Array.isArray(state.dex), true);
  assert.equal(state.dex.length, DIGIMON_DATA.length);
  // 手上这颗蛋也算背包里的一件（否则背包里空着，看不见自己有的蛋）
  assert.equal(state.dex.filter((d) => d.unlocked).length, 1);
  assert.equal(state.dex.find((d) => d.id === "0-001").current, true);
  assert.equal(state.dex.find((d) => d.id === "0-001").unlocked, true);
});

await test("bag only holds the forms you currently own; history stays locked", async () => {
  let partnerId = null;
  withRawDb(dbA, (db) => {
    partnerId = db.query("SELECT partner_id FROM partners WHERE retired_at IS NULL LIMIT 1").get().partner_id;
    db.run(
      `INSERT INTO partner_events (event_id, partner_id, kind, current_node_id, gauge, is_terminal, token_delta, receipt_key, created_at)
       VALUES (?, ?, 'evolved', '2-001', 0, 0, NULL, NULL, ?)`,
      ["dex-lineage-test", partnerId, new Date().toISOString()],
    );
  });

  const state = await httpJson(serverA.port, "/api/state");
  assert.equal(state.status, 200);
  // 只出现在进化史里的形态不算背包，但可以展示
  const history = state.json.dex.find((d) => d.id === "2-001");
  assert.equal(history.unlocked, false);
  assert.equal(history.viewable, true);
  // 手上这颗蛋也算背包里的一件，并且带持有数量
  const unlocked = state.json.dex.filter((d) => d.unlocked).map((d) => d.id);
  assert.deepEqual(unlocked, ["0-001"]);
  const eggRow = state.json.dex.find((d) => d.id === "0-001");
  assert.equal(typeof eggRow.owned, "number");
  assert.equal(eggRow.owned >= 1, true);
  assert.equal(state.json.partner.id, partnerId);
  assert.equal(state.json.partners.length, 1);
});

await test("rename stores a per-partner display name", async () => {
  const renamed = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-rename", args: "小豆子" },
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.state.petName, "小豆子");
  assert.equal(renamed.json.state.care.petName, "小豆子");

  const invalid = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-rename", args: " ".repeat(30) },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.reason, "invalid-name");
});

await test("care commands mutate state, return {text,toasts,state} and respect cooldowns", async () => {
  const fed = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-feed-snack" },
  });
  assert.equal(fed.status, 200);
  assert.match(fed.headers["content-type"], /application\/json/);
  assert.ok(fed.json.text.length > 0);
  assert.ok(Array.isArray(fed.json.toasts));
  // 72 + 10, minus a few milliseconds of decay before the snapshot
  assert.ok(fed.json.state.care.state.satiety > 81.9 && fed.json.state.care.state.satiety <= 82);

  for (let i = 0; i < 3; i += 1) {
    const more = await httpJson(serverA.port, "/api/command", {
      method: "POST",
      body: { name: "pet-feed-snack" },
    });
    assert.equal(more.status, 200);
  }
  const again = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-feed-snack" },
  });
  assert.equal(again.status, 400);
  assert.equal(again.json.reason, "cooldown");
  assert.equal(typeof again.json.error, "string");

  const pet = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-pet-egg" },
  });
  assert.equal(pet.status, 200);
  assert.equal(pet.json.state.care.state.bond, 6);

  const unknown = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "rm -rf" },
  });
  assert.equal(unknown.status, 400);
  assert.equal(typeof unknown.json.error, "string");
  assert.equal(typeof unknown.json.reason, "string");
});

await test("reset care uses costs two fragments, clears cooldowns, and refuses empty or unpaid resets", async () => {
  withRawDb(dbA, (db) => {
    db.run(
      "INSERT INTO magpie_pet_inventory (item_id, kind, quantity, equipped) VALUES ('fragments', 'currency', 2, 0) ON CONFLICT(item_id) DO UPDATE SET quantity = 2",
    );
  });
  const reset = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-reset-care-uses" },
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.json.state.collection.fragments, 0);
  assert.equal(reset.json.state.care.state.cooldowns.snack, 0);
  assert.deepEqual(reset.json.state.care.state.burstUses, { snack: 0, play: 0 });

  const noop = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-reset-care-uses" },
  });
  assert.equal(noop.status, 400);
  assert.equal(noop.json.reason, "nothing-to-reset");

  const oneSnack = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-feed-snack" },
  });
  assert.equal(oneSnack.status, 200);
  const poor = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-reset-care-uses" },
  });
  assert.equal(poor.status, 400);
  assert.equal(poor.json.reason, "insufficient-fragments");
  const after = await httpJson(serverA.port, "/api/state");
  assert.equal(after.json.collection.fragments, 0);
  assert.equal(after.json.care.state.burstUses.snack, 1);
});

await test("pet-pet-egg is rejected with HTTP 400 once the partner leaves the egg stage", async () => {
  withRawDb(dbA, (db) => {
    db.run("UPDATE partners SET current_node_id = '1-001' WHERE retired_at IS NULL");
    // clear the cooldown from the earlier pet so the stage rule is what fires
    db.run("UPDATE magpie_pet_care_state SET cooldown_pet_egg = 0");
  });
  const res = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-pet-egg" },
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.reason, "wrong-stage");
  withRawDb(dbA, (db) => {
    db.run("UPDATE partners SET current_node_id = '0-001' WHERE retired_at IS NULL");
  });
});

await test("相克试炼: a wrong attribute costs half the bar, the next attempt always wins", async () => {
  // 3-001 Agumon 的属性是 vaccine；能克制它的只有 data
  const seedBattle = () => {
    withRawDb(dbA, (db) => {
      db.run("UPDATE partners SET current_node_id = '1-001', gauge = 10000000, battle_opponent_node_id = '3-001' WHERE retired_at IS NULL");
      db.run(
        "INSERT INTO partner_combat_progress (partner_id, node_id, victories, battle_id) VALUES ((SELECT partner_id FROM partners WHERE retired_at IS NULL LIMIT 1), '1-001', 2, 'test-battle-id') ON CONFLICT(partner_id) DO UPDATE SET node_id = '1-001', victories = 2, battle_id = 'test-battle-id'",
      );
    });
  };
  const losses = () =>
    withRawDb(dbA, (db) => {
      try {
        return db.query("SELECT losses FROM magpie_pet_battle_retries").get()?.losses ?? 0;
      } catch {
        return 0;
      }
    });

  // 没选属性 → 400
  seedBattle();
  const noPick = await httpJson(serverA.port, "/api/command", { method: "POST", body: { name: "pet-battle" } });
  assert.equal(noPick.status, 400);
  assert.equal(noPick.json.reason, "attribute-required");

  // 选了不克制的 vaccine → 败北，gauge 减半，记一次连败
  const lost = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-battle", args: "vaccine" },
  });
  assert.equal(lost.status, 200);
  assert.match(lost.json.text, /试炼失败/);
  assert.match(lost.json.text, /下一场必胜/);
  assert.equal(lost.json.state.partner.battle, null);
  assert.equal(lost.json.state.partner.gauge, 5000000, "loss must halve the gauge, not wipe it");
  assert.equal(losses(), 1);

  // 第二次：同样选错也必胜（连败规则保留）
  seedBattle();
  const rematch = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-battle", args: "vaccine" },
  });
  assert.equal(rematch.status, 200);
  assert.match(rematch.json.text, /相克成功/);
  assert.equal(rematch.json.state.partner.battle, null);
  assert.equal(rematch.json.state.partner.gauge, 0);
  assert.equal(losses(), 0, "win must clear the loss streak");

  // 选对了（data 克 vaccine）→ 直接成功
  seedBattle();
  const right = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-battle", args: "data" },
  });
  assert.equal(right.status, 200);
  assert.match(right.json.text, /相克成功/);
  assert.equal(right.json.state.partner.battle, null);

  const idle = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-battle", args: "data" },
  });
  assert.equal(idle.status, 400);
  assert.equal(idle.json.reason, "no-pending-battle");
});

await test("pet-display only changes display, never pins; unpin clears both", async () => {
  // 塞一只退役伙伴让图鉴里有第二只可展示
  withRawDb(dbA, (db) => {
    db.run(
      "INSERT INTO partners (partner_id, generation, current_node_id, gauge, is_terminal, created_at, retired_at) VALUES ('partner-display-test', 99, '1-001', 0, 0, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
    );
  });
  try {

  const show = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-display", args: "1-001" },
  });
  assert.equal(show.status, 200);
  assert.equal(show.json.state.displaying, "1-001");
  assert.equal(show.json.state.pinned, null, "display switch must never set the pin");
  assert.equal(show.json.state.partner.node.id, "1-001");

  const back = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-display", args: "1-001" },
  });
  assert.equal(back.status, 200);
  assert.equal(back.json.state.displaying, null, "clicking the shown one again returns to the real partner");

  const locked = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-display", args: "7-001" },
  });
  assert.equal(locked.status, 400);
  assert.equal(locked.json.reason, "not-unlocked");

  // 钉住 + 展示叠加时，取消钉住两个一起清
  await httpJson(serverA.port, "/api/command", { method: "POST", body: { name: "pet-display", args: "1-001" } });
  withRawDb(dbA, (db) => {
    db.run("UPDATE vpet_control_state SET cheat_node_id = '1-001' WHERE control_id = 1");
  });
  const unpin = await httpJson(serverA.port, "/api/command", { method: "POST", body: { name: "pet-unpin" } });
  assert.equal(unpin.status, 200);
  assert.equal(unpin.json.state.pinned, null);
  assert.equal(unpin.json.state.displaying, null);

  } finally {
    withRawDb(dbA, (db) => {
      db.run("DELETE FROM partners WHERE partner_id = 'partner-display-test'");
      db.run("UPDATE vpet_control_state SET cheat_node_id = NULL WHERE control_id = 1");
      db.run("CREATE TABLE IF NOT EXISTS magpie_pet_display_state (control_id INTEGER PRIMARY KEY CHECK (control_id = 1), node_id TEXT)");
      db.run("DELETE FROM magpie_pet_display_state");
    });
  }
});

await test("panel follows the displayed partner: its own generation, gauge and stage bar", async () => {
  withRawDb(dbA, (db) => {
    db.run(
      `INSERT INTO partners (partner_id, generation, current_node_id, gauge, is_terminal, created_at, retired_at)
       VALUES ('partner-view-test', 7, '2-001', 1234567, 0, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
    );
    // 出战那只挪到别的节点，确保「展示覆盖」和它在役形态不是同一个
    db.run("UPDATE partners SET current_node_id = '0-001', gauge = 0 WHERE retired_at IS NULL");
    db.run("CREATE TABLE IF NOT EXISTS magpie_pet_display_state (control_id INTEGER PRIMARY KEY CHECK (control_id = 1), node_id TEXT)");
    db.run(
      "INSERT INTO magpie_pet_display_state (control_id, node_id) VALUES (1, '2-001') ON CONFLICT(control_id) DO UPDATE SET node_id = excluded.node_id",
    );
  });
  try {
    const shown = await httpJson(serverA.port, "/api/state");
    const p = shown.json.partner;
    assert.equal(p.node.id, "2-001", "display override shows the other species");
    assert.equal(p.displayingOther, true);
    // 面板跟着展示的那只：gen / gauge / 槽 都是它自己的
    assert.equal(p.generation, 7);
    assert.equal(p.gauge, 1234567);
    assert.equal(p.threshold, stageThresholds()[2]);
    assert.equal(p.stageName, "baby II");
    assert.equal(p.growing, false, "展示中的那只不是出战伙伴");
    // 出战那只的数字仍然单独给出来
    assert.equal(p.engineGauge >= 0, true);
    assert.equal(typeof p.engineGeneration, "number");
  } finally {
    withRawDb(dbA, (db) => {
      db.run("DELETE FROM magpie_pet_display_state");
      db.run("DELETE FROM partners WHERE partner_id = 'partner-view-test'");
    });
  }
});

await test("dev unlock_all flag unlocks the whole dex and the display switch", async () => {
  const before = await httpJson(serverA.port, "/api/state");
  const lockedBefore = before.json.dex.filter((d) => !d.unlocked).length;
  assert.ok(lockedBefore > 600, "fixture should start nearly all locked");

  withRawDb(dbA, (db) => {
    db.run("CREATE TABLE IF NOT EXISTS magpie_pet_dev_mode (control_id INTEGER PRIMARY KEY CHECK (control_id = 1), unlock_all INTEGER NOT NULL DEFAULT 0)");
    db.run("INSERT INTO magpie_pet_dev_mode (control_id, unlock_all) VALUES (1, 1)");
  });
  try {
    const unlocked = await httpJson(serverA.port, "/api/state");
    assert.equal(unlocked.json.unlockAll, true);
    assert.equal(unlocked.json.dex.filter((d) => !d.unlocked).length, 0, "every dex entry must be unlocked");

    const show = await httpJson(serverA.port, "/api/command", {
      method: "POST",
      body: { name: "pet-display", args: "7-001" },
    });
    assert.equal(show.status, 200, "dev mode must allow displaying any species");
    assert.equal(show.json.state.displaying, "7-001");
    await httpJson(serverA.port, "/api/command", { method: "POST", body: { name: "pet-display", args: "7-001" } });
  } finally {
    withRawDb(dbA, (db) => {
      db.run("DELETE FROM magpie_pet_dev_mode");
      db.run("CREATE TABLE IF NOT EXISTS magpie_pet_display_state (control_id INTEGER PRIMARY KEY CHECK (control_id = 1), node_id TEXT)");
      db.run("DELETE FROM magpie_pet_display_state");
    });
  }
});

await test("expedition commands validate kind, single active expedition and double claims", async () => {
  const badKind = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-expedition-start", args: "moon" },
  });
  assert.equal(badKind.status, 400);
  assert.equal(badKind.json.reason, "unknown-expedition");

  const start = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-expedition-start", args: "patrol" },
  });
  assert.equal(start.status, 200);
  const expedition = start.json.state.expedition;
  assert.equal(expedition.kind, "patrol");
  assert.equal(expedition.status, "running");

  const second = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-expedition-start", args: "field" },
  });
  assert.equal(second.status, 400);
  assert.equal(second.json.reason, "expedition-active");

  const wrongId = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-expedition-claim", args: "exp-does-not-exist" },
  });
  assert.equal(wrongId.status, 400);
  assert.equal(wrongId.json.reason, "no-expedition");

  const early = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-expedition-claim", args: expedition.expeditionId },
  });
  assert.equal(early.status, 400);
  assert.equal(early.json.reason, "not-finished");

  withRawDb(dbA, (db) => {
    db.query("UPDATE magpie_pet_expeditions SET ends_at = 0 WHERE expedition_id = ?").run(expedition.expeditionId);
  });
  const claim = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-expedition-claim", args: expedition.expeditionId },
  });
  assert.equal(claim.status, 200);
  assert.equal(claim.json.state.expedition, null);
  assert.ok(claim.json.state.collection.fragments >= 3);
  assert.ok(claim.json.reward?.zone?.name, "claim must return Digital World zone info");
  assert.ok(claim.json.state.expeditionForecast?.zones?.patrol?.threatAttribute, "state must include daily expeditionForecast");
  assert.equal(claim.json.state.expeditionLogs.length >= 1, true, "state must record expeditionLogs");

  const duplicate = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-expedition-claim", args: expedition.expeditionId },
  });
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.json.reason, "already-claimed");
});

await test("decoration equip validates the id and the fragment balance", async () => {
  const badId = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-decoration-equip", args: "rainbow" },
  });
  assert.equal(badId.status, 400);
  assert.equal(badId.json.reason, "unknown-decoration");

  // patrol claim + daily goal rewards are still below night (50)
  const poor = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-decoration-equip", args: "night" },
  });
  assert.equal(poor.status, 400);
  assert.equal(poor.json.reason, "insufficient-fragments");

  withRawDb(dbA, (db) => {
    db.run(
      "INSERT INTO magpie_pet_inventory (item_id, kind, quantity, equipped) VALUES ('fragments', 'currency', 100, 0) ON CONFLICT(item_id) DO UPDATE SET quantity = quantity + 100",
    );
  });
  const equip = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-decoration-equip", args: "meadow" },
  });
  assert.equal(equip.status, 200);
  assert.equal(equip.json.state.collection.equippedTheme, "meadow");
  assert.ok(equip.json.state.collection.unlocked.includes("meadow"));
});

await test("unknown pet-expedition-* commands are rejected as unknown-command without side effects", async () => {
  // regression: the care whitelist used startsWith("pet-expedition-"), so any
  // pet-expedition-* name fell through to the decoration-equip branch and
  // spent fragments. Unknown names must be rejected before any mutation.
  const before = await httpJson(serverA.port, "/api/state");
  assert.equal(before.status, 200);
  const fragmentsBefore = before.json.collection.fragments;
  const themeBefore = before.json.collection.equippedTheme;

  for (const name of ["pet-expedition-nonsense", "pet-expedition-claimm"]) {
    const res = await httpJson(serverA.port, "/api/command", {
      method: "POST",
      body: { name, args: "meadow" },
    });
    assert.equal(res.status, 400, `${name} must be rejected`);
    assert.equal(res.json.reason, "unknown-command", `${name} reason`);
  }

  const after = await httpJson(serverA.port, "/api/state");
  assert.equal(after.status, 200);
  assert.equal(after.json.collection.fragments, fragmentsBefore);
  assert.equal(after.json.collection.equippedTheme, themeBefore);
});

await test("engine set is a display cheat, not the 出战 lock; unbinding returns to the default partner", async () => {
  const set = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "digital-pet-set", args: "1-001" },
  });
  assert.equal(set.status, 200);
  assert.ok(set.json.state.partner);
  // 引擎的 cheat 位只换展示，不参与「出战锁定」
  assert.equal(set.json.state.pinned, null, "engine cheat must not read as the 出战 lock");
  assert.equal(set.json.state.partner.node.id, "1-001");
  assert.equal(set.json.state.partner.engineNode.id, "0-001");
  assert.ok(set.json.state.care);

  const badSet = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "digital-pet-set", args: "DROP TABLE" },
  });
  assert.equal(badSet.status, 400);
  assert.equal(typeof badSet.json.reason, "string");

  const unpin = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "pet-unpin" },
  });
  assert.equal(unpin.status, 200);
  assert.equal(unpin.json.state.pinned, null);
  assert.equal(unpin.json.state.partner.node.id, "0-001");
});

await test("pet-poll-now triggers one manual poll and reports how many rows landed", async () => {
  let calls = 0;
  const pollServer = createPetServer({
    adapter: adapterA,
    port: 0,
    notifyGate: () => false,
    pollNow: async () => {
      calls += 1;
      return 2;
    },
  });
  assert.equal(await pollServer.start(), true);
  try {
    const res = await new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port: pollServer.port, path: "/api/command", method: "POST", headers: { "content-type": "text/plain", "x-magpie-pet-token": pollServer.apiToken } },
        (r) => {
          let text = "";
          r.on("data", (c) => (text += c));
          r.on("end", () => resolve({ status: r.statusCode, json: JSON.parse(text) }));
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ name: "pet-poll-now" }));
    });
    assert.equal(res.status, 200);
    assert.equal(calls, 1, "one click = exactly one poll");
    assert.ok(res.json.text.includes("2"), "reports how many rows were fed");
  } finally {
    await pollServer.close();
  }
});

await test("pin chooses which partner grows; unpin falls back to the first partner", async () => {
  withRawDb(dbA, (db) => {
    db.run(
      `INSERT INTO partners (partner_id, generation, current_node_id, gauge, is_terminal, created_at, retired_at)
       VALUES ('partner-pin-test', 50, '1-003', 12345, 0, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
    );
    db.run("CREATE TABLE IF NOT EXISTS magpie_pet_pin (control_id INTEGER PRIMARY KEY CHECK (control_id = 1), partner_id TEXT NOT NULL, node_id TEXT NOT NULL)");
    db.run("DELETE FROM magpie_pet_pin");
  });
  try {
    const pin = await httpJson(serverA.port, "/api/command", {
      method: "POST",
      body: { name: "pet-pin", args: "1-003" },
    });
    assert.equal(pin.status, 200);
    assert.equal(pin.json.state.pinned, "1-003");
    // 钉住 = 换吃经验的那只：退役的清掉，principal 换过去
    assert.equal(pin.json.state.partner.engineNode.id, "1-003");
    assert.equal(pin.json.state.partner.gauge, 12345);

    // 只换视角不动出战锁定
    await httpJson(serverA.port, "/api/command", { method: "POST", body: { name: "pet-display", args: "0-001" } });
    const shown = await httpJson(serverA.port, "/api/state");
    assert.equal(shown.json.state?.pinned ?? shown.json.pinned, "1-003");
    assert.equal(shown.json.partner.engineNode.id, "1-003");
    assert.equal(shown.json.partner.node.id, "0-001", "display override still only affects the sprite/name side");

    const unpin = await httpJson(serverA.port, "/api/command", {
      method: "POST",
      body: { name: "pet-unpin" },
    });
    assert.equal(unpin.status, 200);
    assert.equal(unpin.json.state.pinned, null);
    // 没有锁定 = 默认第一只（generation 最小）出战
    assert.equal(unpin.json.state.partner.engineNode.id, "0-001");

    const stranger = await httpJson(serverA.port, "/api/command", {
      method: "POST",
      body: { name: "pet-pin", args: "7-001" },
    });
    assert.equal(stranger.status, 400);
    assert.equal(stranger.json.reason, "not-a-partner");
  } finally {
    withRawDb(dbA, (db) => {
      db.run("DELETE FROM partners WHERE partner_id = 'partner-pin-test'");
      db.run("DELETE FROM magpie_pet_pin");
    });
  }
});

await test("spawn is gated by the egg counter alone and hands out an unknown egg", async () => {
  // 开局（伙伴还是蛋）→ 计数器 0，没变化过，不给
  const first = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "digital-pet-spawn" },
  });
  assert.equal(first.status, 400);
  assert.equal(first.json.reason, "egg-counter-unchanged");

  // 把这只养到 baby II（计数器 0 → 2）就解锁一次
  withRawDb(dbA, (db) => {
    db.run("UPDATE partners SET current_node_id = '2-001' WHERE retired_at IS NULL");
  });
  const before = await httpJson(serverA.port, "/api/state");
  assert.equal(before.json.eggCounter, 2);
  assert.equal(before.json.eggReady, true);

  const spawn = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "digital-pet-spawn" },
  });
  assert.equal(spawn.status, 200);
  const state = spawn.json.state;
  assert.equal(state.partner.generation, 2);
  assert.equal(state.partner.node.id, "0-001", "新拿到的就是一颗未知的蛋");
  assert.equal(state.partner.node.stage, 0);
  assert.equal(state.partner.gauge, 0);
  assert.equal(state.partner.battle, null);
  assert.equal(state.care.state.partnerId, state.partner.id);

  // 领完快照，计数器没再动 → 不给第二颗
  const again = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "digital-pet-spawn" },
  });
  assert.equal(again.status, 400);
  assert.equal(again.json.reason, "egg-counter-unchanged");

  // 让上一代再进化一次（2 → 3），计数器变化 → 又给一颗
  withRawDb(dbA, (db) => {
    db.run("UPDATE partners SET current_node_id = '3-001' WHERE partner_id = 'partner-1'");
  });
  const third = await httpJson(serverA.port, "/api/command", {
    method: "POST",
    body: { name: "digital-pet-spawn" },
  });
  assert.equal(third.status, 200);
  assert.equal(third.json.state.partner.node.id, "0-001");
});

await test("static files are confined to the page directory", async () => {
  // WHATWG URL normalizes %2e%2e away before we see it; either way the
  // package.json outside page/ must not be served
  const escape = await httpJson(serverA.port, "/%2e%2e/package.json");
  assert.notEqual(escape.status, 200);
  assert.ok(!escape.text.includes('"name"'));

  // %2f survives URL normalization; after decoding it must hit the 403 guard
  const escapeSlash = await httpJson(serverA.port, "/%2e%2e%2fpackage.json");
  assert.equal(escapeSlash.status, 403);
  assert.ok(!escapeSlash.text.includes('"name"'));

  const escapeDeep = await httpJson(serverA.port, "/%2e%2e%2f%2e%2e%2fpackage.json");
  assert.equal(escapeDeep.status, 403);

  const page = await httpJson(serverA.port, "/");
  assert.equal(page.status, 200);
  assert.match(page.headers["content-type"], /text\/html/);
});

await serverA.close();

// ---------------------------------------------------------------- group B --
// server over a fresh db with NO partner at all
const dbB = freshDbPath();
const serverB = createPetServer({ databasePath: dbB, port: 0, notifyGate: () => false });
assert.equal(await serverB.start(), true);
authToken = serverB.apiToken;

await test("state without an active partner reports nulls but keeps the collection readable", async () => {
  const res = await httpJson(serverB.port, "/api/state");
  assert.equal(res.status, 200);
  const state = res.json;
  assert.equal(state.care, null);
  assert.equal(state.expedition, null);
  assert.equal(state.daily, null);
  assert.equal(state.collection.fragments, 0);
  assert.equal(state.frame, null);
  assert.deepEqual(state.frames, {});

  const play = await httpJson(serverB.port, "/api/command", {
    method: "POST",
    body: { name: "pet-play" },
  });
  assert.equal(play.status, 400);
  assert.equal(play.json.reason, "no-active-partner");
});

await test("close() is idempotent and refuses new connections afterwards", async () => {
  const before = await httpJson(serverB.port, "/api/ping");
  assert.equal(before.status, 200);
  await serverB.close();
  await serverB.close(); // idempotent
  let refused = false;
  try {
    await httpJson(serverB.port, "/api/ping");
  } catch {
    refused = true;
  }
  assert.equal(refused, true);
});

// ------------------------------------- 三级菜单：作弊档 / 全宠物获取 --
// 一个自己的库 + 一只刚孵出来的伙伴，别碰上面几组的状态。
const dbC = freshDbPath();
const adapterC = createPetAdapter({ databasePath: dbC, notifyGate: () => false });
await adapterC.runCommand("digital-pet-spawn");
const serverC = createPetServer({ adapter: adapterC, port: 0, notifyGate: () => false });
assert.equal(await serverC.start(), true);
authToken = serverC.apiToken;

await test("cheat gear 0.01 is settable, reported as 作弊, and the menu keeps six gears", async () => {
  const before = await httpJson(serverC.port, "/api/state");
  assert.equal(before.json.difficulty.levels.length, 6, "二级菜单只列六档");
  assert.equal(before.json.difficulty.cheat.value, "0.01");

  const set = await httpJson(serverC.port, "/api/command", {
    method: "POST",
    body: { name: "pet-set-difficulty", args: "0.01" },
  });
  assert.equal(set.status, 200);
  assert.equal(set.json.state.difficulty.value, "0.01");
  assert.equal(set.json.state.difficulty.label, "作弊", "不能被当成「普通」");

  // 档位表外的值照旧拒绝
  const bogus = await httpJson(serverC.port, "/api/command", {
    method: "POST",
    body: { name: "pet-set-difficulty", args: "0.05" },
  });
  assert.equal(bogus.status, 400);
  assert.equal(bogus.json.reason, "invalid-args");
});

await test("×0.01 fills 100 gauge per token while the receipt keeps the true count", async () => {
  const before = (await httpJson(serverC.port, "/api/state")).json.partner.gauge;
  const id = `cheat-scale-${randomUUID()}`;
  const fed = await adapterC.feedUsage({ id, tokens: { input: 1 }, completedAt: Date.now() });
  assert.equal(fed.kind, "fed");
  assert.equal(fed.tokenDelta, 1, "回执只报真实用量");
  const after = (await httpJson(serverC.port, "/api/state")).json.partner.gauge;
  assert.equal(after - before, 100, "1 token 记 100 点经验");
  const stored = await withRawDb(dbC, (db) =>
    db.query("SELECT token_delta FROM usage_receipts WHERE receipt_key = ?").get(`message:${id}`),
  );
  assert.equal(stored.token_delta, 1, "库里存的也是真数，不是放大后的");
});

await test("grant-all hands out a one-shot ticket and touches nothing before it comes back", async () => {
  const countRows = () => withRawDb(dbC, (db) => db.query("SELECT COUNT(*) AS c FROM partners").get().c);
  const before = await countRows();
  const armed = await httpJson(serverC.port, "/api/command", {
    method: "POST",
    body: { name: "pet-grant-all" },
  });
  assert.equal(armed.status, 200);
  assert.ok(armed.json.confirm?.token, "第一段只发票");
  assert.equal(await countRows(), before, "票没回来之前不许动库");

  const bogus = await httpJson(serverC.port, "/api/command", {
    method: "POST",
    body: { name: "pet-grant-all", args: "not-a-ticket" },
  });
  assert.equal(bogus.status, 400);
  assert.equal(bogus.json.reason, "confirm-expired");

  const done = await httpJson(serverC.port, "/api/command", {
    method: "POST",
    body: { name: "pet-grant-all", args: armed.json.confirm.token },
  });
  assert.equal(done.status, 200);

  // 一次性：同一个票再来一次就被拒
  const again = await httpJson(serverC.port, "/api/command", {
    method: "POST",
    body: { name: "pet-grant-all", args: armed.json.confirm.token },
  });
  assert.equal(again.status, 400);
  assert.equal(again.json.reason, "confirm-expired");
});

await test("grant-all rebuilds the complete catalog: all forms owned, one in service, progress cleared", async () => {
  const state = (await httpJson(serverC.port, "/api/state")).json;
  assert.equal(state.partners.length, DIGIMON_DATA.length, "整图鉴都进屋了");
  assert.equal(state.dex.filter((d) => d.unlocked).length, DIGIMON_DATA.length, "图鉴全解锁");
  assert.equal(state.dex.filter((d) => d.owned > 0).length, DIGIMON_DATA.length, "每只都算背包里的一件");
  assert.equal(state.partner.gauge, 0, "在役那只的进度回到起点");

  const rows = await withRawDb(dbC, (db) => ({
    active: db.query("SELECT COUNT(*) AS c FROM partners WHERE retired_at IS NULL").get().c,
    generations: db.query("SELECT COUNT(DISTINCT generation) AS c FROM partners").get().c,
    receipts: db.query("SELECT COUNT(*) AS c FROM usage_receipts").get().c,
    achievements: db.query("SELECT COUNT(*) AS c FROM magpie_pet_achievements").get().c,
    fragments: db.query("SELECT quantity FROM magpie_pet_inventory WHERE item_id = 'fragments'").get()?.quantity ?? 0,
  }));
  assert.equal(rows.active, 1, "在役位最多一个（引擎有触发器）");
  assert.equal(rows.generations, DIGIMON_DATA.length, "代次必须唯一（引擎有唯一索引）");
  assert.equal(rows.receipts, 0, "回执清零");
  assert.equal(rows.achievements, 0, "成就清零");
  assert.equal(rows.fragments, 0, "碎片清零");

  const backup = readdirSync(dirname(dbC)).find((f) => f.startsWith(`${basename(dbC)}.old-`));
  assert.ok(backup, "原档必须备份成 <存档>.old-<时间戳>");
  const keptRows = await withRawDb(join(dirname(dbC), backup), (db) =>
    db.query("SELECT COUNT(*) AS c FROM partners").get().c,
  );
  assert.equal(keptRows, 1, "备份里是动手之前那一份");
});

await test("the rebuilt save still feeds: gauge grows and the receipt keeps the true tokens", async () => {
  const before = (await httpJson(serverC.port, "/api/state")).json.partner.gauge;
  const id = `after-rebuild-${randomUUID()}`;
  const fed = await adapterC.feedUsage({ id, tokens: { input: 1 }, completedAt: Date.now() });
  assert.equal(fed.kind, "fed", "重建之后引擎照样认这只在役的");
  const after = (await httpJson(serverC.port, "/api/state")).json.partner.gauge;
  assert.equal(after - before, 100, "×0.01 还在生效：1 token 记 100 点");
});

await serverC.close();

// ---------------------------------------------------------------- group D --
// 蛋蛋兑换（pet-redeem-egg）+ 进化图元数据
const dbD = freshDbPath();
const adapterD = createPetAdapter({ databasePath: dbD, notifyGate: () => false });
await adapterD.runCommand("digital-pet-spawn");
const serverD = createPetServer({ adapter: adapterD, port: 0, notifyGate: () => false });
assert.equal(await serverD.start(), true);
authToken = serverD.apiToken;

await test("state exposes idleEggs and evolution graph metadata on dex entries", async () => {
  const res = await httpJson(serverD.port, "/api/state");
  assert.equal(res.status, 200);
  assert.equal(res.json.idleEggs, 0, "only active egg exists, so 0 idle eggs");
  const egg = res.json.dex.find((d) => d.id === "0-001");
  const botamon = res.json.dex.find((d) => d.id === "1-001");
  const agumon = res.json.dex.find((d) => d.id === "3-001");
  assert.ok(Array.isArray(egg.next) && egg.next.includes("1-001"));
  assert.equal(egg.redeemCost, null);
  assert.ok(Array.isArray(botamon.prev) && botamon.prev.includes("0-001"));
  assert.equal(botamon.redeemCost, 1);
  assert.equal(agumon.redeemCost, 3);
  assert.ok("spriteDir" in agumon && "attribute" in agumon && "attributeLabel" in agumon);
});

await test("pet-redeem-egg validates species, stage, lineage and idle egg count (protecting principal egg)", async () => {
  const unknown = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-redeem-egg", args: "9-999" },
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.reason, "unknown-species");

  const eggTarget = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-redeem-egg", args: "0-001" },
  });
  assert.equal(eggTarget.status, 400);
  assert.equal(eggTarget.json.reason, "cannot-redeem-egg");

  const unvisited = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-redeem-egg", args: "1-001" },
  });
  assert.equal(unvisited.status, 400);
  assert.equal(unvisited.json.reason, "not-visited");

  // 写入一条曾经持有过的 2-001（Koromon，stage 2）和 1-001（Botamon，stage 1），
  // 但背包里只有 1 颗闲置蛋 + 1 颗在役出战蛋：换 1-001 可，换 2-001 必须被拒（不能吃在役蛋）
  await withRawDb(dbD, (db) => {
    const nowIso = new Date().toISOString();
    db.run(
      `INSERT INTO partners (partner_id, generation, current_node_id, gauge, is_terminal, created_at, retired_at)
       VALUES ('hist-p', 2, '2-001', 0, 0, ?, ?)`,
      [nowIso, nowIso],
    );
    db.run(
      `INSERT INTO partner_events (event_id, partner_id, kind, current_node_id, gauge, is_terminal, token_delta, receipt_key, created_at)
       VALUES ('ev-hist-1', 'hist-p', 'evolved', '1-001', 0, 0, NULL, NULL, ?)`,
      [nowIso],
    );
    db.run(
      `INSERT INTO partner_events (event_id, partner_id, kind, current_node_id, gauge, is_terminal, token_delta, receipt_key, created_at)
       VALUES ('ev-hist-2', 'hist-p', 'evolved', '2-001', 0, 0, NULL, NULL, ?)`,
      [nowIso],
    );
    db.run(
      `INSERT INTO partners (partner_id, generation, current_node_id, gauge, is_terminal, created_at, retired_at)
       VALUES ('idle-egg-a', 3, '0-001', 120, 0, ?, ?)`,
      [nowIso, nowIso],
    );
  });

  const short = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-redeem-egg", args: "2-001" },
  });
  assert.equal(short.status, 400);
  assert.equal(short.json.reason, "insufficient-eggs");
});

await test("pet-redeem-egg consumes empty idle eggs first, grants retired partner, and syncs egg gate", async () => {
  await withRawDb(dbD, (db) => {
    const nowIso = new Date().toISOString();
    // 再塞一颗 gauge=0 的闲置蛋，验证优先消耗 gauge=0 的空蛋
    db.run(
      `INSERT INTO partners (partner_id, generation, current_node_id, gauge, is_terminal, created_at, retired_at)
       VALUES ('idle-egg-zero', 4, '0-001', 0, 0, ?, ?)`,
      [nowIso, nowIso],
    );
    db.run("UPDATE magpie_pet_egg_gate SET snapshot = 2 WHERE control_id = 1");
  });

  const beforeState = (await httpJson(serverD.port, "/api/state")).json;
  assert.equal(beforeState.idleEggs, 2);
  assert.equal(beforeState.eggReady, false);

  // 用 2 颗闲置蛋召回 stage=2 的 2-001（即使背包已有 hist-p，也允许再换一只）
  const redeem = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-redeem-egg", args: "2-001" },
  });
  assert.equal(redeem.status, 200);
  assert.equal(redeem.json.redeemed.cost, 2);
  assert.equal(redeem.json.state.idleEggs, 0, "both idle eggs consumed, active egg intact");
  assert.equal(redeem.json.state.eggReady, false, "snapshot synced by +stage so no infinite-egg exploit");
  assert.equal(redeem.json.state.dex.find((d) => d.id === "2-001").owned, 2, "allows duplicate species in bag");
  assert.equal(redeem.json.state.partner.engineNode.id, "0-001", "active principal remains untouched");

  const dbCheck = await withRawDb(dbD, (db) => ({
    consumed: db.query("SELECT partner_id FROM magpie_pet_consumed_eggs ORDER BY partner_id").all().map((r) => r.partner_id),
    redeemedEv: db.query("SELECT kind, current_node_id FROM partner_events WHERE kind = 'redeemed'").all(),
    snapshot: db.query("SELECT snapshot FROM magpie_pet_egg_gate WHERE control_id = 1").get()?.snapshot,
  }));
  assert.deepEqual(dbCheck.consumed, ["idle-egg-a", "idle-egg-zero"]);
  assert.equal(dbCheck.redeemedEv.length, 1);
  assert.equal(dbCheck.redeemedEv[0].current_node_id, "2-001");
  assert.equal(dbCheck.snapshot, 4);
});

await test("pet-display syncs care/expedition to displayed owned partner, enriches dex status, and guards history previews", async () => {
  try {
    // 1. 切到背包里的 retired 伙伴 (2-001)：/api/state 应返回它自己的 care & expedition
    const sw = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-display", args: "2-001" },
    });
    assert.equal(sw.status, 200);
    const shownState = sw.json.state;
    assert.equal(shownState.partner.displayingOther, true);
    assert.ok(shownState.partner.viewPartnerId, "owned retired partner must expose viewPartnerId");
    assert.notEqual(shownState.partner.viewPartnerId, shownState.partner.id);
    assert.equal(shownState.care.state.partnerId, shownState.partner.viewPartnerId);
    assert.equal(shownState.expedition, null);

    // 2. 在展示 2-001 时喂点心并派它探险：必须写入 2-001，而不碰出战蛋 (0-001)
    const fed = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-feed-snack" },
    });
    assert.equal(fed.status, 200);
    assert.equal(fed.json.state.care.state.partnerId, shownState.partner.viewPartnerId);
    assert.ok(fed.json.state.care.state.satiety > 81.9);

    const resetCondition = () => httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-reset-care-stats" },
    });
    const seedFragments = (quantity) => withRawDb(dbD, (db) => db.run(
      "INSERT INTO magpie_pet_inventory (item_id, kind, quantity, equipped) VALUES ('fragments', 'currency', ?, 0) ON CONFLICT(item_id) DO UPDATE SET quantity = excluded.quantity",
      [quantity],
    ));
    seedFragments(3);
    const poor = await resetCondition();
    assert.equal(poor.status, 400);
    assert.equal(poor.json.reason, "insufficient-fragments");
    const afterPoor = (await httpJson(serverD.port, "/api/state")).json;
    assert.equal(afterPoor.collection.fragments, 3);
    assert.ok(afterPoor.care.state.satiety < 83);

    seedFragments(8);
    const reset = await resetCondition();
    assert.equal(reset.status, 200);
    assert.equal(reset.json.state.collection.fragments, 4);
    const toppedUp = reset.json.state.care.state;
    assert.equal(toppedUp.partnerId, shownState.partner.viewPartnerId);
    assert.deepEqual(["satiety", "mood", "energy", "hygiene"].map((key) => Math.round(toppedUp[key])), [100, 100, 100, 100]);
    assert.deepEqual(toppedUp.burstUses, fed.json.state.care.state.burstUses);
    assert.deepEqual(toppedUp.cooldowns, fed.json.state.care.state.cooldowns);
    assert.equal(toppedUp.bond, fed.json.state.care.state.bond);

    const repeated = await resetCondition();
    assert.equal(repeated.status, 400);
    assert.equal(repeated.json.reason, "nothing-to-reset");
    assert.equal((await httpJson(serverD.port, "/api/state")).json.collection.fragments, 4);

    const exp = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-expedition-start", args: "patrol" },
    });
    assert.equal(exp.status, 200);
    assert.equal(exp.json.state.expedition?.partnerId, shownState.partner.viewPartnerId);
    assert.equal(exp.json.state.expedition?.status, "running");
    const away = await resetCondition();
    assert.equal(away.status, 400);
    assert.equal(away.json.reason, "expedition-running");

    // dex 条目应带上各自的 careSummary 与 expeditionStatus
    const dex2001 = exp.json.state.dex.find((d) => d.id === "2-001");
    const dex0001 = exp.json.state.dex.find((d) => d.id === "0-001");
    assert.ok(dex2001?.careSummary && typeof dex2001.careSummary.moodLabel === "string");
    assert.equal(dex2001.expeditionStatus, "running");
    assert.ok(dex0001?.careSummary);
    assert.equal(dex0001.expeditionStatus, "idle");

    // 3. 切回出战蛋 (0-001)：出战蛋的饱食和探险应原封不动
    const back = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-display", args: "0-001" },
    });
    assert.equal(back.status, 200);
    assert.equal(back.json.state.partner.displayingOther, false);
    assert.equal(back.json.state.care.state.partnerId, back.json.state.partner.id);
    assert.ok(back.json.state.care.state.satiety < 73, "engine partner satiety must remain untouched");
    assert.equal(back.json.state.expedition, null);

    // 4. 切到仅历史可见形态 (1-001)：care/expedition 为 null，喂食应被拒绝为 preview-only-partner
    const hist = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-display", args: "1-001" },
    });
    assert.equal(hist.status, 200);
    assert.equal(hist.json.state.partner.viewPartnerId, null);
    assert.equal(hist.json.state.care, null);
    assert.equal(hist.json.state.expedition, null);

    const blocked = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-feed-snack" },
    });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.json.reason, "preview-only-partner");
    const blockedReset = await resetCondition();
    assert.equal(blockedReset.status, 400);
    assert.equal(blockedReset.json.reason, "preview-only-partner");

    // 5. 切回出战蛋并置为四项全低（羸弱）：应暴露 weak 状态、xpMultiplier=0.75 并拦住玩耍与探险
    await httpJson(serverD.port, "/api/command", { method: "POST", body: { name: "pet-display", args: "0-001" } });
    const nowMs = Date.now();
    await withRawDb(dbD, (db) => {
      db.run(
        `INSERT INTO magpie_pet_care_state (partner_id, satiety, mood, energy, hygiene, bond, last_decay_at, updated_at)
         VALUES (?, 12, 12, 22, 12, 0, ?, ?)
         ON CONFLICT(partner_id) DO UPDATE SET satiety=12, mood=12, energy=22, hygiene=12, last_decay_at=?, updated_at=?`,
        [back.json.state.partner.id, nowMs, nowMs, nowMs, nowMs],
      );
    });
    const weakState = (await httpJson(serverD.port, "/api/state")).json;
    assert.equal(weakState.care.summary.xpMultiplier, 0.75);
    assert.ok(weakState.care.summary.statuses.some((st) => st.id === "weak" && st.tone === "severe"));
    const weakPlay = await httpJson(serverD.port, "/api/command", { method: "POST", body: { name: "pet-play" } });
    assert.equal(weakPlay.status, 400);
    assert.equal(weakPlay.json.reason, "weak");
    const weakExp = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-expedition-start", args: "patrol" },
    });
    assert.equal(weakExp.status, 400);
    assert.equal(weakExp.json.reason, "weak");
  } finally {
    await withRawDb(dbD, (db) => {
      db.run("DELETE FROM magpie_pet_display_state");
    });
  }
});

await test("羁绊进化锁定: 亲密 ≥ 50 + 25 碎片锁分支，试炼必胜定向进化，耗 25 亲密", async () => {
  try {
    // 1. 出战蛋 (0-001) 无照顾记录 → low-bond / no-care-state 拒绝
    const baseState = (await httpJson(serverD.port, "/api/state")).json;
    const noCare = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-bond-lock", args: "1-001" },
    });
    assert.equal(noCare.status, 400);
    assert.ok(["no-care-state", "low-bond", "insufficient-fragments", "bad-condition"].includes(noCare.json.reason));

    // 2. 灌满亲密 (60 ≥ 50) 与碎片 (30 ≥ 25)，锁定 0-001 的直接分支 1-001
    const partnerId = baseState.partner.id;
    await withRawDb(dbD, (db) => {
      const nowMs = Date.now();
      db.run(
        "INSERT INTO magpie_pet_care_state (partner_id, satiety, mood, energy, hygiene, bond, last_decay_at, updated_at) VALUES (?, 80, 80, 80, 80, 60, ?, ?) ON CONFLICT(partner_id) DO UPDATE SET bond = 60, satiety = 80, mood = 80, energy = 80, hygiene = 80, last_decay_at = ?, updated_at = ?",
        [partnerId, nowMs, nowMs, nowMs, nowMs],
      );
      db.run("INSERT INTO magpie_pet_inventory (item_id, kind, quantity, equipped) VALUES ('fragments', 'currency', 30, 0) ON CONFLICT(item_id) DO UPDATE SET quantity = 30");
    });
    const locked = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-bond-lock", args: "1-001" },
    });
    assert.equal(locked.status, 200);
    assert.match(locked.json.text, /已锁定定向进化/);
    assert.equal(locked.json.state.bondLock.targetNodeId, "1-001");
    assert.equal(locked.json.state.care.state.bond, 60, "lock spends fragments now, deducts 25 bond on evolution");
    assert.equal(locked.json.state.collection.fragments, 5, "lock must cost 25 fragments");

    // 3. 锁定非直接分支 → not-direct-branch
    const badBranch = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-bond-lock", args: "3-001" },
    });
    assert.equal(badBranch.status, 400);
    assert.equal(badBranch.json.reason, "not-direct-branch");

    // 4. 灌满经验触发试炼（面对有属性的 3-001 Agumon 故意选不克制的 vaccine 也必须必胜并定向进化）
    await withRawDb(dbD, (db) => {
      db.run(
        "UPDATE partners SET gauge = 99999999, battle_opponent_node_id = '3-001' WHERE partner_id = ?",
        [partnerId],
      );
    });
    const battle = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-battle", args: "vaccine" },
    });
    assert.equal(battle.status, 200);
    assert.match(battle.json.text, /羁绊试炼必胜/);
    assert.equal(battle.json.state.partner.engineNode.id, "1-001", "must evolve along the locked branch");
    assert.equal(battle.json.state.bondLock, null, "lock is consumed after evolution");
    assert.equal(battle.json.state.care.state.bond, 35, "25 bond must be deducted after evolution");

    // 5. 取消锁定（无锁定时也应 200）
    const unlock = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-bond-unlock" },
    });
    assert.equal(unlock.status, 200);
    assert.match(unlock.json.text, /没有羁绊锁定/);
  } finally {
    await withRawDb(dbD, (db) => {
      db.run("CREATE TABLE IF NOT EXISTS magpie_pet_bond_lock (control_id INTEGER PRIMARY KEY, partner_id TEXT, target_node_id TEXT, locked_at INTEGER)");
      db.run("DELETE FROM magpie_pet_bond_lock");
      db.run("CREATE TABLE IF NOT EXISTS magpie_pet_battle_retries (partner_id TEXT PRIMARY KEY, losses INTEGER NOT NULL DEFAULT 0)");
      db.run("DELETE FROM magpie_pet_battle_retries");
    });
  }
});

await test("按宠物独立冻结: 切到 A 冻结后切回 B，A 保持冻结且 B 正常生长", async () => {
  try {
    // 1. 出战切换为 2-001 (A)，点击冻结
    const pinA = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-pin", args: "2-001" },
    });
    assert.equal(pinA.status, 200);
    const freezeA = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "digital-pet-freeze" },
    });
    assert.equal(freezeA.status, 200);
    assert.equal(freezeA.json.state.frozen, true);
    assert.equal(freezeA.json.state.dex.find((d) => d.id === "2-001")?.frozen, true);
    assert.equal(freezeA.json.state.dex.find((d) => d.id === "1-001")?.frozen, false);

    // 2. 切回 1-001 (B)：B 不应继承冻结标志，A 的冻结标志必须保留在 A 身上
    const pinB = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-pin", args: "1-001" },
    });
    assert.equal(pinB.status, 200);
    assert.equal(pinB.json.state.frozen, false, "switching to unfrozen B must not show frozen");
    assert.equal(pinB.json.state.dex.find((d) => d.id === "2-001")?.frozen, true, "A must keep its frozen flag");
    assert.equal(pinB.json.state.dex.find((d) => d.id === "1-001")?.frozen, false, "B must stay unfrozen");

    // 3. 喂养验证：B 正常吃经验，切回 A 时被冻结不吃经验
    const feedB = await adapterD.feedUsage({
      id: "per-pet-freeze-b-1",
      tokens: { input: 500, output: 500 },
    });
    assert.equal(feedB.kind, "fed");

    await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-pin", args: "2-001" },
    });
    const feedA = await adapterD.feedUsage({
      id: "per-pet-freeze-a-1",
      tokens: { input: 500, output: 500 },
    });
    assert.equal(feedA.kind, "frozen");

    // 4. 解冻 A：只解冻 A
    const unfreezeA = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "digital-pet-unfreeze" },
    });
    assert.equal(unfreezeA.status, 200);
    assert.equal(unfreezeA.json.state.frozen, false);
    assert.equal(unfreezeA.json.state.dex.find((d) => d.id === "2-001")?.frozen, false);
  } finally {
    await withRawDb(dbD, (db) => {
      db.run("CREATE TABLE IF NOT EXISTS magpie_pet_frozen (partner_id TEXT PRIMARY KEY, frozen_at INTEGER NOT NULL)");
      db.run("DELETE FROM magpie_pet_frozen");
    });
  }
});

await test("focus streak & achievement claim API contract", async () => {
  const res = await httpJson(serverD.port, "/api/state");
  assert.equal(res.status, 200);
  assert.equal(typeof res.json.focus?.recentRequests, "number");
  assert.equal(typeof res.json.focus?.streakTier, "number");
  assert.equal(res.json.collection.achievementList.length, 18);

  const badClaim = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-achievement-claim", args: "unknown-badge" },
  });
  assert.equal(badClaim.status, 400);
  assert.equal(badClaim.json.reason, "unknown-achievement");
});

await test("digivice gear commands validate 5 facilities, reject removed chip commands, and mutate state", async () => {
  await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-pin", args: "1-001" },
  });
  await withRawDb(dbD, (db) => {
    db.run(
      "INSERT INTO magpie_pet_inventory (item_id, kind, quantity, equipped) VALUES ('fragments', 'currency', 600, 0) ON CONFLICT(item_id) DO UPDATE SET quantity = 600",
    );
  });

  const before = await httpJson(serverD.port, "/api/state");
  assert.equal(before.json.collection.gear.length, 5);
  assert.equal(before.json.collection.chips, undefined);

  const buyGear = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-gear-toggle", args: "training-bag" },
  });
  assert.equal(buyGear.status, 200);
  assert.equal(buyGear.json.state.collection.gear.find((g) => g.id === "training-bag")?.placed, true);

  const interact = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-gear-interact", args: "training-bag" },
  });
  assert.equal(interact.status, 200);
  assert.ok(interact.json.state.care.gearCooldowns["training-bag"] > Date.now());

  const buyMonument = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-gear-toggle", args: "digi-monument" },
  });
  assert.equal(buyMonument.status, 200);
  const useMonument = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-gear-interact", args: "digi-monument" },
  });
  assert.equal(useMonument.status, 200);
  assert.ok(useMonument.json.state.care.activeBuffs.some((b) => b.id === "ancient-resonance"));

  const removedChip = await httpJson(serverD.port, "/api/command", {
    method: "POST",
    body: { name: "pet-chip-buy", args: "overclock-chip" },
  });
  assert.equal(removedChip.status, 400);
  assert.equal(removedChip.json.reason, "unknown-command");
});

await test("evolution backoff depresses seen Kapurimon (2-011) on Mokumon (1-012) while bondLock still wins", async () => {
  const origRandom = Math.random;
  try {
    await withRawDb(dbD, (db) => {
      // 确保 1-012 在役、2-011 已出现在历史事件中、2-005 与 2-037 未解锁
      db.run("DELETE FROM partners WHERE partner_id LIKE 'evo-backoff-%'");
      db.run("DELETE FROM partner_events WHERE partner_id LIKE 'evo-backoff-%' OR current_node_id IN ('2-005', '2-037')");
      db.run("UPDATE partners SET current_node_id = '2-011' WHERE current_node_id IN ('2-005', '2-037')");
      db.run(
        "INSERT INTO partners (partner_id, generation, current_node_id, gauge, is_terminal, created_at, retired_at) VALUES ('evo-backoff-seed', 990, '2-011', 0, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z')",
      );
      db.run(
        "INSERT INTO partner_events (event_id, partner_id, kind, current_node_id, gauge, is_terminal, token_delta, receipt_key, created_at) VALUES ('evo-backoff-seen', 'evo-backoff-seed', 'usage_applied', '2-011', 0, 0, NULL, NULL, '2026-01-01T00:00:30.000Z')",
      );
      db.run("UPDATE partners SET current_node_id = '1-012', gauge = 99999999, battle_opponent_node_id = '3-001' WHERE retired_at IS NULL");
    });

    // roll = 0.067 > 0.2/3 (6.67%) -> must evolve to unseen 2-005 rather than seen 2-011
    Math.random = () => 0.067;
    const res = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-battle", args: "data" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.state.partner.engineNode.id, "2-005");
  } finally {
    Math.random = origRandom;
    await withRawDb(dbD, (db) => {
      db.run("DELETE FROM partner_events WHERE partner_id = 'evo-backoff-seed'");
      db.run("DELETE FROM partners WHERE partner_id = 'evo-backoff-seed'");
      db.run("UPDATE partners SET current_node_id = '0-001', gauge = 0, battle_opponent_node_id = NULL WHERE retired_at IS NULL");
    });
  }
});

await test("pet-expedition-claim for stage 6+ can find an idle egg without mutating active partner or eggCounter", async () => {
  const origRandom = Math.random;
  try {
    const initial = (await httpJson(serverD.port, "/api/state")).json;
    const activePartnerId = initial.partner.id;

    await withRawDb(dbD, (db) => {
      db.run("DELETE FROM magpie_pet_expeditions WHERE partner_id = ?", [activePartnerId]);
      db.run("DELETE FROM magpie_pet_care_events WHERE kind = 'expedition-egg'");
      db.run("UPDATE partners SET current_node_id = '6-001', gauge = 0 WHERE partner_id = ?", [activePartnerId]);
      const now = Date.now();
      db.run(
        "INSERT INTO magpie_pet_care_state (partner_id, satiety, mood, energy, hygiene, bond, last_decay_at, updated_at) VALUES (?, 90, 90, 90, 90, 20, ?, ?) ON CONFLICT(partner_id) DO UPDATE SET energy = 90, last_decay_at = ?, updated_at = ?",
        [activePartnerId, now, now, now, now],
      );
      db.run(
        "INSERT INTO magpie_pet_expeditions (expedition_id, partner_id, kind, status, started_at, ends_at) VALUES ('exp-egg-srv-1', ?, 'night', 'running', ?, ?)",
        [activePartnerId, now - 1_900_000, now - 10_000],
      );
    });

    const stateBefore = (await httpJson(serverD.port, "/api/state")).json;
    const beforeIdleEggs = stateBefore.idleEggs;
    const beforeEggCounter = stateBefore.eggCounter;

    // r0 = 0.90 -> r3 = (0.90 + 3*0.37) % 1 = 0.01 < 0.12 (stage 6 night egg rate)
    Math.random = () => 0.9;
    const claim = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-expedition-claim", args: "exp-egg-srv-1" },
    });
    assert.equal(claim.status, 200);
    assert.equal(claim.json.reward.foundEgg, true);
    assert.ok(claim.json.toasts.some((t) => t.title === "意外收获"));
    assert.equal(claim.json.state.idleEggs, beforeIdleEggs + 1);
    assert.equal(claim.json.state.partner.id, activePartnerId);
    assert.equal(claim.json.state.eggCounter, beforeEggCounter);
    assert.equal(claim.json.state.collection.expeditionEggCap, undefined, "egg cap must stay hidden");

    // Idle egg found in expedition is consumable by pet-redeem-egg (stage 1 costs 1 egg; 1-001 is in lineage)
    const redeem = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-redeem-egg", args: "1-001" },
    });
    assert.equal(redeem.status, 200);
    assert.equal(redeem.json.state.idleEggs, beforeIdleEggs);

    // Trigger double-egg (stage 7 night doubleChance = 0.05 -> r3 = (0.88 + 3*0.37) % 1 = 0.99 >= 0.95)
    await withRawDb(dbD, (db) => {
      db.run("UPDATE partners SET current_node_id = '7-001', gauge = 0 WHERE partner_id = ?", [activePartnerId]);
      const now = Date.now();
      db.run("UPDATE magpie_pet_care_state SET energy = 90, last_decay_at = ?, updated_at = ? WHERE partner_id = ?", [now, now, activePartnerId]);
      db.run(
        "INSERT INTO magpie_pet_expeditions (expedition_id, partner_id, kind, status, started_at, ends_at) VALUES ('exp-egg-srv-2', ?, 'night', 'running', ?, ?)",
        [activePartnerId, now - 1_900_000, now - 10_000],
      );
    });
    Math.random = () => 0.88;
    const dblClaim = await httpJson(serverD.port, "/api/command", {
      method: "POST",
      body: { name: "pet-expedition-claim", args: "exp-egg-srv-2" },
    });
    assert.equal(dblClaim.status, 200);
    assert.equal(dblClaim.json.reward.foundEgg, true);
    assert.equal(dblClaim.json.reward.eggCount, 2);
    assert.equal(dblClaim.json.reward.doubleEgg, true);
    assert.ok(dblClaim.json.toasts.some((t) => t.title === "双黄蛋惊喜"));
    assert.equal(dblClaim.json.state.idleEggs, beforeIdleEggs + 2);
  } finally {
    Math.random = origRandom;
    await withRawDb(dbD, (db) => {
      db.run("DELETE FROM magpie_pet_consumed_eggs WHERE partner_id LIKE 'egg-exp-%'");
      db.run("DELETE FROM partner_events WHERE kind = 'expedition_egg'");
      db.run("DELETE FROM partners WHERE partner_id LIKE 'egg-exp-%'");
      db.run("DELETE FROM magpie_pet_care_events WHERE kind = 'expedition-egg'");
      db.run("DELETE FROM magpie_pet_expeditions WHERE expedition_id IN ('exp-egg-srv-1', 'exp-egg-srv-2')");
      db.run("UPDATE partners SET current_node_id = '0-001', gauge = 0 WHERE retired_at IS NULL");
    });
  }
});

await serverD.close();

if (failures > 0) {
  console.error(`\n${failures} test(s) failed`);
  process.exit(1);
}
console.log("\nall tests passed");
