const fs = require('fs');
const path = require('path');
const { RULES_COOLDOWN_MS } = require('../config/constants');
const { checkCommandAccess } = require('./rolePermissions');

const ADMIN_LOG_COMMANDS = new Set(['competition', 'resetall']);

function loadCommands(client, commandsDir = path.join(__dirname, '..', 'commands')) {
  if (!fs.existsSync(commandsDir)) return 0;

  let loaded = 0;
  const entries = fs.readdirSync(commandsDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(commandsDir, entry.name);
    if (entry.isDirectory()) {
      loaded += loadCommands(client, fullPath);
    } else if (entry.name.endsWith('.js')) {
      const command = require(fullPath);
      if (command?.data?.name && typeof command.execute === 'function') {
        client.commands.set(command.data.name, command);
        loaded += 1;
      }
    }
  }
  return loaded;
}

async function safeRespond(interaction, payload) {
  if (interaction.replied || interaction.deferred) {
    return interaction.followUp(payload).catch(() => {});
  }
  return interaction.reply(payload).catch(() => {});
}

function createInteractionDispatcher({ accessChecker = checkCommandAccess, logger = console } = {}) {
  const rulesCooldowns = new Map();

  return async function handleInteraction(interaction) {
    if (!interaction?.isChatInputCommand?.()) return;

    const command = interaction.client?.commands?.get(interaction.commandName);
    if (!command) {
      logger.error(`[COMMAND] Unknown command: ${interaction.commandName}`);
      await safeRespond(interaction, {
        content: '❌ Không tìm thấy lệnh này trên hệ thống.',
        ephemeral: true
      });
      return;
    }

    try {
      const access = await accessChecker(interaction);
      if (!access.allowed) {
        if (interaction.commandName === 'rules' && interaction.guild) {
          const key = `${interaction.guild.id}:${interaction.user.id}`;
          const now = Date.now();
          const expiresAt = rulesCooldowns.get(key) || 0;
          if (now < expiresAt) {
            const waitSec = Math.ceil((expiresAt - now) / 1000);
            await safeRespond(interaction, {
              content: `⏳ Vui lòng đợi **${waitSec}s** trước khi gọi lại \`/rules\`.`,
              ephemeral: true
            });
            return;
          }
          rulesCooldowns.set(key, now + RULES_COOLDOWN_MS);
        } else {
          const botRoleLabel = access.botRoleName ? `**@${access.botRoleName}**` : '**BOT**';
          const message = access.reason === 'dm'
            ? '❌ Lệnh này chỉ sử dụng được trong server Discord.'
            : `🚫 Bạn cần role cao hơn ${botRoleLabel} (hoặc role được cấp phép cho leaderboard) mới gọi được lệnh này!`;
          await safeRespond(interaction, { content: message, ephemeral: true });
          return;
        }
      }

      if (ADMIN_LOG_COMMANDS.has(interaction.commandName)) {
        logger.log(
          `[ADMIN COMMAND] /${interaction.commandName} invoked by ${interaction.user?.id} in guild ${interaction.guild?.id}`
        );
      }

      await command.execute(interaction);
    } catch (error) {
      logger.error(`[COMMAND ERROR] /${interaction.commandName}:`, error);
      await safeRespond(interaction, {
        content: '❌ Đã có lỗi xảy ra khi xử lý lệnh này!',
        ephemeral: true
      });
    }
  };
}

module.exports = {
  loadCommands,
  createInteractionDispatcher,
  safeRespond
};
