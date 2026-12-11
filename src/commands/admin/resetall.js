const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const { finalizeAndResetMonth, resetCompetitionCycle } = require('../../competition/monthlySettlement');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('resetall')
    .setDescription('Chốt kết quả & reset toàn bộ điểm cuộc thi về 0 thủ công (Admin).')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addBooleanOption(option =>
      option
        .setName('send_announcement')
        .setDescription('Gửi bảng tổng kết cuối tháng trước khi reset về 0? (Mặc định: Có)')
        .setRequired(false)
    )
    .addBooleanOption(option =>
      option
        .setName('roll_next_month')
        .setDescription('Chuyển sang tháng tiếp theo? (Mặc định: Có; chọn False nếu test giữa tháng)')
        .setRequired(false)
    )
    .addChannelOption(option =>
      option
        .setName('channel')
        .setDescription('Kênh gửi thông báo tổng kết (nếu có)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(false)
    ),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const sendAnnouncement = interaction.options.getBoolean('send_announcement') ?? true;
    const rollToNextMonth = interaction.options.getBoolean('roll_next_month') ?? true;
    const overrideChannel = interaction.options.getChannel('channel');

    if (sendAnnouncement) {
      const result = await finalizeAndResetMonth(interaction.client, interaction.guild.id, {
        channelId: overrideChannel?.id || null,
        rollToNextMonth
      });

      if (!result.ok) {
        const errorMap = {
          already_finalizing: '⏳ Hệ thống đang xử lý chốt/reset cho server này, vui lòng thử lại sau giây lát.',
          already_announced:
            '⚠️ Tháng này đã gửi thông báo chốt bảng trước đó rồi. Nếu bạn muốn reset trắng điểm thêm lần nữa mà không gửi thông báo, hãy chạy `/resetall send_announcement:False`.',
          missing_channel:
            '❌ Chưa cấu hình kênh thông báo! Hãy dùng `/competition set-channel`, chọn option `channel`, hoặc chạy `/resetall send_announcement:False` để reset thẳng về 0.'
        };
        return interaction.editReply(errorMap[result.reason] || `❌ Không thể thực hiện reset (${result.reason}).`);
      }

      return interaction.editReply(
        `✅ Đã gửi bảng tổng kết **Tháng ${result.monthNumber}** tại <#${result.channelId}> và **reset toàn bộ điểm về 0** (chu kỳ mới: \`${result.newCycleId}\`).`
      );
    }

    const resetResult = await resetCompetitionCycle(interaction.client, interaction.guild.id, {
      rollToNextMonth
    });

    if (!resetResult.ok) {
      return interaction.editReply('⏳ Hệ thống đang xử lý chốt/reset cho server này, vui lòng thử lại sau giây lát.');
    }

    return interaction.editReply(
      `✅ Đã **reset toàn bộ điểm cuộc thi về 0** (không gửi thông báo công khai).\n• Chu kỳ mới: **Tháng ${resetResult.monthNumber}** (\`${resetResult.newCycleId}\`).`
    );
  }
};
