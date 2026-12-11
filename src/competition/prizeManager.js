const { getConfig } = require('../config/env');
const { getNextMonthNumber } = require('./dateHelper');

function getConfiguredPrizes() {
  try {
    return getConfig({ requireDiscord: false, requireDb: false }).PRIZES;
  } catch {
    return ['200.000', '90.000', '40.000'];
  }
}

function formatWinnerScore(winner) {
  if (winner.chatFinalPoints > 0 && winner.voiceFinalPoints > 0) {
    return `Với ${winner.totalFinal}đ (${winner.chatFinalPoints}đ text và ${winner.voiceFinalPoints}đ voice)`;
  }
  if (winner.voiceFinalPoints > 0) {
    return `Với ${winner.totalFinal}đ Voice`;
  }
  return `Với ${winner.totalFinal}đ Text`;
}

function buildMonthlyAnnouncement({
  monthNumber,
  nextMonthNumber = getNextMonthNumber(monthNumber),
  topFinal = [],
  prizes = getConfiguredPrizes()
}) {
  const medals = ['🥇', '🥈', '🥉'];
  const rankingLines = topFinal.slice(0, 3).map((winner, index) => {
    const medal = medals[index];
    const prize = prizes[index] ?? '';
    const prizeSuffix = prize ? `: ${prize}` : '';
    return `${medal} **TOP ${index + 1}:** <@${winner.userId}> ${formatWinnerScore(winner)}${prizeSuffix}`;
  });

  if (rankingLines.length === 0) {
    rankingLines.push('_Chưa có thành viên nào ghi điểm trong tháng này._');
  }

  return [
    `📢 **KẾT QUẢ CAV – VOTRIER LẮM MỒM THÁNG ${monthNumber}** 🎉`,
    `Tháng ${monthNumber} đã chính thức khép lại! Và đây là lúc chúng ta cùng điểm danh những gương mặt **năng nổ, hoạt ngôn và chăm chỉ góp vui nhất CAV** trong tháng vừa qua.`,
    '',
    'Sau một tháng miệt mài trò chuyện, tám chuyện xuyên ngày đêm và góp phần giữ cho server luôn rộn ràng, những cái tên xuất sắc nhất đã chính thức lộ diện! 👀',
    '',
    `🏆 **BẢNG VINH DANH THÁNG ${monthNumber}**`,
    '',
    ...rankingLines,
    '',
    '💬 Xin chúc mừng những thành viên đã xuất sắc lọt vào bảng xếp hạng tháng này! DM cho Catty mã QR để nhận thưởng nha.',
    '',
    'Cảm ơn tất cả mọi người đã luôn nhiệt tình tham gia các cuộc trò chuyện, góp mặt trong những buổi voice và cùng nhau tạo nên một cộng đồng CAV thật vui vẻ và náo nhiệt.',
    '',
    '❤️ Dù có lọt TOP hay không, mỗi người đều là một mảnh ghép tạo nên CAV. Hãy tiếp tục giữ lửa, tích cực giao lưu và biết đâu, tháng tiếp theo cái tên được xướng lên sẽ chính là bạn!',
    '',
    `**Hẹn gặp lại mọi người ở bảng xếp hạng tháng ${nextMonthNumber}!** 🔥 @everyone`
  ].join('\n');
}

module.exports = {
  getConfiguredPrizes,
  formatWinnerScore,
  buildMonthlyAnnouncement
};
