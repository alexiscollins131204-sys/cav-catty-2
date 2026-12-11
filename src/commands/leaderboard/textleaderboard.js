const { SlashCommandBuilder, AttachmentBuilder } = require('discord.js');
const { getDailyGuildAggregates } = require('../../database/repositories/statsRepository');
const { getMonthNumberFromKey } = require('../../competition/dateHelper');
const { getTopLeaderboardEntries } = require('../../competition/leaderboard');
const { takeTopNonExcluded } = require('../../core/rolePermissions');
const { renderChatLeaderboardPng } = require('../../rendering/chatLeaderboard');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('textleaderboard')
    .setDescription('Xem bảng xếp hạng Chiến Thần Cày Chat Top 10 (dạng ảnh).')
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
    let subtitle = 'Top 10 thành viên tương tác tích cực nhất';

    if (timeframe === 'month') {
      const { state, entries } = await getTopLeaderboardEntries(interaction.guild.id, 'chat', {
        limit: 10,
        includeLiveVoice: false,
        client: interaction.client,
        forceRoleRefresh: true
      });
      const monthNum = getMonthNumberFromKey(state.activeMonth);
      subtitle = `Top 10 thành viên tương tác tích cực nhất • Tháng ${monthNum}`;
      topEntries = entries;
    } else {
      const rows = await getDailyGuildAggregates(interaction.guild.id, timeframe);
      const sorted = rows
        .map(u => ({
          userId: u.userId,
          chatPoints: u.totalMessages
        }))
        .filter(u => u.chatPoints > 0)
        .sort((a, b) => b.chatPoints - a.chatPoints);

      topEntries = await takeTopNonExcluded(interaction.guild, sorted, 10, {
        forceRefresh: true
      });

      const labels = {
        today: 'Hôm nay',
        week: '7 ngày qua',
        year: 'Năm nay',
        all: 'Toàn thời gian'
      };
      subtitle = `Top 10 thành viên tương tác tích cực nhất • ${labels[timeframe] || timeframe}`;
    }

    const pngBuffer = await renderChatLeaderboardPng({
      subtitle,
      entries: topEntries,
      interaction
    });

    const attachment = new AttachmentBuilder(pngBuffer, { name: 'text-leaderboard.png' });
    await interaction.editReply({ files: [attachment] });
  }
};
