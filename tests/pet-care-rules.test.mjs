// tests/pet-care-rules.test.mjs
// Contract for the pure pet care rules module (Task 2).

import assert from "node:assert/strict";

import {
  CARE_ACTIONS,
  CARE_LIMITS,
  applyCareAction,
  careSummary,
  createDefaultCareState,
  decayCareState,
  evaluatePetStatuses,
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

const HOUR = 60 * 60 * 1000;

function pick(obj, keys) {
  return keys.map((key) => obj[key]);
}

test("CARE_LIMITS exposes the documented limits", () => {
  assert.deepEqual(CARE_LIMITS, { min: 0, max: 100, maxOfflineMs: 24 * HOUR });
});

test("CARE_ACTIONS lists exactly the six care actions", () => {
  assert.deepEqual(Object.keys(CARE_ACTIONS).sort(), ["clean", "pet", "petEgg", "play", "rest", "snack"]);
});

test("createDefaultCareState returns the documented initial values", () => {
  const state = createDefaultCareState("p1", 1000);
  assert.deepEqual(pick(state, ["satiety", "mood", "energy", "hygiene", "bond"]), [72, 70, 80, 75, 0]);
  assert.equal(state.partnerId, "p1");
  assert.equal(state.lastDecayAt, 1000);
  assert.equal(state.updatedAt, 1000);
  assert.deepEqual(state.cooldowns, { snack: 0, play: 0, clean: 0, rest: 0, petEgg: 0, pet: 0 });
  assert.deepEqual(state.burstUses, { snack: 0, play: 0 });
});

test("decay caps 48 hours offline to 24 hours and never lowers bond", () => {
  const state = { ...createDefaultCareState("p1", 0), bond: 12 };
  const decayed = decayCareState(state, 48 * HOUR);
  assert.deepEqual(pick(decayed, ["satiety", "mood", "energy", "hygiene", "bond"]), [72 - 48 / 1.8, 50, 100, 75 - 24 / 1.8, 12]);
  assert.equal(decayed.lastDecayAt, 48 * HOUR);
  // original object untouched
  assert.deepEqual(pick(state, ["satiety", "mood", "energy", "hygiene", "bond"]), [72, 70, 80, 75, 12]);
});

test("1.8 hours causes one old hour of decay and energy recovers 1.4 times as fast", () => {
  const state = createDefaultCareState("p1", 0);
  const after = decayCareState(state, 1.8 * HOUR);
  assert.deepEqual(pick(after, ["satiety", "mood", "hygiene"]), [70, 68.5, 74]);
  assert.ok(Math.abs(after.energy - (80 + 3 * 1.4 * 1.8)) < 1e-9);
  const low = { ...state, satiety: 1, mood: 1, hygiene: 0.5 };
  const floored = decayCareState(low, 24 * HOUR);
  assert.deepEqual(pick(floored, ["satiety", "mood", "hygiene"]), [0, 0, 0]);
});

test("decay with an earlier timestamp changes nothing", () => {
  const state = createDefaultCareState("p1", 5000);
  const result = decayCareState(state, 1000);
  assert.deepEqual(pick(result, ["satiety", "mood", "energy", "hygiene", "bond"]), [72, 70, 80, 75, 0]);
});

test("snack allows four uses, then enters a 10 minute cooldown", () => {
  const state = createDefaultCareState("p1", 0);
  const first = applyCareAction(state, "snack", 60_000);
  assert.equal(first.ok, true);
  assert.deepEqual(pick(first.state, ["satiety", "mood"]), [82, 72]);
  assert.equal(first.state.cooldowns.snack, 0);
  assert.equal(first.state.burstUses.snack, 1);
  assert.equal(first.state.updatedAt, 60_000);

  const second = applyCareAction(first.state, "snack", 61_000);
  const third = applyCareAction(second.state, "snack", 62_000);
  const fourth = applyCareAction(third.state, "snack", 63_000);
  assert.deepEqual([second.ok, third.ok, fourth.ok], [true, true, true]);
  assert.deepEqual(pick(fourth.state, ["satiety", "mood"]), [100, 78]);
  assert.equal(fourth.state.cooldowns.snack, 63_000 + 10 * 60 * 1000);
  assert.equal(fourth.state.burstUses.snack, 0);

  const refused = applyCareAction(fourth.state, "snack", 64_000);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "cooldown");
  // original object untouched
  assert.deepEqual(pick(state, ["satiety", "mood"]), [72, 70]);
  assert.equal(state.cooldowns.snack, 0);
  assert.equal(state.burstUses.snack, 0);
});

test("snack clamps satiety at 100", () => {
  const state = { ...createDefaultCareState("p1", 0), satiety: 98 };
  const result = applyCareAction(state, "snack", 0);
  assert.equal(result.ok, true);
  assert.equal(result.state.satiety, 100);
});

test("an action during its cooldown is rejected without modifying the original state", () => {
  const state = createDefaultCareState("p1", 0);
  let current = state;
  for (let i = 0; i < 4; i += 1) {
    const result = applyCareAction(current, "snack", i);
    assert.equal(result.ok, true);
    current = result.state;
  }
  const refused = applyCareAction(current, "snack", 5 * 60 * 1000);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "cooldown");
  assert.equal(refused.state, current);
  assert.deepEqual(pick(current, ["satiety", "mood"]), [100, 78]);
});

test("play requires at least 20 energy", () => {
  const state = { ...createDefaultCareState("p1", 0), energy: 19 };
  const result = applyCareAction(state, "play", 0);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "low-energy");
  assert.equal(result.state, state);
  const okState = { ...state, energy: 20 };
  const played = applyCareAction(okState, "play", 0);
  assert.equal(played.ok, true);
  assert.deepEqual(pick(played.state, ["mood", "bond", "energy"]), [82, 4, 10]);
  assert.equal(played.state.cooldowns.play, 0);
  assert.equal(played.state.burstUses.play, 1);

  let current = createDefaultCareState("p1", 0);
  for (let i = 0; i < 3; i += 1) {
    const result = applyCareAction(current, "play", i);
    assert.equal(result.ok, true);
    current = result.state;
  }
  assert.equal(current.energy, 50);
  assert.equal(current.cooldowns.play, 2 + 8 * 60 * 1000);
  assert.equal(current.burstUses.play, 0);
});

test("clean restores hygiene to 100 and grants +3 bond only when hygiene was below 50", () => {
  const dirty = { ...createDefaultCareState("p1", 0), hygiene: 40, bond: 3 };
  const dirtyResult = applyCareAction(dirty, "clean", 0);
  assert.equal(dirtyResult.ok, true);
  assert.deepEqual(pick(dirtyResult.state, ["hygiene", "bond"]), [100, 6]);
  assert.equal(dirtyResult.state.cooldowns.clean, 10 * 60 * 1000);

  const tidy = { ...createDefaultCareState("p1", 0), hygiene: 50, bond: 3 };
  const tidyResult = applyCareAction(tidy, "clean", 0);
  assert.equal(tidyResult.ok, true);
  assert.deepEqual(pick(tidyResult.state, ["hygiene", "bond"]), [100, 3]);
});

test("rest restores +25 energy, costs 2 satiety and uses a 15 minute cooldown", () => {
  const state = { ...createDefaultCareState("p1", 0), energy: 30 };
  const result = applyCareAction(state, "rest", 0);
  assert.equal(result.ok, true);
  assert.deepEqual(pick(result.state, ["energy", "satiety"]), [55, 70]);
  assert.equal(result.state.cooldowns.rest, 15 * 60 * 1000);
});

test("petEgg only works while context.stage is 0", () => {
  const state = createDefaultCareState("p1", 0);
  const egg = applyCareAction(state, "petEgg", 0, { stage: 0 });
  assert.equal(egg.ok, true);
  assert.equal(egg.state.bond, 6);
  assert.equal(egg.state.cooldowns.petEgg, 5 * 60 * 1000);

  const hatched = applyCareAction(state, "petEgg", 0, { stage: 1 });
  assert.equal(hatched.ok, false);
  assert.equal(hatched.reason, "wrong-stage");
  assert.equal(hatched.state, state);

  const missing = applyCareAction(state, "petEgg", 0);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "wrong-stage");
});

test("pet works at any stage, grants bond and mood, and uses a 3 minute cooldown", () => {
  const state = { ...createDefaultCareState("p1", 0), bond: 1, mood: 40 };
  const first = applyCareAction(state, "pet", 0);
  assert.equal(first.ok, true);
  assert.deepEqual(pick(first.state, ["bond", "mood"]), [5, 41]);
  assert.equal(first.state.cooldowns.pet, 3 * 60 * 1000);

  const again = applyCareAction(first.state, "pet", 60 * 1000);
  assert.equal(again.ok, false);
  assert.equal(again.reason, "cooldown");
});

test("an unknown action is rejected without touching the state", () => {
  const state = createDefaultCareState("p1", 0);
  const result = applyCareAction(state, "dance", 0);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "unknown-action");
  assert.equal(result.state, state);
});

test("careSummary reports a mood label and attention flag", () => {
  const fresh = careSummary(createDefaultCareState("p1", 0));
  assert.equal(typeof fresh.moodLabel, "string");
  assert.equal(fresh.needsAttention, false);

  const neglected = careSummary({ ...createDefaultCareState("p1", 0), satiety: 10, mood: 5 });
  assert.equal(neglected.needsAttention, true);
});

test("evaluatePetStatuses covers weak (4-low), sick, single debuffs, radiant, bonded, and decay/action modifiers", () => {
  const base = createDefaultCareState("p1", 0);

  // 1. 羸弱（四项全低）
  const weakState = { ...base, satiety: 10, mood: 10, energy: 22, hygiene: 10 };
  const weakEv = evaluatePetStatuses(weakState);
  assert.equal(weakEv.flags.weak, true);
  assert.equal(weakEv.xpMultiplier, 0.75);
  assert.equal(weakEv.blockVisitors, true);
  assert.equal(weakEv.blockPlay.reason, "weak");
  assert.equal(weakEv.blockExpedition.reason, "weak");
  assert.equal(careSummary(weakState).moodLabel, "羸弱");
  assert.equal(applyCareAction(weakState, "play", 0).reason, "weak");

  // 2. 饿肚子拦截玩耍，闹别扭拦截清洁亲密加成
  const hungry = { ...base, satiety: 20 };
  assert.equal(applyCareAction(hungry, "play", 0).reason, "hungry");
  const grumpyDirty = { ...base, mood: 15, hygiene: 20, bond: 5 };
  const cleaned = applyCareAction(grumpyDirty, "clean", 0);
  assert.equal(cleaned.ok, true);
  assert.equal(cleaned.state.bond, 5, "grumpy mood blocks extra bond from clean");

  // 3. 脏兮兮加速心情衰减 ×1.5，深度羁绊 (bond >= 50) 减缓衰减 ×0.8
  const dirtyDecayed = decayCareState({ ...base, hygiene: 20, mood: 50 }, 1 * HOUR);
  assert.ok(Math.abs(dirtyDecayed.mood - (50 - 1.5 * 1.5 / 1.8)) < 0.01);
  const bondedDecayed = decayCareState({ ...base, bond: 50, satiety: 80 }, 1 * HOUR);
  assert.ok(Math.abs(bondedDecayed.satiety - (80 - 2 * 0.8 / 1.8)) < 0.01);

  // 4. 元气满满 + 心意相通
  const radiant = evaluatePetStatuses({ ...base, satiety: 80, mood: 80, energy: 80, hygiene: 80, bond: 80 });
  assert.equal(radiant.flags.radiant, true);
  assert.equal(radiant.flags.bonded, true);
  assert.equal(radiant.xpMultiplier, 1.1);
  assert.ok(radiant.statuses.some((s) => s.id === "radiant" && s.tone === "buff"));
  assert.ok(radiant.statuses.some((s) => s.id === "bonded" && s.label === "心意相通"));
});

if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all pet-care-rules tests passed");
