const test = require('node:test');
const assert = require('node:assert/strict');

const { calculateCompetitionStandings } = require('../../src/competition/scoring');
const { getNowParts } = require('../../src/competition/dateHelper');
const { computeCheckUserStats } = require('../../src/commands/utility/checkuser');
const { shouldTriggerMonthlyFinalize } = require('../../src/competition/monthlySettlement');
const { isMessageChannelIgnored } = require('../../src/trackers/chatTracker');
const {
  isVoiceStateEligible,
  isVoiceCamBonusEligible
} = require('../../src/trackers/voiceTracker');
const { ChatAntiSpam } = require('../../src/trackers/antiSpam');
const { EventDeduplicator } = require('../../src/trackers/eventDeduplication');
const { EventProcessingQueue } = require('../../src/trackers/eventQueue');
const { formatVoiceLeaderboardCell, renderVoiceLeaderboardPng } = require('../../src/rendering/voiceLeaderboard');
const { renderChatLeaderboardPng } = require('../../src/rendering/chatLeaderboard');
const { renderCompetitionFinalCard } = require('../../src/rendering/competitionCard');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

test('calculateCompetitionStandings applies chat 1pt, voice 1pt/min + cam x2, and 5/3/1 Final scoring', () => {
  const result = calculateCompetitionStandings([
    { userId: 'u1', username: 'Alice', messageCount: 100, voiceDuration: 600, voiceCamDuration: 0 },      // 100 chat (5 final), 10 voice
    { userId: 'u2', username: 'Bob', messageCount: 50, voiceDuration: 1200, voiceCamDuration: 1200 },    // 50 chat (3 final), (1200+1200)/60 = 40 voice (5 final) -> 8 final
    { userId: 'u3', username: 'Charlie', messageCount: 10, voiceDuration: 1800, voiceCamDuration: 0 }     // 10 chat (1 final), 30 voice (3 final) -> 4 final
  ]);

  assert.equal(result.topVoice[0].userId, 'u2');
  assert.equal(result.topVoice[0].voicePoints, 40);
  assert.equal(result.topVoice[1].userId, 'u3');
  assert.equal(result.topVoice[2].userId, 'u1');

  assert.equal(result.topChat[0].userId, 'u1');
  assert.equal(result.topChat[1].userId, 'u2');
  assert.equal(result.topChat[2].userId, 'u3');

  assert.equal(result.topFinal[0].userId, 'u2');
  assert.equal(result.topFinal[0].totalFinal, 8);
  assert.equal(result.topFinal[1].userId, 'u1');
  assert.equal(result.topFinal[1].totalFinal, 6);
  assert.equal(result.topFinal[2].userId, 'u3');
  assert.equal(result.topFinal[2].totalFinal, 4);
});

test('voice eligibility and cam bonus match all 4 Discord audio/video rules + No Racing + AFK', () => {
  const makeVoiceState = overrides => ({
    channelId: 'voice-1',
    selfMute: false,
    serverMute: false,
    selfDeaf: false,
    serverDeaf: false,
    selfVideo: false,
    member: { user: { bot: false }, roles: { cache: new Set() } },
    guild: { afkChannelId: 'afk-room' },
    ...overrides
  });

  // 1. Cam OFF, Mic ON, Speaker ON -> x1 (eligible, no cam)
  const s1 = makeVoiceState({ selfVideo: false, selfMute: false, selfDeaf: false });
  assert.equal(isVoiceStateEligible(s1), true);
  assert.equal(isVoiceCamBonusEligible(s1), false);

  // 2. Cam ON, Mic OFF, Speaker ON -> x1 (eligible, no cam bonus)
  const s2 = makeVoiceState({ selfVideo: true, selfMute: true, selfDeaf: false });
  assert.equal(isVoiceStateEligible(s2), true);
  assert.equal(isVoiceCamBonusEligible(s2), false);

  // 3. Cam ON, Mic ON, Speaker ON -> x2 (eligible + cam bonus)
  const s3 = makeVoiceState({ selfVideo: true, selfMute: false, selfDeaf: false });
  assert.equal(isVoiceStateEligible(s3), true);
  assert.equal(isVoiceCamBonusEligible(s3), true);

  // 4. Mic OFF, Speaker OFF (deafened) -> 0 (not eligible even with cam)
  const s4 = makeVoiceState({ selfVideo: true, selfMute: true, selfDeaf: true });
  assert.equal(isVoiceStateEligible(s4), false);
  assert.equal(isVoiceCamBonusEligible(s4), false);

  // AFK channel -> 0
  assert.equal(isVoiceStateEligible(makeVoiceState({ channelId: 'afk-room' })), false);

  // No Racing role -> 0
  const noRacing = makeVoiceState({
    selfVideo: true,
    member: { user: { bot: false }, roles: { cache: new Set(['1578425612467707956']) } }
  });
  assert.equal(isVoiceStateEligible(noRacing), false);
});

test('isMessageChannelIgnored excludes #bot-owo, #spam-bot, and threads inside them', () => {
  const ignored = new Set(['1307136276658520114', '1307136198929809509']);

  assert.equal(isMessageChannelIgnored({ channelId: '1307136276658520114' }, ignored), true);
  assert.equal(isMessageChannelIgnored({ channelId: '1307136198929809509' }, ignored), true);
  assert.equal(
    isMessageChannelIgnored({ channelId: 'thread-99', channel: { parentId: '1307136198929809509' } }, ignored),
    true
  );
  assert.equal(isMessageChannelIgnored({ channelId: 'chat-all-1' }, ignored), false);
});

test('ChatAntiSpam enforces 4 messages per 10s sliding window', () => {
  const antiSpam = new ChatAntiSpam({ threshold: 4, windowMs: 10_000 });
  const t0 = 5_000_000;

  assert.equal(antiSpam.checkAndRecord('g1', 'u1', t0).allowed, true);
  assert.equal(antiSpam.checkAndRecord('g1', 'u1', t0 + 1000).allowed, true);
  assert.equal(antiSpam.checkAndRecord('g1', 'u1', t0 + 2000).allowed, true);
  assert.equal(antiSpam.checkAndRecord('g1', 'u1', t0 + 3000).allowed, true);

  const fifth = antiSpam.checkAndRecord('g1', 'u1', t0 + 4000);
  assert.equal(fifth.allowed, false);
  assert.equal(fifth.remainingCooldownMs, 6000);

  // After 10s from t0, next message succeeds
  assert.equal(antiSpam.checkAndRecord('g1', 'u1', t0 + 10_001).allowed, true);
});

test('EventDeduplicator and EventProcessingQueue serialize per-lane tasks and drop duplicates', async () => {
  const dedupe = new EventDeduplicator({ ttlMs: 1000, maxEntries: 10 });
  assert.equal(dedupe.claim('m:1', 100), true);
  assert.equal(dedupe.claim('m:1', 500), false);
  assert.equal(dedupe.claim('m:1', 1200), true);

  const queue = new EventProcessingQueue();
  const order = [];

  await Promise.all([
    queue.enqueue('user:1', async () => {
      await new Promise(r => setTimeout(r, 20));
      order.push('a1');
    }, { dedupeKey: 'ev:1' }),
    queue.enqueue('user:1', async () => {
      order.push('a2');
    }, { dedupeKey: 'ev:1' }),
    queue.enqueue('user:1', async () => {
      order.push('a3');
    }, { dedupeKey: 'ev:2' })
  ]);

  assert.deepEqual(order, ['a1', 'a3']);
  assert.equal(queue.getStats().deduplicated, 1);

  queue.stopAccepting();
  const dropped = await queue.enqueue('user:1', async () => 'never');
  assert.equal(dropped.reason, 'shutting_down');
});

test('getNowParts resolves Asia/Ho_Chi_Minh date, monthKey, and leap-year lastDayOfMonth accurately', () => {
  // 2024-02-29 23:59:00 UTC+7 = 2024-02-29T16:59:00Z
  const leapFeb = getNowParts(new Date('2024-02-29T16:59:00Z'), 'Asia/Ho_Chi_Minh');
  assert.equal(leapFeb.dateStr, '2024-02-29');
  assert.equal(leapFeb.lastDayOfMonth, 29);
  assert.equal(leapFeb.hour, 23);
  assert.equal(leapFeb.minute, 59);

  // 2026-12-31 23:59:00 UTC+7 = 2026-12-31T16:59:00Z
  const decEnd = getNowParts(new Date('2026-12-31T16:59:00Z'), 'Asia/Ho_Chi_Minh');
  assert.equal(decEnd.monthKey, '2026-12');
  assert.equal(decEnd.day, 31);
  assert.equal(decEnd.lastDayOfMonth, 31);
});

test('PNG renderers produce valid PNG buffers and preserve Total / No-cam / On-cam format', async () => {
  const voiceCell = formatVoiceLeaderboardCell({ voiceDuration: 5400, voiceCamDuration: 1800 });
  assert.equal(voiceCell.valueText, 'Tổng: 1h 30m');
  assert.equal(voiceCell.subValueText, 'Không cam: 1h 0m • On cam: 30m');

  const chatBuf = await renderChatLeaderboardPng({
    subtitle: 'Tháng 12 • TEST',
    entries: [{ userId: '1', username: 'Alice', chatPoints: 250 }]
  });
  assert.equal(Buffer.isBuffer(chatBuf), true);
  assert.deepEqual(chatBuf.subarray(0, 4), PNG_MAGIC);

  const voiceBuf = await renderVoiceLeaderboardPng({
    subtitle: 'Tháng 12 • TEST',
    entries: [{ userId: '1', username: 'Bob', voiceDuration: 5400, voiceCamDuration: 1800 }]
  });
  assert.equal(Buffer.isBuffer(voiceBuf), true);
  assert.deepEqual(voiceBuf.subarray(0, 4), PNG_MAGIC);

  const finalBuf = await renderCompetitionFinalCard({
    monthNumber: 12,
    topFinal: [{
      userId: '1',
      username: 'Bob',
      totalFinal: 8,
      chatFinalPoints: 3,
      voiceFinalPoints: 5,
      messageCount: 50,
      voiceDuration: 5400,
      voiceCamDuration: 1800
    }]
  });
  assert.equal(Buffer.isBuffer(finalBuf), true);
  assert.deepEqual(finalBuf.subarray(0, 4), PNG_MAGIC);
});

test('computeCheckUserStats reflects accurate chatFinalPoints/voiceFinalPoints and pauses No Racing', () => {
  const standings = calculateCompetitionStandings([
    { userId: 'u1', username: 'Leader', messageCount: 200, voiceDuration: 3600, voiceCamDuration: 1800 }
  ]);

  const activeStats = computeCheckUserStats({
    targetUserId: 'u1',
    timeframe: 'month',
    isExcluded: false,
    standings
  });
  assert.equal(activeStats.chatPoints, 200);
  assert.equal(activeStats.finalChatPoints, 5);
  assert.equal(activeStats.finalVoicePoints, 5);
  assert.equal(activeStats.totalFinalPoints, 10);
  assert.equal(activeStats.voiceNormalDuration, 1800);
  assert.equal(activeStats.voiceCamDuration, 1800);

  const pausedStats = computeCheckUserStats({
    targetUserId: 'u1',
    timeframe: 'month',
    isExcluded: true,
    standings
  });
  assert.equal(pausedStats.chatPoints, 0);
  assert.equal(pausedStats.voiceDuration, 0);
  assert.equal(pausedStats.totalFinalPoints, 0);
});

test('shouldTriggerMonthlyFinalize fires only at >= 23:59 on last day or after missed month rollover', () => {
  const state = { activeMonth: '2026-12', lastAnnouncedMonth: null };
  assert.equal(
    shouldTriggerMonthlyFinalize(state, { monthKey: '2026-12', day: 31, lastDayOfMonth: 31, hour: 23, minute: 58 }, 23, 59),
    false
  );
  assert.equal(
    shouldTriggerMonthlyFinalize(state, { monthKey: '2026-12', day: 31, lastDayOfMonth: 31, hour: 23, minute: 59 }, 23, 59),
    true
  );
  assert.equal(
    shouldTriggerMonthlyFinalize(state, { monthKey: '2027-01', day: 1, lastDayOfMonth: 31, hour: 0, minute: 5 }, 23, 59),
    true
  );
  assert.equal(
    shouldTriggerMonthlyFinalize({ activeMonth: '2026-12', lastAnnouncedMonth: '2026-12' }, { monthKey: '2026-12', day: 31, lastDayOfMonth: 31, hour: 23, minute: 59 }, 23, 59),
    false
  );
});
