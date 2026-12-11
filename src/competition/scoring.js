const { FINAL_RACE_POINTS } = require('../config/constants');

/**
 * Pure competition scoring & standings calculation.
 * Rules:
 * - Chat: 1 valid message = 1 chat point
 * - Voice: 1 min (60s) eligible = 1 voice point; full cam (unmuted + undeafened) = x2
 *   (voiceCamDuration is a subset of voiceDuration -> effectiveVoiceSeconds = voiceDuration + voiceCamDuration)
 * - Voice Race: Top 1 = 5đ, Top 2 = 3đ, Top 3 = 1đ final
 * - Chat Race: Top 1 = 5đ, Top 2 = 3đ, Top 3 = 1đ final
 * - Top Final: sorted by (chatFinalPoints + voiceFinalPoints) descending
 */
function calculateCompetitionStandings(entries) {
  const users = (entries || []).map(item => {
    const messageCount = Math.max(0, Number(item.messageCount || 0));
    const voiceDuration = Math.max(0, Number(item.voiceDuration || 0));
    const voiceCamDuration = Math.min(voiceDuration, Math.max(0, Number(item.voiceCamDuration || 0)));
    const effectiveVoiceSeconds = voiceDuration + voiceCamDuration;
    const voicePoints = Math.floor(effectiveVoiceSeconds / 60);
    const chatPoints = messageCount;

    return {
      userId: item.userId,
      username: item.username || 'Unknown',
      messageCount,
      voiceDuration,
      voiceCamDuration,
      effectiveVoiceSeconds,
      chatPoints,
      voicePoints,
      chatFinalPoints: 0,
      voiceFinalPoints: 0,
      totalFinal: 0
    };
  });

  const voiceBoard = users
    .filter(u => u.voicePoints > 0)
    .sort((a, b) =>
      b.voicePoints - a.voicePoints ||
      b.effectiveVoiceSeconds - a.effectiveVoiceSeconds ||
      b.chatPoints - a.chatPoints ||
      a.userId.localeCompare(b.userId)
    );

  const chatBoard = users
    .filter(u => u.chatPoints > 0)
    .sort((a, b) =>
      b.chatPoints - a.chatPoints ||
      b.voicePoints - a.voicePoints ||
      b.effectiveVoiceSeconds - a.effectiveVoiceSeconds ||
      a.userId.localeCompare(b.userId)
    );

  const topVoice = voiceBoard.slice(0, FINAL_RACE_POINTS.length);
  topVoice.forEach((user, idx) => {
    user.voiceFinalPoints = FINAL_RACE_POINTS[idx];
  });

  const topChat = chatBoard.slice(0, FINAL_RACE_POINTS.length);
  topChat.forEach((user, idx) => {
    user.chatFinalPoints = FINAL_RACE_POINTS[idx];
  });

  for (const user of users) {
    user.totalFinal = user.chatFinalPoints + user.voiceFinalPoints;
  }

  const finalBoard = users
    .filter(u => u.totalFinal > 0)
    .sort((a, b) =>
      b.totalFinal - a.totalFinal ||
      (b.chatPoints + b.voicePoints) - (a.chatPoints + a.voicePoints) ||
      b.voicePoints - a.voicePoints ||
      b.chatPoints - a.chatPoints ||
      a.userId.localeCompare(b.userId)
    );

  const topFinal = finalBoard.slice(0, 3);

  return {
    users,
    voiceBoard,
    chatBoard,
    finalBoard,
    topVoice,
    topChat,
    topFinal
  };
}

module.exports = {
  calculateCompetitionStandings
};
