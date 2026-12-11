const { renderLeaderboardCard } = require('./cardRenderer');
const { formatWinnerScore } = require('../competition/prizeManager');

async function renderCompetitionFinalCard({ monthNumber, topFinal = [] }) {
  const rows = topFinal.slice(0, 3).map(winner => ({
    username: winner.username || 'Unknown',
    avatarUrl: winner.avatarUrl || null,
    valueText: `${winner.totalFinal}đ Final`,
    subValueText: formatWinnerScore(winner)
  }));

  return renderLeaderboardCard({
    title: `BẢNG VINH DANH THÁNG ${monthNumber}`,
    subtitle: 'Tổng kết điểm Final (Chat + Voice)',
    valueColor: '#f5b82e',
    rows
  });
}

module.exports = {
  renderCompetitionFinalCard
};
