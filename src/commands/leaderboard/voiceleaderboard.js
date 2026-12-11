const { SlashCommandBuilder, AttachmentBuilder } = require('discord.js');
const { getDailyGuildAggregates } = require('../../database/repositories/statsRepository');
const { getMonthNumberFromKey } = require('../../competition/dateHelper');
const { getTopLeaderboardEntries } = require('../../competition/leaderboard');
const { getLiveUnsavedVoiceMap } = require('../../trackers/voiceTracker');
const { takeTopNonExcluded } = require('../../core/rolePermissions');
const { renderVoiceLeaderboardPng } = require('../../rendering/voiceLeaderboard');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('voiceleaderboard')
    .setDescription('Xem bảng xếp hạng Voice Active Top 10 (dạng ảnh).')
    .addStringOption(option =>
      option
        .setName('time')
        .setDescription('Khoảng thời gian xếp hạng (mặc định: Tháng này)')
        .setRequired(false)
        .addChoices(
          { name: '📆 Tháng này (Cuộc đua hiện tại)', value: 'month' },
          { name: '📅 Hôm nay', value: 'today' },
          { name: '🗓️ 7 ngày qua', value: 'week' },
          { name: '🌟 Năm nay', value: 'year' },
          { name: '🔥 Toàn thời gian', value: 'all' }
        )
    ),

  async execute(interaction) {
    await interaction.deferReply();

    const timeframe = interaction.options.getString('time') ?? 'month';
    let topEntries = [];
    let subtitle = 'Top 10 thành viên đàm thoại siêng năng nhất';

    if (timeframe === 'month') {
      const { state, entries } = await getTopLeaderboardEntries(interaction.guild.id, 'voice', {
        limit: 10,
        includeLiveVoice: true,
        client: interaction.client,
        forceRoleRefresh: true
      });
      const monthNum = getMonthNumberFromKey(state.activeMonth);
      subtitle = `Top 10 thành viên đàm thoại siêng năng nhất • Tháng ${monthNum}`;
      topEntries = entries;
    } else {
      const rows = await getDailyGuildAggregates(interaction.guild.id, timeframe);
      const mergedMap = new Map();

      for (const r of rows) {
        mergedMap.set(r.userId, {
          userId: r.userId,
          voiceDuration: r.totalVoice,
          voiceCamDuration: r.totalCam
        });
      }

      const liveMap = getLiveUnsavedVoiceMap(interaction.guild.id);
      for (const [userId, live] of liveMap.entries()) {
        const existing = mergedMap.get(userId);
        if (existing) {
          existing.voiceDuration += live.voiceSeconds;
          existing.voiceCamDuration += live.camSeconds;
        } else {
          mergedMap.set(userId, {
            userId,
            voiceDuration: live.voiceSeconds,
            voiceCamDuration: live.camSeconds
          });
        }
      }

      const sorted = Array.from(mergedMap.values())
        .map(u => {
          const effectiveSecs = u.voiceDuration + u.voiceCamDuration;
          return {
            ...u,
            effectiveVoiceSeconds: effectiveSecs,
            voicePoints: Math.floor(effectiveSecs / 60)
          };
        })
        .filter(u => u.voiceDuration > 0 || u.voicePoints > 0)
        .sort((a, b) => b.voicePoints - a.voicePoints || b.effectiveVoiceSeconds - a.effectiveVoiceSeconds);

      topEntries = await takeTopNonExcluded(interaction.guild, sorted, 10, {
        forceRefresh: true
      });

      const labels = {
        today: 'Hôm nay',
        week: '7 ngày qua',
        year: 'Năm nay',
        all: 'Toàn thời gian'
      };
      subtitle = `Top 10 thành viên đàm thoại siêng năng nhất • ${labels[timeframe] || timeframe}`;
    }

    const pngBuffer = await renderVoiceLeaderboardPng({
      subtitle,
      entries: topEntries,
      interaction
    });

    const attachment = new AttachmentBuilder(pngBuffer, { name: 'voice-leaderboard.png' });
    await interaction.editReply({ files: [attachment] });
  }
};
