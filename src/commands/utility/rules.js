const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getConfig } = require('../../config/env');

function getRulesConfig() {
  try {
    return getConfig({ requireDiscord: false, requireDb: false });
  } catch {
    return {
      PRIZES: ['200.000', '90.000', '40.000'],
      EXCLUDED_ROLE_IDS: new Set(['1578425612467707956']),
      IGNORED_TEXT_CHANNEL_IDS: new Set(['1307136276658520114', '1307136198929809509']),
      LEADERBOARD_ALLOWED_ROLE_IDS: new Set(['1252662774174318696'])
    };
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rules')
    .setDescription('Xem thể lệ cuộc thi tương tác hàng tháng CAV Catty.'),

  async execute(interaction) {
    const cfg = getRulesConfig();
    const excludedText = cfg.EXCLUDED_ROLE_IDS.size > 0
      ? Array.from(cfg.EXCLUDED_ROLE_IDS).map(id => `<@&${id}>`).join(', ')
      : '_Không có_';
    const ignoredChatText = cfg.IGNORED_TEXT_CHANNEL_IDS.size > 0
      ? Array.from(cfg.IGNORED_TEXT_CHANNEL_IDS).map(id => `<#${id}>`).join(', ')
      : '_Không có_';
    const leaderboardRoleText = cfg.LEADERBOARD_ALLOWED_ROLE_IDS.size > 0
      ? Array.from(cfg.LEADERBOARD_ALLOWED_ROLE_IDS).map(id => `<@&${id}>`).join(', ')
      : null;

    const embed = new EmbedBuilder()
      .setColor(0xff99cc)
      .setTitle('📣 THỂ LỆ CUỘC THI TƯƠNG TÁC HÀNG THÁNG — CAV CATTY')
      .addFields(
        {
          name: '💬 Hạng mục Chat',
          value: [
            '• **1 tin nhắn hợp lệ = 1 điểm Chat**.',
            `• Không tính chat tại các kênh: ${ignoredChatText}.`,
            '• Chống spam: tối đa **4 tin nhắn trong 10 giây** (tin vượt ngưỡng không cộng điểm).'
          ].join('\n'),
          inline: false
        },
        {
          name: '🎙️ Hạng mục Voice (Tất cả các kênh)',
          value: [
            '• **Mở mic + mở loa** (không cam): **x1** (`1 điểm/phút`).',
            '• **Mở cam + tắt mic** (vẫn mở loa): **x1** (`1 điểm/phút`).',
            '• **Mở cam + mở mic + mở loa đầy đủ**: **x2** (`2 điểm/phút`).',
            '• **Tắt mic + tắt loa** (hoặc tắt mic không cam / kênh AFK): **không tính điểm**.'
          ].join('\n'),
          inline: false
        },
        {
          name: '🏆 Điểm Final (Tổng kết cuối tháng)',
          value: [
            '• **Hạng mục Chat:** 🥇 Top 1: **5 điểm** | 🥈 Top 2: **3 điểm** | 🥉 Top 3: **1 điểm**',
            '• **Hạng mục Voice:** 🥇 Top 1: **5 điểm** | 🥈 Top 2: **3 điểm** | 🥉 Top 3: **1 điểm**',
            '• **Top Final** xếp hạng theo tổng điểm Final (Chat + Voice).'
          ].join('\n'),
          inline: false
        },
        {
          name: '🎁 Giải thưởng Top Final',
          value: [
            `🥇 Top 1 thành viên hoạt động nổi bật nhất tháng (**${cfg.PRIZES[0]}VNĐ**)`,
            `🥈 Top 2 thành viên hoạt động nổi bật nhất tháng (**${cfg.PRIZES[1]}VNĐ**)`,
            `🥉 Top 3 thành viên hoạt động nổi bật nhất tháng (**${cfg.PRIZES[2]}VNĐ**)`
          ].join('\n'),
          inline: false
        },
        {
          name: '🚫 Role miễn đua & Lệnh kiểm tra',
          value: [
            `• Thành viên có role ${excludedText} (**No Racing**) sẽ tạm đóng băng và ẩn điểm về **0** (gỡ role ra sẽ khôi phục lại điểm cũ).`,
            leaderboardRoleText
              ? `• Role ${leaderboardRoleText} được xem \`/voiceleaderboard\` & \`/textleaderboard\`; các lệnh còn lại (\`/checkuser\`, quản trị) cần role **cao hơn role của bot**.`
              : '• Chỉ role **cao hơn role của bot** mới dùng được `/voiceleaderboard`, `/textleaderboard`, `/checkuser` để tránh spam.'
          ].join('\n'),
          inline: false
        },
        {
          name: '📅 Chốt bảng & Reset tự động',
          value: '• Tự động thông báo kết quả vào **23:59 ngày cuối cùng của tháng** (ngày 28/29, 30 hoặc 31 tùy tháng) và tự động **reset toàn bộ điểm về 0** cho tháng mới.',
          inline: false
        }
      )
      .setFooter({ text: 'CAV Catty • Cuộc thi tương tác hàng tháng' });

    await interaction.reply({ embeds: [embed] });
  }
};
