// Catalog extensions must work in the actual engine, not only in /api/state.
// Every write below targets a unique temporary DB. The real save is never opened.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { DIGIMON_DATA as BASE, plugin as originalPlugin } from "@jcendal/opencode-digital-pet";
import { createPetAdapter, DIGIMON_DATA, stageThresholds } from "../lib/pet.adapter.mjs";
import { ENGINE_CATALOG } from "../lib/pet.engine.mjs";
import { EXTERNAL_SPECIES, EXTERNAL_EDGES, applyExternalCatalog } from "../lib/pet.catalog.mjs";
import { extendEngineSource } from "../lib/pet.catalog-hook.mjs";
import { createPetServer } from "../lib/pet.server.mjs";

const root = new URL("../", import.meta.url);
const attributes = JSON.parse(readFileSync(new URL("lib/digimon-attributes.json", root), "utf8"));
const spriteMap = JSON.parse(readFileSync(new URL("lib/sprite-map.json", root), "utf8"));
const plan = JSON.parse(readFileSync(new URL("docs/research/external-wave-one-plan.json", root), "utf8"));
const provenance = JSON.parse(readFileSync(new URL("docs/research/external-wave-one-sprites.json", root), "utf8"));
const plan2 = JSON.parse(readFileSync(new URL("docs/research/external-wave-two-plan.json", root), "utf8"));
const provenance2 = JSON.parse(readFileSync(new URL("docs/research/external-wave-two-sprites.json", root), "utf8"));
const plan3 = JSON.parse(readFileSync(new URL("docs/research/external-wave-three-plan.json", root), "utf8"));
const provenance3 = JSON.parse(readFileSync(new URL("docs/research/external-wave-three-sprites.json", root), "utf8"));
const plan4 = JSON.parse(readFileSync(new URL("docs/research/external-wave-four-plan.json", root), "utf8"));
const provenance4 = JSON.parse(readFileSync(new URL("docs/research/external-wave-four-sprites.json", root), "utf8"));
const artById = new Map([
  ...provenance.species.map((node) => [node.id, node]),
  ...provenance2.species.map((node) => [node.id, node]),
  ...provenance3.species.map((node) => [node.id, node]),
  ...provenance4.species.map((node) => [node.id, node]),
]);
const byId = new Map(DIGIMON_DATA.map((node) => [node.id, node]));
const originalData = JSON.stringify(BASE);
const enginePath = import.meta.resolve("@jcendal/opencode-digital-pet");
const originalSource = readFileSync(new URL(enginePath), "utf8");
const freshDb = () => join(tmpdir(), `pet-catalog-test-${randomUUID()}.db`);
function sql(file, fn) {
  const db = new Database(file);
  db.run("PRAGMA busy_timeout = 5000");
  try { return fn(db); } finally { db.close(); }
}
function active(file) {
  return sql(file, (db) => db.query("SELECT * FROM partners WHERE partner_id = (SELECT principal_id FROM partner_team WHERE team_id = 1)").get());
}
function http(server, path, body) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port: server.port, path,
      method: body === undefined ? "GET" : "POST",
      headers: { "x-magpie-pet-token": server.apiToken, "content-type": "application/json" },
      timeout: 5000,
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const buffer = Buffer.concat(chunks);
        const json = res.headers["content-type"]?.includes("application/json") ? JSON.parse(buffer.toString()) : null;
        resolve({ status: res.statusCode, buffer, json });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("catalog request timeout")));
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}
function reachable(start, accept) {
  const seen = new Set();
  const queue = [start];
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    if (accept(byId.get(id))) return true;
    queue.push(...byId.get(id).next_evolutions);
  }
  return false;
}

assert.equal(BASE.length, 650, "the installed upstream catalog stays unchanged");
assert.equal(EXTERNAL_SPECIES.length, 228);
assert.equal(DIGIMON_DATA.length, 878);
assert.equal(ENGINE_CATALOG.nodes.length, 878);
assert.equal(plan4.implemented_count, DIGIMON_DATA.length);
assert.equal(plan.new_ids_are_placeholders, false);
const combinedEdges = [
  ...plan.added_edges.map((edge) => `${edge.from}->${edge.to}`),
  ...plan2.added_edges.map((edge) => `${edge.from}->${edge.to}`),
  ...plan3.added_edges.map((edge) => `${edge.from}->${edge.to}`),
  ...plan4.added_edges.map((edge) => `${edge.from}->${edge.to}`),
].sort();
assert.deepEqual(combinedEdges, EXTERNAL_EDGES.map(([from, to]) => `${from}->${to}`).sort());
assert.equal(plan.paths.length, 9);
assert.equal(plan2.paths.length, 10);
assert.equal(plan3.paths.length, 10);
assert.equal(plan4.paths.length, 8);
for (const path of [...plan.paths, ...plan2.paths, ...plan3.paths, ...plan4.paths]) {
  for (let i = 1; i < path.node_ids.length; i++) {
    assert.ok(byId.get(path.node_ids[i - 1]).next_evolutions.includes(path.node_ids[i]), `${path.title} has no broken edge`);
  }
  for (let stage = 1; stage <= 7; stage++) {
    assert.ok(path.node_ids.some((id) => byId.get(id).stage === stage), `${path.title} covers stage ${stage}`);
  }
}
assert.deepEqual(applyExternalCatalog(DIGIMON_DATA), DIGIMON_DATA, "merge must be idempotent");
assert.throws(() => applyExternalCatalog([...BASE, { ...EXTERNAL_SPECIES[0], name_en: "collision" }]), /collision/i);
assert.throws(() => extendEngineSource("changed upstream bundle", "file:///catalog.mjs"), /Unsupported/);
for (const node of BASE) {
  const merged = byId.get(node.id);
  assert.equal(merged.name_en, node.name_en, `old ID ${node.id} keeps its identity`);
  for (const target of node.next_evolutions) assert.ok(merged.next_evolutions.includes(target));
}
for (const [from, to] of EXTERNAL_EDGES) {
  assert.ok(byId.get(from).next_evolutions.includes(to));
  const route = ENGINE_CATALOG.byId.get(from).evolutionRoutes.find((r) => r.targetId === to && r.kind === "normal");
  assert.equal(route?.careMask, 15, `${from} -> ${to} must be usable in the engine at all four care levels`);
}
for (const node of EXTERNAL_SPECIES) {
  assert.ok(reachable("0-001", (n) => n.id === node.id), `${node.name_en} is reachable from an egg`);
  assert.ok(reachable(node.id, (n) => n.stage === 7), `${node.name_en} has a route through stage 7`);
  assert.ok(Object.hasOwn(attributes, node.id), `${node.name_en} has an explicit attribute`);
  assert.ok([null, "data", "virus", "vaccine"].includes(attributes[node.id]));
  assert.equal(spriteMap[node.name_en], node.sprite);
  const poses = new Set();
  for (let frame = 0; frame < 15; frame++) {
    const png = readFileSync(new URL(`sprites/${encodeURIComponent(node.sprite)}/${frame}.png`, root));
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.ok(png.readUInt32BE(16) >= 162, `${node.name_en}/${frame} width >= 162`);
    assert.equal(png.readUInt32BE(20), 144);
    assert.equal(createHash("sha256").update(png).digest("hex"), artById.get(node.id).runtime_sha256[`${frame}.png`], `${node.name_en}/${frame} keeps the approved artwork`);
    poses.add(png.toString("base64"));
  }
  assert.equal(poses.size, 8, `${node.name_en} has eight distinct approved poses across fifteen slots`);
}
console.log("PASS 650 original identities preserved; 228 additions (20 W1 + 38 W2 + 114 W3 + 56 W4), 379 usable edges, paths and 3420 PNGs validated");

const dbPath = freshDb();
const adapter = createPetAdapter({ dbPath, notifyGate: () => false });
await adapter.runCommand("digital-pet-spawn");
const server = createPetServer({ adapter, port: 0, notifyGate: () => false });
assert.equal(await server.start(), true);
try {
  // Force Leafmon to be the only unseen baby. This exercises real egg progress
  // plus the existing unseen-branch policy with the extended pool.
  sql(dbPath, (db) => {
    const insert = db.prepare("INSERT INTO partner_events (event_id, partner_id, kind, current_node_id, gauge, is_terminal, created_at) VALUES (?, ?, 'usage_applied', ?, 0, 0, ?)");
    for (const node of DIGIMON_DATA.filter((n) => n.stage === 1 && n.id !== "1-033")) {
      insert.run(`seen-${node.id}`, active(dbPath).partner_id, node.id, new Date().toISOString());
    }
  });
  assert.equal((await adapter.feedUsage({ id: randomUUID(), tokens: { input: stageThresholds()[0] * 2 } })).kind, "fed");
  assert.equal(active(dbPath).current_node_id, "1-033");
  assert.equal(active(dbPath).battle_opponent_node_id, null);
  console.log("PASS extended egg pool actually hatches Curimon");

  for (const node of EXTERNAL_SPECIES) {
    await adapter.runCommand("digital-pet-set", node.id);
    sql(dbPath, (db) => {
      assert.equal(db.query("SELECT cheat_node_id FROM vpet_control_state WHERE control_id = 1").get().cheat_node_id, node.id);
      db.run("UPDATE vpet_control_state SET cheat_node_id = NULL, frozen = 0 WHERE control_id = 1");
      db.run("UPDATE partners SET current_node_id = ?, gauge = 0, is_terminal = 0, pending_evolution_target_id = NULL, battle_opponent_node_id = NULL WHERE retired_at IS NULL", [node.id]);
    });
    const receiptId = randomUUID();
    assert.equal((await adapter.feedUsage({ id: receiptId, tokens: { input: 7 } })).kind, "fed");
    assert.equal(active(dbPath).gauge, 7, `${node.name_en} receives experience`);
    assert.equal((await adapter.feedUsage({ id: receiptId, tokens: { input: 7 } })).kind, "duplicate");
    assert.equal(active(dbPath).gauge, 7, "duplicate receipts do not feed twice");
    await adapter.feedUsage({ id: randomUUID(), tokens: { input: stageThresholds()[node.stage] } });
    const opponentId = active(dbPath).battle_opponent_node_id;
    assert.ok(opponentId, `${node.name_en} opens an actual evolution battle`);
    assert.equal(ENGINE_CATALOG.byId.get(opponentId).stage, node.stage);
    const pick = { virus: "vaccine", data: "virus", vaccine: "data" }[attributes[opponentId]] ?? "vaccine";
    const battle = await http(server, "/api/command", { name: "pet-battle", args: pick });
    assert.equal(battle.status, 200, `${node.name_en}: ${JSON.stringify(battle.json)}`);
    const nextTargets = byId.get(node.id).next_evolutions;
    assert.ok(nextTargets.length ? nextTargets.includes(active(dbPath).current_node_id) : active(dbPath).current_node_id === node.id, `${node.name_en} evolves into a declared target`);
    assert.equal(active(dbPath).gauge, 0);
    const image = await http(server, `/sprites/${encodeURIComponent(node.sprite)}/0.png`);
    assert.equal(image.status, 200);
    assert.ok(image.buffer.readUInt32BE(16) >= 162);
  }
  const state = (await http(server, "/api/state")).json;
  assert.equal(state.dex.length, 878);
  for (const [from, to] of EXTERNAL_EDGES) {
    assert.ok(state.dex.find((n) => n.id === from).next.includes(to));
    assert.ok(state.dex.find((n) => n.id === to).prev.includes(from));
  }
  const resumed = createPetAdapter({ dbPath, notifyGate: () => false });
  assert.equal((await resumed.feedUsage({ id: randomUUID(), tokens: { input: 11 } })).kind, "fed");
  assert.equal(active(dbPath).gauge, 11, "a new adapter can resume an extended-species save");
  console.log("PASS all 228 external species: set validation, feeding, deduplication, same-stage opponents, battles, evolution, HTTP sprites and restart");
} finally {
  await server.close();
}

// A database created and fed by the original 650-species engine must continue
// in the extended engine with its identity, generation and receipts preserved.
const oldDbPath = freshDb();
const original = await originalPlugin({ client: {
  tui: { showToast: async () => {} }, session: { messages: async () => [] },
} }, { databasePath: oldDbPath });
await original["command.execute.before"]({ command: "digital-pet-spawn", sessionID: "compat", arguments: "", messageID: "compat-spawn" }, { parts: [] });
const oldReceipt = `compat-${randomUUID()}`;
await original.event({ event: { type: "message.updated", properties: { info: {
  role: "assistant", id: oldReceipt, time: { completed: Date.now() },
  tokens: { input: 123, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0,
} } } });
const before = active(oldDbPath);
assert.equal(before.gauge, 123);
const upgraded = createPetAdapter({ dbPath: oldDbPath, notifyGate: () => false });
assert.equal((await upgraded.feedUsage({ id: randomUUID(), tokens: { input: 17 } })).kind, "fed");
const after = active(oldDbPath);
for (const key of ["partner_id", "generation", "current_node_id", "created_at"]) assert.equal(after[key], before[key]);
assert.equal(after.gauge, 140);
assert.equal(sql(oldDbPath, (db) => db.query("SELECT token_delta FROM usage_receipts WHERE receipt_key = ?").get(`message:${oldReceipt}`)).token_delta, 123);
assert.equal(sql(oldDbPath, (db) => db.query("SELECT COUNT(*) AS count FROM usage_receipts").get()).count, 2);
assert.equal(JSON.stringify(BASE), originalData);
assert.equal(readFileSync(new URL(enginePath), "utf8"), originalSource);
console.log("PASS original-engine save and true receipts retained; upstream source and 650-species export unchanged");
console.log("all pet-catalog tests passed");
