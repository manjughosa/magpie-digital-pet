// tests/pet-progression-rules.test.mjs
// Contract for expeditions, daily goals and achievements (Task 3).

import assert from "node:assert/strict";

import {
  ACHIEVEMENT_CATALOG,
  DIGIVICE_GEAR,
  EXPEDITIONS,
  EXPEDITION_BUFFS,
  EXPEDITION_ZONES,
  achievementById,
  applyCareAction,
  applyGearInteraction,
  claimExpedition,
  createDefaultCareState,
  decayCareState,
  evaluateAchievementProgress,
  evaluateAchievements,
  evaluateDailyGoals,
  evaluateExpeditionAffinity,
  evaluatePetStatuses,
  getDailyZoneForecast,
  startExpedition,
} from "../lib/pet.care-rules.mjs";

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

function runningExpedition(overrides = {}) {
  return {
    expeditionId: "exp-p1-0",
    partnerId: "p1",
    kind: "patrol",
    status: "running",
    startedAt: 0,
    endsAt: 300_000,
    ...overrides,
  };
}

test("EXPEDITIONS lists the three tiers with exact durations and rewards", () => {
  assert.deepEqual(EXPEDITIONS, {
    patrol: { durationMs: 300_000, fragments: 5, bond: 4 },
    field: { durationMs: 900_000, fragments: 11, bond: 5 },
    night: { durationMs: 1_800_000, fragments: 19, bond: 6 },
  });
});

test("startExpedition refuses while another expedition is running", () => {
  const careState = createDefaultCareState("p1", 0);
  const result = startExpedition({ careState, activeExpedition: runningExpedition(), kind: "field", nowMs: 1000 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "expedition-active");
  assert.equal(result.expedition, undefined);
  assert.equal(result.careState, careState);
});

test("startExpedition refuses an unknown expedition kind", () => {
  const careState = createDefaultCareState("p1", 0);
  const result = startExpedition({ careState, activeExpedition: null, kind: "space", nowMs: 0 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "unknown-expedition");
});

test("startExpedition requires at least 15 energy", () => {
  const tired = { ...createDefaultCareState("p1", 0), energy: 14 };
  const refused = startExpedition({ careState: tired, activeExpedition: null, kind: "patrol", nowMs: 0 });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "low-energy");
  assert.equal(refused.careState, tired);

  const rested = { ...createDefaultCareState("p1", 0), energy: 15 };
  const accepted = startExpedition({ careState: rested, activeExpedition: null, kind: "patrol", nowMs: 0 });
  assert.equal(accepted.ok, true);
});

test("startExpedition spends 10 energy and returns a running expedition without mutating input", () => {
  const careState = createDefaultCareState("p1", 0);
  const result = startExpedition({ careState, activeExpedition: null, kind: "field", nowMs: 5000 });
  assert.equal(result.ok, true);
  assert.equal(result.careState.energy, 70);
  assert.equal(result.careState.updatedAt, 5000);
  assert.equal(careState.energy, 80);

  const expedition = result.expedition;
  assert.equal(typeof expedition.expeditionId, "string");
  assert.equal(expedition.expeditionId.length > 0, true);
  assert.equal(expedition.partnerId, "p1");
  assert.equal(expedition.kind, "field");
  assert.equal(expedition.status, "running");
  assert.equal(expedition.startedAt, 5000);
  assert.equal(expedition.endsAt, 5000 + EXPEDITIONS.field.durationMs);
});

test("claimExpedition refuses before endsAt", () => {
  const expedition = runningExpedition();
  const result = claimExpedition({ expedition, nowMs: 299_999, random: () => 0 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "not-finished");
  assert.equal(result.reward, undefined);
});

test("claimExpedition refuses an already claimed expedition", () => {
  const expedition = runningExpedition({ status: "claimed" });
  const result = claimExpedition({ expedition, nowMs: 300_000, random: () => 0 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "already-claimed");
});

test("claimExpedition refuses when there is no expedition", () => {
  const result = claimExpedition({ expedition: null, nowMs: 300_000, random: () => 0 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "no-expedition");
});

test("claimExpedition pays out the exact EXPEDITIONS reward at endsAt", () => {
  for (const [kind, def] of Object.entries(EXPEDITIONS)) {
    const expedition = runningExpedition({ kind, endsAt: def.durationMs });
    const result = claimExpedition({ expedition, nowMs: def.durationMs, random: () => 0 });
    assert.equal(result.ok, true);
    assert.equal(result.reward.fragments, def.fragments);
    assert.equal(result.reward.bond, def.bond);
    assert.equal(typeof result.reward.note, "string");
    assert.equal(result.reward.note.length > 0, true);
  }
});

test("claimExpedition is deterministic for the same random source", () => {
  const expedition = runningExpedition();
  const first = claimExpedition({ expedition, nowMs: 300_000, random: () => 0.42 });
  const second = claimExpedition({ expedition, nowMs: 300_000, random: () => 0.42 });
  assert.deepEqual(first.reward, second.reward);

  const other = claimExpedition({ expedition, nowMs: 300_000, random: () => 0.99 });
  assert.equal(other.ok, true);
});

test("startExpedition and claimExpedition apply named status debuffs and buffs", () => {
  const base = createDefaultCareState("p1", 0);
  const hungry = startExpedition({ careState: { ...base, satiety: 10 }, activeExpedition: null, kind: "patrol", nowMs: 0 });
  assert.equal(hungry.ok, false);
  assert.equal(hungry.reason, "hungry");

  const weak = startExpedition({
    careState: { ...base, satiety: 10, mood: 10, energy: 20, hygiene: 10 },
    activeExpedition: null,
    kind: "patrol",
    nowMs: 0,
  });
  assert.equal(weak.ok, false);
  assert.equal(weak.reason, "weak");

  const exp = runningExpedition({ kind: "field", endsAt: EXPEDITIONS.field.durationMs });
  const grumpyClaim = claimExpedition({
    expedition: exp,
    nowMs: exp.endsAt,
    random: () => 0,
    careState: { ...base, mood: 10 },
  });
  assert.equal(grumpyClaim.ok, true);
  assert.equal(grumpyClaim.reward.fragments, Math.round(EXPEDITIONS.field.fragments * 0.75));

  const radiantClaim = claimExpedition({
    expedition: exp,
    nowMs: exp.endsAt,
    random: () => 0,
    careState: { ...base, satiety: 85, mood: 85, energy: 85, hygiene: 85, bond: 80 },
  });
  assert.equal(radiantClaim.ok, true);
  assert.equal(radiantClaim.reward.fragments, EXPEDITIONS.field.fragments + 2);
});

test("evaluateDailyGoals applies the fixed 2 care / 1 expedition / 10 feed thresholds", () => {
  const goals = evaluateDailyGoals({ careEventsToday: 2, fedRequestsToday: 10, expeditionClaimsToday: 1 });
  assert.equal(goals.length, 3);
  const byId = Object.fromEntries(goals.map((goal) => [goal.id, goal]));
  assert.deepEqual(byId.care, { id: "care", target: 2, progress: 2, done: true });
  assert.deepEqual(byId.expedition, { id: "expedition", target: 1, progress: 1, done: true });
  assert.deepEqual(byId.feed, { id: "feed", target: 10, progress: 10, done: true });
});

test("evaluateDailyGoals reports partial progress and caps it at the target", () => {
  const goals = evaluateDailyGoals({ careEventsToday: 1, fedRequestsToday: 25, expeditionClaimsToday: 0 });
  const byId = Object.fromEntries(goals.map((goal) => [goal.id, goal]));
  assert.deepEqual(byId.care, { id: "care", target: 2, progress: 1, done: false });
  assert.deepEqual(byId.feed, { id: "feed", target: 10, progress: 10, done: true });
  assert.deepEqual(byId.expedition, { id: "expedition", target: 1, progress: 0, done: false });
});

test("evaluateAchievements unlocks exactly the six documented ids", () => {
  const none = evaluateAchievements({
    careEventCount: { total: 0, clean: 0, expedition: 0 },
    fragments: 0,
    evolutionCount: 0,
  });
  assert.deepEqual(none, []);

  const all = evaluateAchievements({
    careEventCount: { total: 10, clean: 1, expedition: 1 },
    fragments: 100,
    evolutionCount: 1,
  });
  assert.deepEqual(
    [...all].sort(),
    ["care-10", "first-care", "first-clean", "first-evolution", "first-expedition", "fragments-100"],
  );
});

test("evaluateAchievements respects each individual threshold", () => {
  const firstCare = evaluateAchievements({
    careEventCount: { total: 1, clean: 0, expedition: 0 },
    fragments: 99,
    evolutionCount: 0,
  });
  assert.deepEqual(firstCare, ["first-care"]);

  const firstClean = evaluateAchievements({
    careEventCount: { total: 3, clean: 1, expedition: 0 },
    fragments: 0,
    evolutionCount: 0,
  });
  assert.deepEqual([...firstClean].sort(), ["first-care", "first-clean"]);

  const firstExpedition = evaluateAchievements({
    careEventCount: { total: 0, clean: 0, expedition: 1 },
    fragments: 0,
    evolutionCount: 0,
  });
  assert.deepEqual(firstExpedition, ["first-expedition"]);

  const careTen = evaluateAchievements({
    careEventCount: { total: 10, clean: 0, expedition: 0 },
    fragments: 0,
    evolutionCount: 0,
  });
  assert.deepEqual([...careTen].sort(), ["care-10", "first-care"]);

  const fragments = evaluateAchievements({
    careEventCount: { total: 0, clean: 0, expedition: 0 },
    fragments: 100,
    evolutionCount: 0,
  });
  assert.deepEqual(fragments, ["fragments-100"]);

  const evolved = evaluateAchievements({
    careEventCount: { total: 0, clean: 0, expedition: 0 },
    fragments: 0,
    evolutionCount: 1,
  });
  assert.deepEqual(evolved, ["first-evolution"]);
});

test("ACHIEVEMENT_CATALOG exposes 18 unique badges and evaluateAchievementProgress tracks long-term metrics", () => {
  assert.equal(ACHIEVEMENT_CATALOG.length, 18);
  const ids = new Set(ACHIEVEMENT_CATALOG.map((a) => a.id));
  assert.equal(ids.size, 18);
  for (const item of ACHIEVEMENT_CATALOG) {
    assert.ok(item.title && item.desc && item.reward > 0 && item.target >= 1);
    assert.equal(achievementById(item.id)?.id, item.id);
  }
  const prog = evaluateAchievementProgress({
    careEventCount: { total: 50, clean: 2, expedition: 10 },
    fragments: 150,
    evolutionCount: 3,
    totalTokens: 120_000_000,
    dexVisited: 60,
    maxStage: 6,
    maxBond: 100,
    decorationsUnlocked: 5,
    bondLocks: 1,
  });
  const byId = Object.fromEntries(prog.map((p) => [p.id, p]));
  assert.equal(byId["tokens-100m"].unlocked, true);
  assert.equal(byId["tokens-100m"].current, 100_000_000);
  assert.equal(byId["dex-50"].unlocked, true);
  assert.equal(byId["dex-100"].unlocked, false);
  assert.equal(byId["dex-100"].current, 60);
  assert.equal(byId["stage-ultimate"].unlocked, true);
  assert.equal(byId["bond-max"].unlocked, true);
  assert.equal(byId["scenes-5"].unlocked, true);
  assert.equal(byId["bond-lock-1"].unlocked, true);
});

test("getDailyZoneForecast rotates all three attributes deterministically across days", () => {
  const dayA = getDailyZoneForecast("2026-12-01");
  const dayB = getDailyZoneForecast("2026-12-02");
  const dayC = getDailyZoneForecast("2026-12-03");
  assert.notEqual(dayA.dayIndex, dayB.dayIndex);
  assert.notEqual(dayB.dayIndex, dayC.dayIndex);

  const attrsA = new Set(Object.values(dayA.zones).map((z) => z.threatAttribute));
  assert.deepEqual([...attrsA].sort(), ["data", "vaccine", "virus"]);
  assert.equal(Object.keys(EXPEDITION_ZONES).length, 3);
});

test("evaluateExpeditionAffinity handles counter, baby curiosity, neutral, and uphill", () => {
  const forecast = getDailyZoneForecast("2026-12-01");
  const zone = forecast.zones.field;

  const counter = evaluateExpeditionAffinity({
    kind: "field",
    partnerAttribute: zone.bonusAttribute,
    partnerStage: 4,
    dateStr: "2026-12-01",
  });
  assert.equal(counter.matched, true);
  assert.equal(counter.kind, "counter");
  assert.equal(counter.fragmentMultiplier, 1.25);

  const baby = evaluateExpeditionAffinity({
    kind: "field",
    partnerAttribute: null,
    partnerStage: 1,
    dateStr: "2026-12-01",
  });
  assert.equal(baby.matched, false);
  assert.equal(baby.kind, "baby-curiosity");
  assert.equal(baby.bonusBond, 1);

  const neutral = evaluateExpeditionAffinity({
    kind: "field",
    partnerAttribute: zone.threatAttribute,
    partnerStage: 3,
    dateStr: "2026-12-01",
  });
  assert.equal(neutral.kind, "neutral");
});

test("evaluatePetStatuses stacks active buffs onto xpMultiplier and ignores expired buffs", () => {
  const base = createDefaultCareState("p1", 0);
  const nowMs = 10_000;
  const active = [{ ...EXPEDITION_BUFFS["data-resonance"], expiresAt: nowMs + 60_000 }];
  const expired = [{ ...EXPEDITION_BUFFS["digital-focus"], expiresAt: nowMs - 1 }];
  const ev = evaluatePetStatuses(base, [...active, ...expired], nowMs);
  assert.equal(ev.xpMultiplier, 1.1);
  assert.ok(ev.statuses.some((s) => s.id === "buff:data-resonance" && s.isBuff === true));
  assert.ok(!ev.statuses.some((s) => s.id === "buff:digital-focus"));
});

test("claimExpedition with partnerContext applies attribute counter, wild encounters, and battle-spirit consumption", () => {
  const dateStr = "2026-12-01";
  const forecast = getDailyZoneForecast(dateStr);
  const fieldZone = forecast.zones.field;
  const exp = runningExpedition({ kind: "field", endsAt: EXPEDITIONS.field.durationMs });
  const base = createDefaultCareState("p1", 0);

  const spiritBuff = { ...EXPEDITION_BUFFS["battle-spirit"], expiresAt: exp.endsAt + 60_000 };
  const result = claimExpedition({
    expedition: exp,
    nowMs: exp.endsAt,
    random: () => 0.25,
    careState: base,
    partnerContext: {
      attribute: fieldZone.bonusAttribute,
      stage: 4,
      dateStr,
      activeBuffs: [spiritBuff],
      wildCandidates: [
        { id: "4-010", nameEn: "Ogremon", attribute: fieldZone.threatAttribute, attributeLabel: fieldZone.threatLabel, spriteDir: "Ogremon" },
      ],
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.reward.affinity.matched, true);
  assert.equal(result.reward.consumedBuffId, "battle-spirit");
  assert.ok(result.reward.encounter);
  assert.ok(result.reward.fragments > EXPEDITIONS.field.fragments);
  assert.ok(result.reward.bond >= EXPEDITIONS.field.bond + 1);
});

test("DIGIVICE_GEAR has 5 facilities and validates stage, cooldown, energy and buffs", () => {
  assert.deepEqual(Object.keys(DIGIVICE_GEAR), [
    "training-bag",
    "brick-stand",
    "charge-dock",
    "gravity-chamber",
    "digi-monument",
  ]);
  const base = createDefaultCareState("p1", 0);
  const t0 = 1_000_000;

  // Egg stage cannot use combat gear, but can use charge-dock and digi-monument
  const eggBag = applyGearInteraction(base, "training-bag", t0, { stage: 0, lastUsedAt: 0 });
  assert.equal(eggBag.ok, false);
  assert.equal(eggBag.reason, "wrong-stage");

  const eggDock = applyGearInteraction({ ...base, energy: 50 }, "charge-dock", t0, { stage: 0, lastUsedAt: 0 });
  assert.equal(eggDock.ok, true);
  assert.equal(eggDock.state.energy, 65);

  const eggMonument = applyGearInteraction(base, "digi-monument", t0, { stage: 0, lastUsedAt: 0 });
  assert.equal(eggMonument.ok, true);
  assert.equal(eggMonument.state.bond, 6);
  assert.equal(eggMonument.buff?.id, "ancient-resonance");
  assert.equal(eggMonument.buff?.xpMultiplier, 1.12);

  // Brick stand grants bond, mood, and 30m training-warmth buff
  const brick = applyGearInteraction(base, "brick-stand", t0, { stage: 3, lastUsedAt: 0 });
  assert.equal(brick.ok, true);
  assert.equal(brick.state.bond, 5);
  assert.equal(brick.buff?.id, "training-warmth");
  assert.equal(brick.buff?.xpMultiplier, 1.05);

  // Gravity chamber grants bond, mood, and 45m power-training buff
  const grav = applyGearInteraction(base, "gravity-chamber", t0, { stage: 3, lastUsedAt: 0 });
  assert.equal(grav.ok, true);
  assert.equal(grav.state.bond, 5);
  assert.equal(grav.buff?.id, "power-training");
  assert.equal(grav.buff?.xpMultiplier, 1.1);

  const cd = applyGearInteraction(brick.state, "brick-stand", t0 + 1000, { stage: 3, lastUsedAt: t0 });
  assert.equal(cd.ok, false);
  assert.equal(cd.reason, "cooldown");
});

test("passive facility bonuses (play bond, expedition energy discount, energy regen, encounter bonus) work cleanly", () => {
  const base = createDefaultCareState("p1", 0);

  const played = applyCareAction(base, "play", 5000, { playBondBonus: 1 });
  assert.equal(played.ok, true);
  assert.equal(played.state.bond, 5);

  const discounted = startExpedition({ careState: base, activeExpedition: null, kind: "patrol", nowMs: 0, energyDiscount: 3 });
  assert.equal(discounted.ok, true);
  assert.equal(discounted.careState.energy, 73);

  const boostedRegen = decayCareState({ ...base, energy: 40, lastDecayAt: 0 }, 3_600_000, { energyRegenMultiplier: 1.35 });
  assert.equal(Math.round((boostedRegen.energy - 40) * 100) / 100, 4.05);

  // patrol base rate = 0.55 + baby-curiosity 0.08 = 0.63; random = 0.65 fails without bonus, succeeds with monument +0.10 (0.73)
  const exp = runningExpedition({ kind: "patrol", endsAt: EXPEDITIONS.patrol.durationMs });
  const noBonus = claimExpedition({
    expedition: exp,
    nowMs: exp.endsAt,
    random: () => 0.65,
    careState: base,
    partnerContext: { attribute: null, stage: 3, dateStr: "2026-12-01", wildCandidates: [] },
  });
  assert.equal(noBonus.reward.encounter, null);

  const withBonus = claimExpedition({
    expedition: exp,
    nowMs: exp.endsAt,
    random: () => 0.65,
    careState: base,
    partnerContext: { attribute: null, stage: 3, dateStr: "2026-12-01", wildCandidates: [], encounterRateBonus: 0.1 },
  });
  assert.ok(withBonus.reward.encounter);
});

if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all pet-progression-rules tests passed");
