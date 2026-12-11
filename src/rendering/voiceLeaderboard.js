const {
  renderLeaderboardCard,
  formatCompactHoursMinutes,
  buildCardRows
} = require('./cardRenderer');
const { resolveGuildMember } = require('../core/rolePermissions');

function formatVoiceLeaderboardCell(entry) {
  const totalSeconds = Math.max(0, Number(entry.voiceDuration || 0));
  const camSeconds = Math.min(totalSeconds, Math.max(0, Number(entry.voiceCamDuration || 0)));
  const normalSeconds = Math.max(0, totalSeconds - camSeconds);

  return {
    valueText: `Tổng: ${formatCompactHoursMinutes(totalSeconds)}`,
    subValueText: `Không cam: ${formatCompactHoursMinutes(normalSeconds)} • On cam: ${formatCompactHoursMinutes(camSeconds)}`
  };
}

async function renderVoiceLeaderboardPng({ subtitle, entries, interaction = null }) {
  const rows = interaction
    ? await buildCardRows(interaction, entries, formatVoiceLeaderboardCell, resolveGuildMember)
    : entries.slice(0, 10).map(entry => ({
        username: entry.username || 'Unknown',
        avatarUrl: entry.avatarUrl || null,
        ...formatVoiceLeaderboardCell(entry)
      }));

  return renderLeaderboardCard({
    title: 'BẢNG XẾP HẠNG VOICE ACTIVE',
    subtitle,
    valueColor: '#5b7bf9',
    rows
  });
}

module.exports = {
  formatVoiceLeaderboardCell,
  renderVoiceLeaderboardPng
};
