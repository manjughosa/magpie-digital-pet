// tests/pet-care-store.test.mjs
// Contract for the SQLite care store (Task 4).

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";

import {
  createCareStore,
  DECORATIONS,
  DAILY_GOAL_REWARDS,
  DAILY_FRAGMENT_CAP,
  DIFFICULTY_LEVELS,
  DIFFICULTY_CHEAT,
  DIFFICULTY_KNOWN,
  RESET_CARE_USES_COST,
  eggRedeemCost,
} from "../lib/pet.care-store.mjs";
import { EXPEDITIONS } from "../lib/pet.care-rules.mjs";

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}`);
    console.error(error);
  }
}

const MINUTE = 60 * 1000;
const tempPaths = [];
function freshDbPath() {
  const filePath = join(tmpdir(), `pet-care-store-test-${randomUUID()}.db`);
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

test("decoration catalog exposes fifteen fixed ids with explicit prices", () => {
  assert.deepEqual(Object.keys(DECORATIONS).sort(), [
    "castle",
    "coast",
    "factory",
    "forest",
    "gear",
    "meadow",
    "night",
    "ocean",
    "sakura",
    "snow",
    "sunset",
    "terminal",
    "tunnel",
    "village",
    "void",
  ]);
  // 开局场景免费
  assert.equal(DECORATIONS.village.price, 0);
  for (const def of Object.values(DECORATIONS)) {
    assert.equal(Number.isInteger(def.price) && def.price >= 0, true);
  }
});

test("reopening the database runs migrations once and keeps data", () => {
  const databasePath = freshDbPath();
  const first = createCareStore({ databasePath });
  first.performAction("p1", "snack", 1000, {});
  first.close();

  const second = createCareStore({ databasePath });
  const snapshot = second.getCareSnapshot("p1", 1000);
  assert.equal(snapshot.state.satiety, 82);
  assert.equal(snapshot.state.burstUses.snack, 1);
  second.close();

  const raw = new Database(databasePath, { readonly: true });
  const version = raw.query("PRAGMA user_version").get().user_version;
  const tables = raw
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'magpie_pet_%'")
    .all()
    .map((row) => row.name)
    .sort();
  const columns = raw
    .query("PRAGMA table_info(magpie_pet_care_state)")
    .all()
    .map((row) => row.name);
  raw.close();
  assert.equal(version, 10);
  assert.ok(columns.includes("cooldown_pet"), "v3 migration must add cooldown_pet");
  assert.ok(columns.includes("snack_burst_used"), "v7 migration must add snack_burst_used");
  assert.ok(columns.includes("play_burst_used"), "v7 migration must add play_burst_used");
  assert.deepEqual(tables, [
    "magpie_pet_achievements",
    "magpie_pet_buffs",
    "magpie_pet_care_events",
    "magpie_pet_care_state",
    "magpie_pet_consumed_eggs",
    "magpie_pet_daily",
    "magpie_pet_egg_gate",
    "magpie_pet_expedition_logs",
    "magpie_pet_expeditions",
    "magpie_pet_fragment_daily",
    "magpie_pet_frozen",
    "magpie_pet_inventory",
    "magpie_pet_names",
    "magpie_pet_settings",
  ]);
});

test("getCareSnapshot creates the default state for an unknown partner", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const snapshot = store.getCareSnapshot("p-new", 5000);
  assert.equal(snapshot.partnerId, "p-new");
  assert.equal(snapshot.state.satiety, 72);
  assert.equal(snapshot.state.mood, 70);
  assert.equal(snapshot.state.energy, 80);
  assert.equal(snapshot.state.hygiene, 75);
  assert.equal(snapshot.state.bond, 0);
  assert.equal(snapshot.activeExpedition, null);
  assert.equal(snapshot.daily.goals.length, 3);
  for (const goal of snapshot.daily.goals) {
    assert.equal(goal.progress, 0);
    assert.equal(goal.done, false);
    assert.equal(goal.rewardClaimed, false);
  }
  store.close();
});

test("rename persists per partner and validates the input", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const named = store.renamePet("p1", "  小  豆子  ", 1000);
  assert.deepEqual(named, { ok: true, name: "小 豆子" });
  assert.equal(store.getPetName("p1"), "小 豆子");
  assert.equal(store.getPetName("p2"), null);
  assert.deepEqual(store.renamePet("p1", "", 1001), { ok: false, reason: "invalid-name" });
  assert.equal(store.getPetName("p1"), "小 豆子");
  store.close();
});

test("performAction allows four snacks before cooldown and persists the count", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const t0 = 1_000_000;
  const first = store.performAction("p1", "snack", t0, {});
  assert.equal(first.ok, true);
  assert.equal(first.state.satiety, 82);
  assert.equal(first.state.burstUses.snack, 1);
  assert.equal(typeof first.message, "string");

  for (let i = 1; i < 4; i += 1) {
    const result = store.performAction("p1", "snack", t0 + i * 1000, {});
    assert.equal(result.ok, true);
  }
  const refused = store.performAction("p1", "snack", t0 + 4 * 1000, {});
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "cooldown");

  // One hour later the stored state decays by 2 satiety per hour.
  const decayed = store.getCareSnapshot("p1", t0 + 60 * MINUTE);
  assert.ok(Math.abs(decayed.state.satiety - 98) < 0.01, `${decayed.state.satiety} !~ 98`);
  store.close();
});

test("resetCareUses costs two fragments and clears snack/play/clean/rest uses and cooldowns", () => {
  const databasePath = freshDbPath();
  const store = createCareStore({ databasePath });
  const t0 = 1_000_000;
  for (let i = 0; i < 4; i += 1) {
    assert.equal(store.performAction("p1", "snack", t0 + i, {}).ok, true);
  }
  assert.equal(store.performAction("p1", "clean", t0 + 4, {}).ok, true);
  assert.equal(store.performAction("p1", "rest", t0 + 5, {}).ok, true);
  const beforeReset = store.getCareSnapshot("p1", t0 + 6).state;
  assert.ok(beforeReset.cooldowns.snack > t0 + 6);
  assert.ok(beforeReset.cooldowns.clean > t0 + 6);
  assert.ok(beforeReset.cooldowns.rest > t0 + 6);

  const raw = new Database(databasePath);
  raw.run(
    "INSERT INTO magpie_pet_inventory (item_id, kind, quantity, equipped) VALUES ('fragments', 'currency', 5, 0) ON CONFLICT(item_id) DO UPDATE SET quantity = 5",
  );
  raw.close();

  const reset = store.resetCareUses("p1", t0 + 10);
  assert.equal(reset.ok, true);
  assert.equal(reset.cost, RESET_CARE_USES_COST);
  assert.equal(reset.fragments, 3);
  const snapshot = store.getCareSnapshot("p1", t0 + 10);
  assert.equal(snapshot.state.cooldowns.snack, 0);
  assert.equal(snapshot.state.cooldowns.play, 0);
  assert.equal(snapshot.state.cooldowns.clean, 0);
  assert.equal(snapshot.state.cooldowns.rest, 0);
  assert.deepEqual(snapshot.state.burstUses, { snack: 0, play: 0 });
  assert.equal(store.getCollection().fragments, 3);

  const noop = store.resetCareUses("p1", t0 + 11);
  assert.equal(noop.ok, false);
  assert.equal(noop.reason, "nothing-to-reset");
  assert.equal(store.getCollection().fragments, 3);
  store.close();
});

test("resetCareUses refuses without enough fragments and leaves uses untouched", () => {
  const databasePath = freshDbPath();
  const store = createCareStore({ databasePath });
  const t0 = 1_000_000;
  assert.equal(store.performAction("p1", "snack", t0, {}).ok, true);

  const raw = new Database(databasePath);
  raw.run(
    "INSERT INTO magpie_pet_inventory (item_id, kind, quantity, equipped) VALUES ('fragments', 'currency', 1, 0) ON CONFLICT(item_id) DO UPDATE SET quantity = 1",
  );
  raw.close();

  const reset = store.resetCareUses("p1", t0 + 1);
  assert.equal(reset.ok, false);
  assert.equal(reset.reason, "insufficient-fragments");
  const snapshot = store.getCareSnapshot("p1", t0 + 1);
  assert.equal(snapshot.state.burstUses.snack, 1);
  assert.equal(store.getCollection().fragments, 1);
  store.close();
});

test("care state is stored independently per partner", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const t0 = 1_000_000;
  store.performAction("p1", "snack", t0, {});
  store.performAction("p1", "snack", t0 + 11 * MINUTE, {});

  const p1 = store.getCareSnapshot("p1", t0 + 11 * MINUTE);
  const p2 = store.getCareSnapshot("p2", t0 + 11 * MINUTE);
  assert.equal(p1.state.satiety > 72, true);
  assert.equal(p2.state.satiety, 72);
  assert.equal(p2.state.bond, 0);

  // Switching back to p1 keeps the earlier progress.
  const p1Again = store.getCareSnapshot("p1", t0 + 11 * MINUTE);
  assert.equal(p1Again.state.satiety, p1.state.satiety);
  store.close();
});

test("claimExpedition is idempotent and a second running expedition is refused", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const t0 = 1_000_000;
  const started = store.startExpedition("p1", "patrol", t0);
  assert.equal(started.ok, true);
  assert.equal(started.expedition.status, "running");
  assert.equal(started.state.energy, 70);

  const busy = store.startExpedition("p1", "field", t0 + 1);
  assert.equal(busy.ok, false);
  assert.equal(busy.reason, "expedition-active");

  const early = store.claimExpedition(started.expedition.expeditionId, t0 + 299_999);
  assert.equal(early.ok, false);
  assert.equal(early.reason, "not-finished");

  const claimed = store.claimExpedition(started.expedition.expeditionId, t0 + 300_000);
  assert.equal(claimed.ok, true);
  assert.equal(claimed.reward.fragments, EXPEDITIONS.patrol.fragments);
  assert.equal(claimed.reward.bond, EXPEDITIONS.patrol.bond);
  assert.equal(typeof claimed.reward.note, "string");

  const fragmentsAfterClaim = store.getCollection().fragments;
  const again = store.claimExpedition(started.expedition.expeditionId, t0 + 600_000);
  assert.equal(again.ok, false);
  assert.equal(again.reason, "already-claimed");
  assert.equal(store.getCollection().fragments, fragmentsAfterClaim);

  const missing = store.claimExpedition("exp-does-not-exist", t0 + 600_000);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "no-expedition");

  const snapshot = store.getCareSnapshot("p1", t0 + 600_000);
  assert.equal(snapshot.activeExpedition, null);
  assert.equal(snapshot.state.bond, EXPEDITIONS.patrol.bond);
  store.close();
});

test("care-10 achievement unlocks exactly once", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const t0 = 1_000_000;
  let lastNewly = [];
  for (let i = 0; i < 10; i += 1) {
    const result = store.performAction("p1", "snack", t0 + i * 11 * MINUTE, {});
    assert.equal(result.ok, true);
    lastNewly = result.achievements;
  }
  assert.deepEqual(lastNewly, ["care-10"]);

  const eleventh = store.performAction("p1", "snack", t0 + 10 * 11 * MINUTE, {});
  assert.equal(eleventh.ok, true);
  assert.deepEqual(eleventh.achievements, []);

  const achievements = store.getCollection().achievements;
  assert.equal(achievements.filter((id) => id === "care-10").length, 1);
  assert.equal(achievements.filter((id) => id === "first-care").length, 1);
  store.close();
});

test("writes are rejected after close and close is idempotent", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  store.close();
  store.close();
  assert.deepEqual(store.performAction("p1", "snack", 1000, {}), { ok: false, reason: "closed" });
  assert.deepEqual(store.resetCareUses("p1", 1000), { ok: false, reason: "closed" });
  assert.deepEqual(store.startExpedition("p1", "patrol", 1000), { ok: false, reason: "closed" });
  assert.deepEqual(store.claimExpedition("exp-x", 1000), { ok: false, reason: "closed" });
  assert.deepEqual(store.equipDecoration("meadow"), { ok: false, reason: "closed" });
});

test("store works on a database without the upstream tables", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const t0 = 1_000_000;
  const result = store.performAction("p1", "snack", t0, {});
  assert.equal(result.ok, true);
  const snapshot = store.getCareSnapshot("p1", t0);
  const feed = snapshot.daily.goals.find((goal) => goal.id === "feed");
  assert.deepEqual(feed, { id: "feed", target: 10, progress: 0, done: false, rewardClaimed: false });
  assert.deepEqual(snapshot.achievements, ["first-care"]);
  store.close();
});

test("a fresh save ships with the village scene owned and equipped", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const collection = store.getCollection();
  assert.deepEqual(collection.unlocked, ["village"]);
  assert.equal(collection.equippedTheme, "village");
  assert.equal(collection.fragments, 0);
  store.close();
});

test("equipDecoration refuses unknown ids and never spends fragments when insufficient", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const t0 = 1_000_000;

  const unknown = store.equipDecoration("galaxy");
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, "unknown-decoration");

  // One patrol claim + the daily expedition goal — still short of the cheapest theme.
  const started = store.startExpedition("p1", "patrol", t0);
  store.claimExpedition(started.expedition.expeditionId, t0 + 300_000);
  const balance = EXPEDITIONS.patrol.fragments + DAILY_GOAL_REWARDS.expedition;
  assert.equal(store.getCollection().fragments, balance);
  assert.equal(balance < DECORATIONS.meadow.price, true);

  const poor = store.equipDecoration("meadow");
  assert.equal(poor.ok, false);
  assert.equal(poor.reason, "insufficient-fragments");
  assert.equal(store.getCollection().fragments, balance);

  // A night expedition adds enough for the meadow theme.
  const second = store.startExpedition("p1", "night", t0 + 300_001);
  store.claimExpedition(second.expedition.expeditionId, t0 + 300_001 + EXPEDITIONS.night.durationMs);
  assert.equal(store.getCollection().fragments, balance + EXPEDITIONS.night.fragments);
  assert.ok(balance + EXPEDITIONS.night.fragments >= DECORATIONS.meadow.price);

  const equipped = store.equipDecoration("meadow");
  assert.equal(equipped.ok, true);
  assert.equal(equipped.equippedTheme, "meadow");
  const collection = store.getCollection();
  assert.equal(collection.fragments, balance + EXPEDITIONS.night.fragments - DECORATIONS.meadow.price);
  assert.deepEqual(collection.unlocked, ["meadow", "village"]);
  assert.equal(collection.equippedTheme, "meadow");

  // Re-equipping an unlocked decoration is free.
  const again = store.equipDecoration("meadow");
  assert.equal(again.ok, true);
  assert.equal(store.getCollection().fragments, collection.fragments);
  store.close();
});

test("fragments stop at the daily cap, spending is not limited", () => {
  const dbPath = freshDbPath();
  const store = createCareStore({ databasePath: dbPath });
  // 固定在今天 10:00，避免 t0 + 30 分钟跨过午夜导致「今日已得」算到明天
  const anchor = new Date();
  anchor.setHours(10, 0, 0, 0);
  const t0 = anchor.getTime();
  const night = EXPEDITIONS.night.durationMs;

  // 先正常领一次，让当日计数行落库
  const first = store.startExpedition("p1", "night", t0);
  store.claimExpedition(first.expedition.expeditionId, t0 + night);
  // 探险 19 + 顺手完成的「探险 1 次」每日目标 7
  assert.equal(store.getCollection().earnedToday, EXPEDITIONS.night.fragments + DAILY_GOAL_REWARDS.expedition);

  // 把「今日已得」直接顶到 250，再领 19：只能拿到 10
  const raw = new Database(dbPath);
  raw.run("UPDATE magpie_pet_fragment_daily SET earned = 250");
  raw.close();

  const before = store.getCollection().fragments;
  const second = store.startExpedition("p1", "night", t0 + 2_000_000);
  const claim = store.claimExpedition(second.expedition.expeditionId, t0 + 2_000_000 + night);
  assert.equal(claim.ok, true);
  assert.equal(claim.reward.fragments, 10);
  assert.equal(claim.reward.capped, true);
  assert.equal(store.getCollection().earnedToday, DAILY_FRAGMENT_CAP);
  assert.equal(store.getCollection().fragments, before + 10);

  // 到顶之后再领，实发 0
  const third = store.startExpedition("p1", "night", t0 + 4_000_000);
  const capped = store.claimExpedition(third.expedition.expeditionId, t0 + 4_000_000 + night);
  assert.equal(capped.ok, true);
  assert.equal(capped.reward.fragments, 0);
  assert.equal(capped.reward.capped, true);
  assert.equal(store.getCollection().fragments, before + 10);

  // 花碎片不受上限影响
  const wallet = store.getCollection().fragments;
  const equipped = store.equipDecoration("meadow");
  assert.equal(equipped.ok, true);
  assert.equal(store.getCollection().fragments, wallet - DECORATIONS.meadow.price);
  store.close();
});

test("daily goal rewards are granted once per day", () => {
  const store = createCareStore({ databasePath: freshDbPath() });
  const t0 = 1_000_000;
  store.performAction("p1", "snack", t0, {});
  store.performAction("p1", "snack", t0 + 11 * MINUTE, {});

  const expected = DAILY_GOAL_REWARDS.care;
  assert.equal(store.getCollection().fragments, expected);

  const first = store.getCareSnapshot("p1", t0 + 11 * MINUTE);
  const care = first.daily.goals.find((goal) => goal.id === "care");
  assert.deepEqual(care, { id: "care", target: 2, progress: 2, done: true, rewardClaimed: true });

  // Repeated snapshots on the same day never grant the reward twice.
  store.getCareSnapshot("p1", t0 + 12 * MINUTE);
  store.getCareSnapshot("p1", t0 + 13 * MINUTE);
  assert.equal(store.getCollection().fragments, expected);
  store.close();
});

// 三级菜单的「作弊」档：×0.01，填充速度是「极速」的 10 倍。它能被设置、能被
// 适配器认出来，但**不**进二级菜单的六档。
test("cheat gear is a known level, kept out of the six-gear menu", () => {
  assert.equal(DIFFICULTY_LEVELS.length, 6, "二级菜单只列六档");
  assert.ok(!DIFFICULTY_LEVELS.some((l) => l.value === "0.01"), "作弊档不进二级菜单");
  assert.equal(DIFFICULTY_CHEAT.value, "0.01");
  assert.equal(DIFFICULTY_CHEAT.label, "作弊");
  assert.ok(DIFFICULTY_KNOWN.some((l) => l.value === "0.01"), "适配器与 set 命令都必须认它");
  assert.equal(1 / Number(DIFFICULTY_CHEAT.value), 10 / Number(DIFFICULTY_LEVELS[0].value));
  const store = createCareStore({ databasePath: freshDbPath() });
  store.setSetting("difficulty", DIFFICULTY_CHEAT.value);
  assert.equal(store.getSetting("difficulty", "1"), "0.01");
  store.close();
});

test("eggRedeemCost scales linearly with stage 1..7 and rejects eggs or invalid stages", () => {
  assert.equal(eggRedeemCost(0), null);
  assert.equal(eggRedeemCost(1), 1);
  assert.equal(eggRedeemCost(2), 2);
  assert.equal(eggRedeemCost(3), 3);
  assert.equal(eggRedeemCost(4), 4);
  assert.equal(eggRedeemCost(5), 5);
  assert.equal(eggRedeemCost(6), 6);
  assert.equal(eggRedeemCost(7), 7);
  assert.equal(eggRedeemCost(8), null);
  assert.equal(eggRedeemCost(-1), null);
});

test("claimAchievementReward validates unlock status, bypasses daily cap, and prevents double claims", () => {
  const dbPath = freshDbPath();
  const store = createCareStore({ databasePath: dbPath });
  const t0 = 1_000_000;

  assert.equal(store.claimAchievementReward("nope", t0).reason, "unknown-achievement");
  assert.equal(store.claimAchievementReward("first-care", t0).reason, "not-unlocked");

  store.performAction("p1", "snack", t0, {});
  const before = store.getCollection();
  assert.equal(before.achievementList.length, 18);
  assert.ok(before.unclaimedAchievements >= 1);

  // 即使今日碎片已达每日上限，勋章领奖依然全额发放
  const raw = new Database(dbPath);
  const today = new Date();
  const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  raw.run("INSERT INTO magpie_pet_fragment_daily (date, earned) VALUES (?, 260) ON CONFLICT(date) DO UPDATE SET earned = 260", [dateStr]);
  raw.close();

  const claimed = store.claimAchievementReward("first-care", t0 + 10);
  assert.equal(claimed.ok, true);
  assert.equal(claimed.reward, 5);
  assert.equal(claimed.fragments, before.fragments + 5);

  const dup = store.claimAchievementReward("first-care", t0 + 20);
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, "already-claimed");

  const after = store.getCollection();
  const row = after.achievementList.find((a) => a.id === "first-care");
  assert.equal(row.unlocked, true);
  assert.equal(row.claimed, true);
  store.close();
});

test("v10 buffs and expedition encounter logs persist and aggregate cleanly", () => {
  const dbPath = freshDbPath();
  const store = createCareStore({ databasePath: dbPath });
  const t0 = 1_796_100_000_000;

  store.grantBuff("p1", {
    id: "data-resonance",
    label: "数据共振",
    xpMultiplier: 1.1,
    expeditionBonus: 0,
    tip: "测试增益",
    grantedAt: t0,
    expiresAt: t0 + 60_000,
  }, t0);

  const snapActive = store.getCareSnapshot("p1", t0 + 10_000);
  assert.equal(snapActive.activeBuffs.length, 1);
  assert.equal(snapActive.summary.xpMultiplier, 1.1);
  assert.ok(snapActive.summary.statuses.some((s) => s.id === "buff:data-resonance"));

  const statusMap = store.getPartnerStatuses(["p1", "p2"], t0 + 10_000);
  assert.equal(statusMap.get("p1").summary.xpMultiplier, 1.1);
  assert.equal(statusMap.get("p2").summary.xpMultiplier, 1);

  const snapExpired = store.getCareSnapshot("p1", t0 + 65_000);
  assert.equal(snapExpired.activeBuffs.length, 0);
  assert.equal(snapExpired.summary.xpMultiplier, 1);

  const start = store.startExpedition("p1", "patrol", t0);
  assert.equal(start.ok, true);
  const claim = store.claimExpedition(start.expedition.expeditionId, t0 + 400_000, {
    attribute: "vaccine",
    stage: 3,
    dateStr: "2026-12-01",
    wildCandidates: [
      { id: "4-001", nameEn: "Greymon", attribute: "vaccine", attributeLabel: "疫苗", spriteDir: "Greymon" },
    ],
  });
  assert.equal(claim.ok, true);
  assert.ok(claim.reward.zone?.name);
  assert.ok(claim.reward.affinity?.kind);

  const afterClaim = store.getCareSnapshot("p1", t0 + 400_000);
  assert.equal(afterClaim.recentExpeditions.length, 1);
  assert.equal(afterClaim.recentExpeditions[0].expeditionId, start.expedition.expeditionId);
  assert.equal(afterClaim.recentExpeditions[0].zoneName, claim.reward.zone.name);
  store.close();
});

test("all 5 digivice gears toggle/interact and persist passive bonuses cleanly", () => {
  const dbPath = freshDbPath();
  const store = createCareStore({ databasePath: dbPath });
  const t0 = 1_796_100_000_000;

  assert.equal(store.toggleGear("brick-stand", t0).reason, "insufficient-fragments");
  assert.equal(store.interactGear("p1", "brick-stand", t0, { stage: 3 }).reason, "gear-not-placed");

  const raw = new Database(dbPath);
  raw.run("INSERT INTO magpie_pet_inventory (item_id, kind, quantity, equipped) VALUES ('fragments', 'currency', 900, 0) ON CONFLICT(item_id) DO UPDATE SET quantity = 900");
  raw.close();

  const boughtBrick = store.toggleGear("brick-stand", t0);
  assert.equal(boughtBrick.ok, true);
  assert.equal(boughtBrick.purchased, true);
  assert.equal(boughtBrick.placed, true);
  assert.equal(boughtBrick.fragments, 790);

  // Toggling again stows it without charging again, then re-places it
  const stowed = store.toggleGear("brick-stand", t0 + 100);
  assert.equal(stowed.placed, false);
  assert.equal(stowed.fragments, 790);
  const replaced = store.toggleGear("brick-stand", t0 + 200);
  assert.equal(replaced.placed, true);

  // Passive expedition discount (-3 => spends 7 energy instead of 10)
  const exp = store.startExpedition("p1", "patrol", t0 + 300);
  assert.equal(exp.ok, true);
  assert.equal(exp.state.energy, 73);

  // Cannot interact while expedition is running
  assert.equal(store.interactGear("p1", "brick-stand", t0 + 400, { stage: 3 }).reason, "expedition-active");

  // Unlock gravity-chamber and verify passive playBondBonus (+1 => 4+1 = 5 bond)
  assert.equal(store.toggleGear("gravity-chamber", t0 + 450).ok, true);
  const played = store.performAction("p2", "play", t0 + 460, {});
  assert.equal(played.ok, true);
  assert.equal(played.state.bond, 5);

  const interactedBrick = store.interactGear("p2", "brick-stand", t0 + 500, { stage: 3 });
  assert.equal(interactedBrick.ok, true);
  assert.equal(interactedBrick.buff?.id, "training-warmth");

  const interactedGrav = store.interactGear("p2", "gravity-chamber", t0 + 550, { stage: 3 });
  assert.equal(interactedGrav.ok, true);
  assert.equal(interactedGrav.buff?.id, "power-training");

  const snapP2 = store.getCareSnapshot("p2", t0 + 600);
  assert.equal(snapP2.summary.xpMultiplier, Math.round(1.05 * 1.1 * 100) / 100);
  assert.ok(snapP2.gearCooldowns["brick-stand"] > t0 + 600);
  assert.ok(snapP2.gearCooldowns["gravity-chamber"] > t0 + 600);

  const col = store.getCollection();
  assert.equal(col.gear.length, 5);
  assert.equal(col.chips, undefined);
  for (const g of col.gear) {
    assert.ok(g.sprite && g.sprite.startsWith("/props/"));
  }
  store.close();
});

test("hidden expedition egg drop creates idle 0-001 egg in partners, caps at 3/day, and resets next local day", () => {
  const dbPath = freshDbPath();
  const rawSeed = new Database(dbPath);
  rawSeed.exec(`
    CREATE TABLE partners (
      partner_id TEXT PRIMARY KEY,
      generation INTEGER NOT NULL,
      current_node_id TEXT NOT NULL,
      gauge INTEGER NOT NULL,
      is_terminal INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      retired_at TEXT
    );
    CREATE TABLE partner_events (
      event_id TEXT PRIMARY KEY,
      partner_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      current_node_id TEXT NOT NULL,
      gauge INTEGER NOT NULL,
      is_terminal INTEGER NOT NULL,
      token_delta INTEGER,
      receipt_key TEXT,
      created_at TEXT NOT NULL
    );
  `);
  rawSeed.run(
    "INSERT INTO partners (partner_id, generation, current_node_id, gauge, is_terminal, created_at, retired_at) VALUES ('p-high', 1, '6-001', 0, 0, '2026-12-01T00:00:00.000Z', NULL)",
  );
  rawSeed.close();

  const store = createCareStore({ databasePath: dbPath });
  const day1 = new Date(2026, 11, 2, 10, 0, 0).getTime();
  const dur = EXPEDITIONS.night.durationMs;

  for (let i = 0; i < 4; i += 1) {
    const tStart = day1 + i * (dur + 10_000);
    // Keep energy topped up so repeated expeditions succeed cleanly.
    const dbW = new Database(dbPath);
    dbW.run(
      "INSERT INTO magpie_pet_care_state (partner_id, satiety, mood, energy, hygiene, bond, last_decay_at, updated_at) VALUES ('p-high', 90, 90, 90, 90, 20, ?, ?) ON CONFLICT(partner_id) DO UPDATE SET energy = 90, last_decay_at = ?, updated_at = ?",
      [tStart, tStart, tStart, tStart],
    );
    dbW.close();

    const s = store.startExpedition("p-high", "night", tStart);
    assert.equal(s.ok, true);
    const c = store.claimExpedition(s.expedition.expeditionId, tStart + dur, {
      attribute: "vaccine",
      stage: 6,
      dateStr: "2026-12-02",
      wildCandidates: [],
      eggRandom: () => 0,
    });
    assert.equal(c.ok, true);
    assert.equal(c.reward.foundEgg, i < 3, `expedition #${i + 1} should stop at daily cap 3`);
  }

  // Next local day resets the cap
  const day2 = new Date(2026, 11, 3, 9, 0, 0).getTime();
  const dbW = new Database(dbPath);
  dbW.run("UPDATE magpie_pet_care_state SET energy = 90, last_decay_at = ?, updated_at = ? WHERE partner_id = 'p-high'", [day2, day2]);
  dbW.close();
  const sDay2 = store.startExpedition("p-high", "night", day2);
  assert.equal(sDay2.ok, true);
  const cDay2 = store.claimExpedition(sDay2.expedition.expeditionId, day2 + dur, {
    attribute: "vaccine",
    stage: 7,
    dateStr: "2026-12-03",
    wildCandidates: [],
    eggRandom: () => 0.96, // stage 7 night 双黄蛋 (>= 0.95) -> 直接产出 2 颗闲置蛋
  });
  assert.equal(cDay2.ok, true);
  assert.equal(cDay2.reward.foundEgg, true);
  assert.equal(cDay2.reward.eggCount, 2);
  assert.equal(cDay2.reward.doubleEgg, true);
  assert.equal(cDay2.reward.eggPartnerIds.length, 2);

  const check = new Database(dbPath, { readonly: true });
  const eggs = check.query("SELECT partner_id, current_node_id, retired_at FROM partners WHERE current_node_id = '0-001'").all();
  const expCount = check.query("SELECT COUNT(*) AS c FROM magpie_pet_care_events WHERE kind = 'expedition'").get().c;
  const eggEventCount = check.query("SELECT COUNT(*) AS c FROM magpie_pet_care_events WHERE kind = 'expedition-egg'").get().c;
  check.close();

  assert.equal(eggs.length, 5);
  for (const egg of eggs) assert.ok(egg.retired_at, "expedition egg must stay retired in idle pool");
  assert.equal(expCount, 5, "expedition-egg events must not double-count expedition metrics");
  assert.equal(eggEventCount, 4);
  store.close();
});

if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all pet-care-store tests passed");
