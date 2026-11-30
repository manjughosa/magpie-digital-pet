// lib/pet.care-rules.mjs
// Pure care rules for the Magpie digital pet: decay, actions, summary.
// No database access, no Date.now(); every timestamp comes from the caller
// and every function returns a new state object.

export const CARE_LIMITS = { min: 0, max: 100, maxOfflineMs: 24 * 60 * 60 * 1000 };

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export const CARE_ACTIONS = {
  snack: { cooldownMs: 10 * MINUTE, usesBeforeCooldown: 4, effects: { satiety: 10, mood: 2 } },
  play: { cooldownMs: 8 * MINUTE, usesBeforeCooldown: 3, minEnergy: 20, effects: { mood: 12, bond: 4, energy: -10 } },
  clean: { cooldownMs: 10 * MINUTE, setHygiene: 100, bondBonusBelowHygiene: 50, bondBonus: 3 },
  rest: { cooldownMs: 15 * MINUTE, effects: { energy: 25, satiety: -2 } },
  petEgg: { cooldownMs: 5 * MINUTE, stageOnly: 0, effects: { bond: 6 } },
  // 页面画布抚摸：任何阶段都可以，亲密为主、心情为辅。
  pet: { cooldownMs: 3 * MINUTE, effects: { bond: 4, mood: 1 } },
};

// Per-hour drift while time passes; bond never decays.
const DECAY_PER_HOUR = { satiety: -2, mood: -1.5, energy: 3, hygiene: -1 };

function clamp(value) {
  if (value < CARE_LIMITS.min) return CARE_LIMITS.min;
  if (value > CARE_LIMITS.max) return CARE_LIMITS.max;
  return value;
}

export function createDefaultCareState(partnerId, nowMs) {
  return {
    partnerId,
    satiety: 72,
    mood: 70,
    energy: 80,
    hygiene: 75,
    bond: 0,
    cooldowns: { snack: 0, play: 0, clean: 0, rest: 0, petEgg: 0, pet: 0 },
    burstUses: { snack: 0, play: 0 },
    lastDecayAt: nowMs,
    updatedAt: nowMs,
  };
}

export function decayCareState(state, nowMs) {
  const elapsed = Math.max(0, nowMs - state.lastDecayAt);
  const capped = Math.min(elapsed, CARE_LIMITS.maxOfflineMs);
  const hours = capped / HOUR;
  const bondFactor = (state.bond ?? 0) >= 50 ? 0.8 : 1;
  const dirtyMoodFactor = (state.hygiene ?? 100) < 25 ? 1.5 : 1;
  // The decay amount is capped at 24h, but the clock always advances to nowMs
  // so the skipped time is never decayed twice.
  return {
    ...state,
    satiety: clamp(state.satiety + DECAY_PER_HOUR.satiety * bondFactor * hours),
    mood: clamp(state.mood + DECAY_PER_HOUR.mood * bondFactor * dirtyMoodFactor * hours),
    energy: clamp(state.energy + DECAY_PER_HOUR.energy * hours),
    hygiene: clamp(state.hygiene + DECAY_PER_HOUR.hygiene * bondFactor * hours),
    cooldowns: { ...state.cooldowns },
    burstUses: { ...state.burstUses },
    lastDecayAt: state.lastDecayAt + elapsed,
    updatedAt: nowMs,
  };
}

export function evaluatePetStatuses(state = {}) {
  const satiety = Number(state.satiety ?? 72);
  const mood = Number(state.mood ?? 70);
  const energy = Number(state.energy ?? 80);
  const hygiene = Number(state.hygiene ?? 75);
  const bond = Number(state.bond ?? 0);

  const isWeak = satiety < 25 && mood < 25 && energy < 25 && hygiene < 25;
  const lowUnder20 = [satiety, mood, energy, hygiene].filter((v) => v < 20).length;
  const isSick = !isWeak && (lowUnder20 >= 2 || hygiene < 10);
  const isHungry = satiety < 25;
  const isGrumpy = mood < 25;
  const isDirty = hygiene < 25;
  const isSleepy = energy < 20;
  const isRadiant = satiety >= 75 && mood >= 75 && energy >= 75 && hygiene >= 75;
  const isBonded = bond >= 50;

  const statuses = [];
  if (isWeak) {
    statuses.push({
      id: "weak",
      label: "羸弱",
      tone: "severe",
      tip: "四项状态全低！无法玩耍与探险，经验效率 ×0.75，伙伴暂不串门，快全方位照顾它。",
    });
  } else if (isSick) {
    statuses.push({
      id: "sick",
      label: "发蔫",
      tone: "severe",
      tip: "多项指标过低或太脏：无法玩耍与探险，经验效率 ×0.85，补回短板即可恢复。",
    });
  }
  if (isHungry) {
    statuses.push({
      id: "hungry",
      label: "饿肚子",
      tone: "debuff",
      tip: "饱食 < 25：没力气玩耍或探险，先喂点心垫垫肚子。",
    });
  }
  if (isGrumpy) {
    statuses.push({
      id: "grumpy",
      label: "闹别扭",
      tone: "debuff",
      tip: "心情 < 25：探险碎片 -25%，清洁不加亲密，经验效率 ×0.90，陪它玩耍或摸摸哄开心。",
    });
  }
  if (isDirty) {
    statuses.push({
      id: "dirty",
      label: "脏兮兮",
      tone: "debuff",
      tip: "清洁 < 25：心情衰减加速 ×1.5，其他伙伴暂不来串门，快给它清洁。",
    });
  }
  if (isSleepy) {
    statuses.push({
      id: "sleepy",
      label: "犯困",
      tone: "debuff",
      tip: "精力 < 20：太困了，无法玩耍与探险，先休息一下。",
    });
  }
  if (isRadiant) {
    statuses.push({
      id: "radiant",
      label: "元气满满",
      tone: "buff",
      tip: "四项状态均 ≥ 75！探险额外 +1 碎片，经验效率 ×1.10，小伙伴更爱来串门。",
    });
  }
  if (isBonded) {
    statuses.push({
      id: "bonded",
      label: bond >= 80 ? "心意相通" : "深度羁绊",
      tone: "buff",
      tip: bond >= 80
        ? "亲密 ≥ 80：状态衰减减缓 20%，探险额外 +1 碎片。"
        : "亲密 ≥ 50：状态衰减减缓 20%。",
    });
  }

  const xpMultiplier = isWeak ? 0.75 : isSick ? 0.85 : isGrumpy ? 0.9 : isRadiant ? 1.1 : 1;
  const blockVisitors = isDirty || isWeak;

  let blockPlay = { blocked: false, reason: null, message: null };
  if (energy < 20) {
    blockPlay = { blocked: true, reason: "low-energy", message: "它现在太困了，先休息一下。" };
  } else if (isWeak) {
    blockPlay = { blocked: true, reason: "weak", message: "它现在太虚弱了（羸弱），先喂食、清洁并休息一下。" };
  } else if (isSick) {
    blockPlay = { blocked: true, reason: "sick", message: "它现在有点发蔫，先把偏低的状态补起来再玩吧。" };
  } else if (isHungry) {
    blockPlay = { blocked: true, reason: "hungry", message: "它饿着肚子没力气玩，先喂点心吧。" };
  }

  let blockExpedition = { blocked: false, reason: null, message: null };
  if (energy < 15) {
    blockExpedition = { blocked: true, reason: "low-energy", message: "它现在太困了，先休息一下。" };
  } else if (isWeak) {
    blockExpedition = { blocked: true, reason: "weak", message: "它处于「羸弱」状态，无法出门探险，先好好照顾它吧。" };
  } else if (isSick) {
    blockExpedition = { blocked: true, reason: "sick", message: "它现在有点「发蔫」，先补回偏低状态再出发吧。" };
  } else if (isHungry) {
    blockExpedition = { blocked: true, reason: "hungry", message: "它饿着肚子（饱食 < 25），先喂点心再出发探险吧。" };
  }

  return {
    statuses,
    flags: {
      weak: isWeak,
      sick: isSick,
      hungry: isHungry,
      grumpy: isGrumpy,
      dirty: isDirty,
      sleepy: isSleepy,
      radiant: isRadiant,
      bonded: isBonded,
    },
    xpMultiplier,
    blockVisitors,
    blockPlay,
    blockExpedition,
  };
}

const ACTION_MESSAGES = {
  snack: "吃点心真开心！",
  play: "玩得好尽兴！",
  clean: "变得干干净净了。",
  rest: "好好休息了一下。",
  petEgg: "轻轻摸了摸蛋壳。",
  pet: "被摸得舒服地眯起了眼。",
};

export function applyCareAction(state, action, nowMs, context = {}) {
  const def = CARE_ACTIONS[action];
  if (!def) {
    return { ok: false, state, message: "不认识这个操作。", reason: "unknown-action" };
  }
  if ((state.cooldowns[action] ?? 0) > nowMs) {
    return { ok: false, state, message: "还在冷却中，稍等一会儿吧。", reason: "cooldown" };
  }
  if (def.stageOnly !== undefined && context.stage !== def.stageOnly) {
    return { ok: false, state, message: "只有蛋阶段才能这样做。", reason: "wrong-stage" };
  }
  if (def.minEnergy !== undefined && state.energy < def.minEnergy) {
    return { ok: false, state, message: "它现在太困了，先休息一下。", reason: "low-energy" };
  }
  if (action === "play") {
    const ev = evaluatePetStatuses(state);
    if (ev.blockPlay.blocked) {
      return { ok: false, state, message: ev.blockPlay.message, reason: ev.blockPlay.reason };
    }
  }

  const next = {
    ...state,
    cooldowns: { ...state.cooldowns },
    burstUses: { ...state.burstUses },
    updatedAt: nowMs,
  };
  if (def.effects) {
    for (const [key, delta] of Object.entries(def.effects)) {
      next[key] = clamp(next[key] + delta);
    }
  }
  if (def.setHygiene !== undefined) {
    if (state.hygiene < def.bondBonusBelowHygiene && state.mood >= 25) {
      next.bond = clamp(next.bond + def.bondBonus);
    }
    next.hygiene = def.setHygiene;
  }
  if (def.usesBeforeCooldown !== undefined) {
    const used = (state.burstUses?.[action] ?? 0) + 1;
    if (used >= def.usesBeforeCooldown) {
      next.cooldowns[action] = nowMs + def.cooldownMs;
      next.burstUses[action] = 0;
    } else {
      next.cooldowns[action] = 0;
      next.burstUses[action] = used;
    }
  } else {
    next.cooldowns[action] = nowMs + def.cooldownMs;
  }
  return { ok: true, state: next, message: ACTION_MESSAGES[action] };
}

export function careSummary(state) {
  const ev = evaluatePetStatuses(state);
  const score = (state.satiety + state.mood + state.energy + state.hygiene) / 4;
  const moodLabel = ev.flags.weak
    ? "羸弱"
    : score >= 75
      ? "神采奕奕"
      : score >= 50
        ? "状态不错"
        : score >= 25
          ? "有点没精神"
          : "需要照顾";
  const needsAttention = [state.satiety, state.mood, state.energy, state.hygiene].some((v) => v < 25);
  return {
    moodLabel,
    needsAttention,
    statuses: ev.statuses,
    xpMultiplier: ev.xpMultiplier,
    blockVisitors: ev.blockVisitors,
    blockPlay: ev.blockPlay,
    blockExpedition: ev.blockExpedition,
  };
}

// --- Expeditions, daily goals and achievements (Task 3) ---

// 碎片产出：原始 3 / 8 / 15，整体 ×1.2 后取整 → 4 / 10 / 18
// 亲密加成：全部获取渠道统一 +1 → 4 / 5 / 6
export const EXPEDITIONS = {
  patrol: { durationMs: 300_000, fragments: 4, bond: 4 },
  field: { durationMs: 900_000, fragments: 10, bond: 5 },
  night: { durationMs: 1_800_000, fragments: 18, bond: 6 },
};

const EXPEDITION_ENERGY_COST = 10;
const EXPEDITION_MIN_ENERGY = 15;

const EXPEDITION_NOTES = [
  "它在草丛里发现了一枚闪闪发光的数据碎片。",
  "它对着路过的比特兽友好地打了个招呼。",
  "它在数据原野上滚了一圈，浑身都是静电。",
  "它找到了一条捷径，得意地绕着你转圈。",
  "它捡到了一段奇怪的代码，看起来像藏宝图。",
  "它在夜里看到了流星，悄悄许了个愿。",
];

export function startExpedition({ careState, activeExpedition, kind, nowMs }) {
  const def = EXPEDITIONS[kind];
  if (!def) {
    return { ok: false, careState, reason: "unknown-expedition" };
  }
  if (activeExpedition && activeExpedition.status === "running") {
    return { ok: false, careState, reason: "expedition-active" };
  }
  if (careState.energy < EXPEDITION_MIN_ENERGY) {
    return { ok: false, careState, reason: "low-energy", message: "它现在太困了，先休息一下。" };
  }
  const ev = evaluatePetStatuses(careState);
  if (ev.blockExpedition.blocked) {
    return { ok: false, careState, reason: ev.blockExpedition.reason, message: ev.blockExpedition.message };
  }
  const nextState = {
    ...careState,
    cooldowns: { ...careState.cooldowns },
    energy: clamp(careState.energy - EXPEDITION_ENERGY_COST),
    updatedAt: nowMs,
  };
  const expedition = {
    expeditionId: `exp-${careState.partnerId}-${nowMs}`,
    partnerId: careState.partnerId,
    kind,
    status: "running",
    startedAt: nowMs,
    endsAt: nowMs + def.durationMs,
  };
  return { ok: true, careState: nextState, expedition };
}

export function claimExpedition({ expedition, nowMs, random, careState }) {
  if (!expedition) {
    return { ok: false, reason: "no-expedition" };
  }
  if (expedition.status !== "running") {
    return { ok: false, reason: "already-claimed" };
  }
  if (nowMs < expedition.endsAt) {
    return { ok: false, reason: "not-finished" };
  }
  const def = EXPEDITIONS[expedition.kind];
  if (!def) {
    return { ok: false, reason: "unknown-expedition" };
  }
  const roll = typeof random === "function" ? random() : 0;
  const index = Math.min(
    EXPEDITION_NOTES.length - 1,
    Math.max(0, Math.floor(roll * EXPEDITION_NOTES.length)),
  );
  let fragments = def.fragments;
  let note = EXPEDITION_NOTES[index];
  if (careState) {
    const ev = evaluatePetStatuses(careState);
    const tags = [];
    if (ev.flags.grumpy) {
      fragments = Math.max(1, Math.round(fragments * 0.75));
      tags.push("闹别扭 -25%");
    }
    if (ev.flags.radiant) {
      fragments += 1;
      tags.push("元气满满 +1");
    }
    if ((careState.bond ?? 0) >= 80) {
      fragments += 1;
      tags.push("心意相通 +1");
    }
    if (tags.length > 0) {
      note = `${note}（${tags.join(" · ")}）`;
    }
  }
  return {
    ok: true,
    reward: { fragments, bond: def.bond, note },
  };
}

const DAILY_GOALS = [
  { id: "care", target: 2 },
  { id: "expedition", target: 1 },
  { id: "feed", target: 10 },
];

export function evaluateDailyGoals({ careEventsToday = 0, fedRequestsToday = 0, expeditionClaimsToday = 0 } = {}) {
  const progress = { care: careEventsToday, expedition: expeditionClaimsToday, feed: fedRequestsToday };
  return DAILY_GOALS.map(({ id, target }) => {
    const current = Math.max(0, progress[id] ?? 0);
    return { id, target, progress: Math.min(current, target), done: current >= target };
  });
}

export const ACHIEVEMENT_CATALOG = [
  {
    id: "first-care",
    title: "初次照料",
    desc: "完成第 1 次日常照顾",
    category: "care",
    icon: "pet",
    reward: 4,
    target: 1,
    valueOf: (m) => m.careEventCount?.total ?? 0,
  },
  {
    id: "first-clean",
    title: "焕然一新",
    desc: "给宠物完成 1 次清洁",
    category: "care",
    icon: "clean",
    reward: 4,
    target: 1,
    valueOf: (m) => m.careEventCount?.clean ?? 0,
  },
  {
    id: "first-expedition",
    title: "初次远行",
    desc: "完成第 1 次探险并领奖",
    category: "explore",
    icon: "patrol",
    reward: 6,
    target: 1,
    valueOf: (m) => m.careEventCount?.expedition ?? 0,
  },
  {
    id: "care-10",
    title: "贴心饲育员",
    desc: "累计照顾宠物 10 次",
    category: "care",
    icon: "snack",
    reward: 8,
    target: 10,
    valueOf: (m) => m.careEventCount?.total ?? 0,
  },
  {
    id: "fragments-100",
    title: "碎片收藏家",
    desc: "持有数据碎片达到 100",
    category: "collect",
    icon: "shard",
    reward: 10,
    target: 100,
    valueOf: (m) => m.fragments ?? 0,
  },
  {
    id: "first-evolution",
    title: "初次进化",
    desc: "培育出第 1 只孵化后伙伴",
    category: "evo",
    icon: "evo",
    reward: 8,
    target: 1,
    valueOf: (m) => m.evolutionCount ?? 0,
  },
  {
    id: "care-50",
    title: "金牌饲育家",
    desc: "累计照顾宠物 50 次",
    category: "care",
    icon: "pet",
    reward: 15,
    target: 50,
    valueOf: (m) => m.careEventCount?.total ?? 0,
  },
  {
    id: "expedition-10",
    title: "荒野老手",
    desc: "累计完成 10 次探险",
    category: "explore",
    icon: "field",
    reward: 15,
    target: 10,
    valueOf: (m) => m.careEventCount?.expedition ?? 0,
  },
  {
    id: "tokens-1m",
    title: "百万算力",
    desc: "累计喂食 100 万 Token",
    category: "token",
    icon: "energy",
    reward: 10,
    target: 1_000_000,
    valueOf: (m) => m.totalTokens ?? 0,
  },
  {
    id: "tokens-10m",
    title: "千万燃魂",
    desc: "累计喂食 1000 万 Token",
    category: "token",
    icon: "energy",
    reward: 18,
    target: 10_000_000,
    valueOf: (m) => m.totalTokens ?? 0,
  },
  {
    id: "tokens-100m",
    title: "亿级驯兽师",
    desc: "累计喂食 1 亿 Token",
    category: "token",
    icon: "energy",
    reward: 30,
    target: 100_000_000,
    valueOf: (m) => m.totalTokens ?? 0,
  },
  {
    id: "dex-10",
    title: "初识数码界",
    desc: "图鉴曾持有 10 种形态",
    category: "collect",
    icon: "evo",
    reward: 10,
    target: 10,
    valueOf: (m) => m.dexVisited ?? 0,
  },
  {
    id: "dex-50",
    title: "博学图鉴师",
    desc: "图鉴曾持有 50 种形态",
    category: "collect",
    icon: "evo",
    reward: 20,
    target: 50,
    valueOf: (m) => m.dexVisited ?? 0,
  },
  {
    id: "dex-100",
    title: "百兽同行",
    desc: "图鉴曾持有 100 种形态",
    category: "collect",
    icon: "evo",
    reward: 35,
    target: 100,
    valueOf: (m) => m.dexVisited ?? 0,
  },
  {
    id: "stage-ultimate",
    title: "究极降临",
    desc: "培育伙伴达到究极体（Stage 6）",
    category: "evo",
    icon: "play",
    reward: 20,
    target: 6,
    valueOf: (m) => m.maxStage ?? 0,
  },
  {
    id: "bond-max",
    title: "灵魂搭档",
    desc: "任意伙伴亲密度达到 100",
    category: "care",
    icon: "pet",
    reward: 15,
    target: 100,
    valueOf: (m) => m.maxBond ?? 0,
  },
  {
    id: "scenes-5",
    title: "栖息地收藏家",
    desc: "解锁 5 套像素场景",
    category: "collect",
    icon: "night",
    reward: 15,
    target: 5,
    valueOf: (m) => m.decorationsUnlocked ?? 0,
  },
  {
    id: "bond-lock-1",
    title: "命运牵引",
    desc: "使用 1 次羁绊定向进化锁定",
    category: "evo",
    icon: "pin",
    reward: 12,
    target: 1,
    valueOf: (m) => m.bondLocks ?? 0,
  },
];

const ACHIEVEMENT_MAP = new Map(ACHIEVEMENT_CATALOG.map((item) => [item.id, item]));

export function achievementById(id) {
  return ACHIEVEMENT_MAP.get(id) ?? null;
}

export function evaluateAchievementProgress(metrics = {}) {
  return ACHIEVEMENT_CATALOG.map((item) => {
    const raw = Number(item.valueOf(metrics) ?? 0);
    const current = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    return {
      id: item.id,
      title: item.title,
      desc: item.desc,
      category: item.category,
      icon: item.icon,
      reward: item.reward,
      current: Math.min(current, item.target),
      target: item.target,
      unlocked: current >= item.target,
    };
  });
}

export function evaluateAchievements(metrics = {}) {
  return evaluateAchievementProgress(metrics)
    .filter((item) => item.unlocked)
    .map((item) => item.id);
}
