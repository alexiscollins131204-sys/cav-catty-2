const { renderLeaderboardCard, buildCardRows } = require('./cardRenderer');
const { resolveGuildMember } = require('../core/rolePermissions');

async function renderChatLeaderboardPng({ subtitle, entries, interaction = null }) {
  const rows = interaction
    ? await buildCardRows(interaction, entries, entry => `${entry.chatPoints} tin`, resolveGuildMember)
    : entries.slice(0, 10).map(entry => ({
        username: entry.username || 'Unknown',
        avatarUrl: entry.avatarUrl || null,
        valueText: `${entry.chatPoints} tin`
      }));

  return renderLeaderboardCard({
    title: 'CHIẾN THẦN CÀY CHAT',
    subtitle,
    valueColor: '#2dd488',
    rows
  });
}

module.exports = {
  renderChatLeaderboardPng
};
