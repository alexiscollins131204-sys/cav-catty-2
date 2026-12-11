require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');
const { getConfig } = require('./config/env');

function collectCommandPayloads(dir, acc = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectCommandPayloads(fullPath, acc);
    } else if (entry.name.endsWith('.js')) {
      const command = require(fullPath);
      if (command?.data?.toJSON) {
        acc.push(command.data.toJSON());
        console.log(`  ✅ Loaded: /${command.data.name}`);
      }
    }
  }
  return acc;
}

async function deployCommands() {
  const cfg = getConfig({ requireDiscord: true, requireDb: false });
  if (!cfg.CLIENT_ID) {
    throw new Error('CLIENT_ID is required to deploy slash commands.');
  }

  const commands = collectCommandPayloads(path.join(__dirname, 'commands'));
  const rest = new REST({ version: '10' }).setToken(cfg.DISCORD_TOKEN);

  console.log(`\n🚀 Đang đăng ký ${commands.length} slash command(s)...`);

  if (cfg.GUILD_ID) {
    await rest.put(
      Routes.applicationGuildCommands(cfg.CLIENT_ID, cfg.GUILD_ID),
      { body: commands }
    );
    console.log(`✅ Đã đăng ký lên Guild ${cfg.GUILD_ID} (tức thì).`);
  } else {
    await rest.put(
      Routes.applicationCommands(cfg.CLIENT_ID),
      { body: commands }
    );
    console.log('✅ Đã đăng ký Global commands (có thể mất ~1 giờ để hiển thị).');
  }
}

deployCommands().catch(err => {
  console.error('❌ Lỗi khi đăng ký commands:', err?.message || err);
  process.exitCode = 1;
});
