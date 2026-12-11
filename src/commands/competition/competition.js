const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder } = require('discord.js');
const { getRecentMonthlyResults } = require('../../database/repositories/settlementRepository');
const { getOrInitGuildState, updateGuildState } = require('../../competition/guildStateService');
const { buildPreviewAnnouncement, finalizeAndResetMonth } = require('../../competition/monthlySettlement');
const { getMonthNumberFromKey } = require('../../competition/dateHelper');
const { getConfig } = require('../../config/env');

function getExcludedRoles() {
  try {
    return getConfig({ requireDiscord: false, requireDb: false }).EXCLUDED_ROLE_IDS;
  } catch {
    return new Set(['1578425612467707956']);
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('competition')
    .setDescription('Quản lý cuộc thi tương tác hàng tháng CAV Catty (Admin).')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(sub =>
      sub
        .setName('set-channel')
        .setDescription('Chọn kênh gửi thông báo kết quả cuối tháng.')
        .addChannelOption(opt =>
          opt
            .setName('channel')
            .setDescription('Kênh text sẽ nhận thông báo kết quả tháng')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('preview')
        .setDescription('Xem trước mẫu thông báo kết quả tháng hiện tại (không ping @everyone, không reset).')
    )
    .addSubcommand(sub =>
      sub
        .setName('finalize')
        .setDescription('Chốt kết quả ngay bây giờ, gửi thông báo và reset toàn bộ điểm.')
        .addChannelOption(opt =>
          opt
            .setName('channel')
            .setDescription('Kênh gửi thông báo (mặc định dùng kênh đã cài đặt)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
        )
        .addBooleanOption(opt =>
          opt
            .setName('roll_next_month')
            .setDescription('Chuyển sang tháng kế tiếp? (Để False nếu chỉ test reset giữa tháng)')
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('status')
        .setDescription('Xem cấu hình cuộc thi hiện tại của server.')
    )
    .addSubcommand(sub =>
      sub
        .setName('history')
        .setDescription('Xem lại kết quả các tháng đã chốt gần nhất.')
    ),

  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'set-channel') {
      const channel = interaction.options.getChannel('channel');
      await getOrInitGuildState(interaction.guild.id);
      await updateGuildState(interaction.guild.id, { announceChannelId: channel.id });

      return interaction.reply({
        content: `✅ Đã đặt kênh thông báo kết quả cuối tháng của **CAV Catty** thành <#${channel.id}>.`,
        ephemeral: true
      });
    }

    if (subcommand === 'preview') {
      await interaction.deferReply({ ephemeral: true });
      const { announcementText } = await buildPreviewAnnouncement(interaction.guild.id, interaction.client);

      await interaction.editReply({
        content: `👀 **BẢN XEM TRƯỚC THÔNG BÁO (chưa reset điểm, không tag @everyone):**\n\n${announcementText}`,
        allowedMentions: { parse: [] }
      });
      return;
    }

    if (subcommand === 'finalize') {
      await interaction.deferReply({ ephemeral: true });
      const overrideChannel = interaction.options.getChannel('channel');
      const rollToNextMonth = interaction.options.getBoolean('roll_next_month') ?? false;

      const result = await finalizeAndResetMonth(interaction.client, interaction.guild.id, {
        channelId: overrideChannel?.id || null,
        rollToNextMonth
      });

      if (!result.ok) {
        const errorMap = {
          already_finalizing: '⏳ Hệ thống đang chốt tháng cho server này, vui lòng thử lại sau giây lát.',
          already_announced: '⚠️ Tháng hiện tại đã được thông báo và chốt rồi.',
          missing_channel: '❌ Không tìm thấy kênh gửi thông báo! Hãy dùng `/competition set-channel` trước.'
        };
        return interaction.editReply(errorMap[result.reason] || `❌ Không thể chốt tháng (${result.reason}).`);
      }

      return interaction.editReply(
        `✅ Đã gửi thông báo kết quả **Tháng ${result.monthNumber}** tại <#${result.channelId}> và **reset toàn bộ điểm** sang chu kỳ \`${result.newCycleId}\`!`
      );
    }

    if (subcommand === 'status') {
      const state = await getOrInitGuildState(interaction.guild.id);
      const monthNum = getMonthNumberFromKey(state.activeMonth);
      const channelDisplay = state.announceChannelId
        ? `<#${state.announceChannelId}>`
        : '_Chưa đặt (dùng .env hoặc `/competition set-channel`)_';
      const excludedRoles = getExcludedRoles();
      const excludedRolesDisplay = excludedRoles.size > 0
        ? Array.from(excludedRoles).map(id => `<@&${id}>`).join(', ')
        : '_Không có_';

      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle('⚙️ Trạng thái cuộc thi CAV Catty')
        .addFields(
          { name: 'Tháng đang đua', value: `Tháng ${monthNum} (\`${state.activeMonth}\`)`, inline: true },
          { name: 'Cycle ID', value: `\`${state.activeCycleId}\``, inline: true },
          { name: 'Kênh thông báo', value: channelDisplay, inline: false },
          { name: 'Role miễn đua (No Racing)', value: excludedRolesDisplay, inline: true },
          { name: 'Tháng đã chốt gần nhất', value: state.lastAnnouncedMonth || '_Chưa có_', inline: true }
        )
        .setTimestamp();

      return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    if (subcommand === 'history') {
      await interaction.deferReply({ ephemeral: true });
      const results = await getRecentMonthlyResults(interaction.guild.id, 5);

      if (!results.length) {
        return interaction.editReply('📭 Server chưa có lịch sử chốt tháng nào.');
      }

      const lines = results.map(r => {
        const winners = r.topFinal
          .slice(0, 3)
          .map((w, i) => `TOP ${i + 1}: <@${w.userId}> (${w.totalFinal}đ)`)
          .join(' | ');
        return `• **${r.monthKey}** (cycle \`${r.cycleId}\`): ${winners || 'Không có người ghi điểm'}`;
      });

      return interaction.editReply({
        content: `📜 **Lịch sử 5 kỳ gần nhất:**\n${lines.join('\n')}`,
        allowedMentions: { parse: [] }
      });
    }
  }
};
