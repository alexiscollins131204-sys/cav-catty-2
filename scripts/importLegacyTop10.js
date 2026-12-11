require('dotenv').config();
const { REST, Routes } = require('discord.js');
const { getConfig } = require('../src/config/env');
const { connectDB, getPool, closeDB } = require('../src/database/pool');
const { getOrInitGuildState } = require('../src/competition/guildStateService');
const { formatDuration } = require('../src/competition/dateHelper');

const LEGACY_ENTRIES = [
  { username: 'clarkering_1711', messageCount: 259, voiceHours: 31, voiceMinutes: 41 },
  { username: 'cattyunpretty', messageCount: 242, voiceHours: 24, voiceMinutes: 55 },
  { username: '0936086036', messageCount: 184, voiceHours: 42, voiceMinutes: 37 },
  { username: 'haetokarin', messageCount: 170, voiceHours: 54, voiceMinutes: 18 },
  { username: 'freddielam', messageCount: 98, voiceHours: 13, voiceMinutes: 37 },
  { username: 'tieu.dii', messageCount: 93, voiceHours: 0, voiceMinutes: 0 },
  { username: 'rozielbaby.', messageCount: 56, voiceHours: 35, voiceMinutes: 57 },
  { username: 'kuma6127', messageCount: 54, voiceHours: 44, voiceMinutes: 29 },
  { username: 'thientoxic', messageCount: 48, voiceHours: 0, voiceMinutes: 0 },
  { username: 'kh_nhin', messageCount: 35, voiceHours: 0, voiceMinutes: 0 },
  { username: 'y_yannis', messageCount: 0, voiceHours: 32, voiceMinutes: 46 },
  { username: 'k.hoa_19', messageCount: 0, voiceHours: 16, voiceMinutes: 32 },
  { username: '.thecao', messageCount: 0, voiceHours: 15, voiceMinutes: 54 }
];

function toSeconds(hours, minutes) {
  return (hours * 60 + minutes) * 60;
}

async function resolveGuildMemberByUsername(rest, guildId, targetUsername) {
  const members = await rest.get(Routes.guildMembersSearch(guildId), {
    query: new URLSearchParams({ query: targetUsername, limit: '10' })
  });
  if (!Array.isArray(members) || members.length === 0) return null;
  const lower = targetUsername.toLowerCase();
  return members.find(m => m.user?.username?.toLowerCase() === lower) || null;
}

async function main() {
  const cfg = getConfig({ requireDiscord: true, requireDb: true });
  if (!cfg.GUILD_ID) {
    throw new Error('GUILD_ID is required for legacy import.');
  }

  await connectDB({ ensureSchema: false, exitOnFailure: false });
  const state = await getOrInitGuildState(cfg.GUILD_ID);
  const rest = new REST({ version: '10' }).setToken(cfg.DISCORD_TOKEN);
  const baselineDate = `${state.activeMonth}-01`;

  const resolved = [];
  for (const item of LEGACY_ENTRIES) {
    const member = await resolveGuildMemberByUsername(rest, cfg.GUILD_ID, item.username);
    if (!member) {
      console.warn(`⚠️ Không tìm thấy username "${item.username}", bỏ qua.`);
      continue;
    }
    resolved.push({
      userId: member.user.id,
      username: member.user.username,
      messageCount: item.messageCount,
      voiceDuration: toSeconds(item.voiceHours, item.voiceMinutes)
    });
  }

  const client = await getPool().connect();
  let insertedCount = 0;
  let skippedCount = 0;

  try {
    await client.query('BEGIN');
    for (const entry of resolved) {
      const dailyInsert = await client.query(
        `INSERT INTO daily_stats (
           user_id, guild_id, username, stat_date, message_count, voice_duration, voice_cam_duration
         )
         VALUES ($1, $2, $3, $4, $5, $6, 0)
         ON CONFLICT (user_id, guild_id, stat_date) DO NOTHING
         RETURNING user_id`,
        [entry.userId, cfg.GUILD_ID, entry.username, baselineDate, entry.messageCount, entry.voiceDuration]
      );

      if (dailyInsert.rowCount === 0) {
        skippedCount += 1;
        continue;
      }

      await client.query(
        `INSERT INTO competition_stats (
           user_id, guild_id, cycle_id, username, message_count, voice_duration, voice_cam_duration
         )
         VALUES ($1, $2, $3, $4, $5, $6, 0)
         ON CONFLICT (user_id, guild_id, cycle_id)
         DO UPDATE SET
           message_count = competition_stats.message_count + EXCLUDED.message_count,
           voice_duration = competition_stats.voice_duration + EXCLUDED.voice_duration,
           username = EXCLUDED.username`,
        [entry.userId, cfg.GUILD_ID, state.activeCycleId, entry.username, entry.messageCount, entry.voiceDuration]
      );

      insertedCount += 1;
      console.log(`✅ Đã cộng ${entry.username}: +${entry.messageCount} tin, +${formatDuration(entry.voiceDuration)}`);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  console.log(`🎉 Hoàn tất! Đã nạp mới ${insertedCount}, bỏ qua ${skippedCount}.`);
  await closeDB();
}

main().catch(async err => {
  console.error('❌ Legacy import failed:', err.message);
  await closeDB().catch(() => {});
  process.exitCode = 1;
});
