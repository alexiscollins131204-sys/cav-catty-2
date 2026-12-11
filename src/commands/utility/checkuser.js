const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getDailyUserAggregate } = require('../../database/repositories/statsRepository');
const { getMonthNumberFromKey, formatDuration } = require('../../competition/dateHelper');
const { getCompetitionStandings } = require('../../competition/leaderboard');
const { getLiveUnsavedVoiceMap } = require('../../trackers/voiceTracker');
const { hasExcludedRole, resolveGuildMember } = require('../../core/rolePermissions');

function computeCheckUserStats({
  targetUserId,
  timeframe,
  isExcluded = false,
  standings = null,
  dailyAggregate = null,
  liveVoice = null
}) {
  if (isExcluded) {
    return {
      isExcluded: true,
      chatPoints: 0,
      voiceDuration: 0,
      voiceNormalDuration: 0,
      voiceCamDuration: 0,
      effectiveVoiceSeconds: 0,
      voicePoints: 0,
      chatRank: null,
      voiceRank: null,
      finalChatPoints: 0,
      finalVoicePoints: 0,
      totalFinalPoints: 0
    };
  }

  if (timeframe === 'month' && standings) {
    const chatIdx = standings.chatBoard.findIndex(entry => entry.userId === targetUserId);
    const voiceIdx = standings.voiceBoard.findIndex(entry => entry.userId === targetUserId);
    const chatEntry = chatIdx >= 0 ? standings.chatBoard[chatIdx] : null;
    const voiceEntry = voiceIdx >= 0 ? standings.voiceBoard[voiceIdx] : null;
    const topChatEntry = standings.topChat.find(entry => entry.userId === targetUserId);
    const topVoiceEntry = standings.topVoice.find(entry => entry.userId === targetUserId);

    const finalChatPoints = topChatEntry ? Number(topChatEntry.chatFinalPoints || 0) : 0;
    const finalVoicePoints = topVoiceEntry ? Number(topVoiceEntry.voiceFinalPoints || 0) : 0;
    const voiceDuration = voiceEntry ? voiceEntry.voiceDuration : 0;
    const voiceCamDuration = Math.min(voiceDuration, voiceEntry ? voiceEntry.voiceCamDuration : 0);

    return {
      isExcluded: false,
      chatPoints: chatEntry ? chatEntry.chatPoints : 0,
      voiceDuration,
      voiceNormalDuration: Math.max(0, voiceDuration - voiceCamDuration),
      voiceCamDuration,
      effectiveVoiceSeconds: voiceEntry ? voiceEntry.effectiveVoiceSeconds : 0,
      voicePoints: voiceEntry ? voiceEntry.voicePoints : 0,
      chatRank: chatIdx >= 0 ? chatIdx + 1 : null,
      voiceRank: voiceIdx >= 0 ? voiceIdx + 1 : null,
      finalChatPoints,
      finalVoicePoints,
      totalFinalPoints: finalChatPoints + finalVoicePoints
    };
  }

  const totalMessages = dailyAggregate?.totalMessages || 0;
  const voiceDuration = (dailyAggregate?.totalVoice || 0) + (liveVoice?.voiceSeconds || 0);
  const rawCamDuration = (dailyAggregate?.totalCam || 0) + (liveVoice?.camSeconds || 0);
  const voiceCamDuration = Math.min(voiceDuration, Math.max(0, rawCamDuration));
  const effectiveVoiceSeconds = voiceDuration + voiceCamDuration;

  return {
    isExcluded: false,
    chatPoints: totalMessages,
    voiceDuration,
    voiceNormalDuration: Math.max(0, voiceDuration - voiceCamDuration),
    voiceCamDuration,
    effectiveVoiceSeconds,
    voicePoints: Math.floor(effectiveVoiceSeconds / 60),
    chatRank: null,
    voiceRank: null,
    finalChatPoints: 0,
    finalVoicePoints: 0,
    totalFinalPoints: 0
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('checkuser')
    .setDescription('Kiểm tra điểm Chat & Voice cá nhân của một thành viên.')
    .addUserOption(option =>
      option
        .setName('user')
        .setDescription('Thành viên muốn kiểm tra (mặc định: chính bạn)')
        .setRequired(false)
    )
    .addStringOption(option =>
      option
        .setName('time')
        .setDescription('Khoảng thời gian thống kê (mặc định: Tháng này)')
        .setRequired(false)
        .addChoices(
          { name: '📆 Tháng này (Cuộc đua hiện tại)', value: 'month' },
          { name: '📅 Hôm nay', value: 'today' },
          { name: '🗓️ 7 ngày qua', value: 'week' },
          { name: '🌟 Năm nay', value: 'year' },
          { name: '🔥 Toàn thời gian', value: 'all' }
        )
    ),

  computeCheckUserStats,

  async execute(interaction) {
    await interaction.deferReply();

    const targetUser = interaction.options.getUser('user') || interaction.user;
    const timeframe = interaction.options.getString('time') ?? 'month';

    const member = await resolveGuildMember(interaction.guild, targetUser.id, {
      force: true,
      bypassCache: true
    });
    const isExcluded = hasExcludedRole(member);

    let stats;
    let periodLabel;

    if (timeframe === 'month') {
      const { state, standings } = await getCompetitionStandings(interaction.guild.id, {
        includeLiveVoice: true,
        client: interaction.client,
        forceRoleRefresh: false
      });
      const monthNum = getMonthNumberFromKey(state.activeMonth);
      periodLabel = `Tháng ${monthNum} (${state.activeMonth})`;
      stats = computeCheckUserStats({
        targetUserId: targetUser.id,
        timeframe,
        isExcluded,
        standings
      });
    } else {
      const dailyAggregate = isExcluded
        ? { totalMessages: 0, totalVoice: 0, totalCam: 0 }
        : await getDailyUserAggregate(interaction.guild.id, targetUser.id, timeframe);
      const liveVoice = isExcluded
        ? null
        : getLiveUnsavedVoiceMap(interaction.guild.id).get(targetUser.id) || null;
      const labels = {
        today: 'Hôm nay',
        week: '7 ngày qua',
        year: 'Năm nay',
        all: 'Toàn thời gian'
      };
      periodLabel = labels[timeframe] || timeframe;
      stats = computeCheckUserStats({
        targetUserId: targetUser.id,
        timeframe,
        isExcluded,
        dailyAggregate,
        liveVoice
      });
    }

    const displayName = member?.displayName || targetUser.globalName || targetUser.username;
    const chatRankText = stats.chatRank ? ` • Hạng **#${stats.chatRank}**` : '';
    const voiceRankText = stats.voiceRank ? ` • Hạng **#${stats.voiceRank}**` : '';

    const embed = new EmbedBuilder()
      .setColor(stats.isExcluded ? 0x99aab5 : 0x5865f2)
      .setAuthor({
        name: `Hồ sơ tương tác — ${displayName}`,
        iconURL: (member || targetUser).displayAvatarURL({ size: 128 })
      })
      .setThumbnail((member || targetUser).displayAvatarURL({ size: 256 }))
      .addFields(
        {
          name: '💬 Điểm Chat',
          value: `**${stats.chatPoints}** tin (**${stats.chatPoints}đ**)${chatRankText}`,
          inline: true
        },
        {
          name: '🎙️ Thời gian Voice',
          value: [
            `⏱️ Tổng cộng: **${formatDuration(stats.voiceDuration)}**${voiceRankText}`,
            `🪑 Bình thường (không cam): **${formatDuration(stats.voiceNormalDuration)}**`,
            `📸 On cam: **${formatDuration(stats.voiceCamDuration)}**`
          ].join('\n'),
          inline: true
        }
      )
      .setFooter({ text: `Khoảng thời gian: ${periodLabel}` })
      .setTimestamp();

    if (stats.isExcluded) {
      embed.setDescription(
        '🚫 Thành viên này đang có role **No Racing** — điểm Chat & Voice tạm thời ẩn về **0** (điểm cũ vẫn được bảo lưu và sẽ tự hiện lại khi gỡ role).'
      );
    } else if (timeframe === 'month' && stats.totalFinalPoints > 0) {
      embed.addFields({
        name: '🏆 Điểm Final tạm tính',
        value: `**${stats.totalFinalPoints}đ** (${stats.finalChatPoints}đ Text + ${stats.finalVoicePoints}đ Voice)`,
        inline: false
      });
    }

    await interaction.editReply({ embeds: [embed] });
  }
};
