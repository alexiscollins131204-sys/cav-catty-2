const { getConfig } = require('../config/env');
const { LEADERBOARD_ONLY_COMMANDS } = require('../config/constants');

const ROLE_REFRESH_TTL_MS = 120 * 1000;
const MISSING_MEMBER_TTL_MS = 5 * 60 * 1000;

const memberRefreshState = new Map();
const inFlightMemberFetches = new Map();
let globalRestPauseCheck = () => false;

function setMemberRestPauseGuard(fn) {
  globalRestPauseCheck = typeof fn === 'function' ? fn : () => false;
}

function getDefaultRoleSets() {
  try {
    const cfg = getConfig({ requireDiscord: false, requireDb: false });
    return {
      excludedRoleIds: cfg.EXCLUDED_ROLE_IDS,
      leaderboardAllowedRoleIds: cfg.LEADERBOARD_ALLOWED_ROLE_IDS
    };
  } catch {
    return {
      excludedRoleIds: new Set(['1578425612467707956']),
      leaderboardAllowedRoleIds: new Set(['1252662774174318696'])
    };
  }
}

function invalidateMemberCache(guildId, userId) {
  if (!guildId || !userId) return;
  memberRefreshState.delete(`${guildId}:${userId}`);
}

function clearMemberRoleCache() {
  memberRefreshState.clear();
}

function hasAnyRole(member, roleIds) {
  if (!member || !roleIds || roleIds.size === 0) return false;

  const cache = member.roles?.cache;
  if (cache && typeof cache.has === 'function') {
    for (const roleId of roleIds) {
      if (cache.has(roleId)) return true;
    }
    return false;
  }

  const rawRoles = Array.isArray(member.roles) ? member.roles : member._roles;
  if (Array.isArray(rawRoles)) {
    return rawRoles.some(roleId => roleIds.has(roleId));
  }

  return false;
}

function hasExcludedRole(member, excludedRoleIds = getDefaultRoleSets().excludedRoleIds) {
  return hasAnyRole(member, excludedRoleIds);
}

async function resolveGuildMember(guild, userId, { force = false, bypassCache = false } = {}) {
  if (!guild || !userId) return null;
  const cached = guild.members?.cache?.get(userId) || null;
  if (!force && cached) return cached;

  // When REST is currently rate-limited, prefer cache cleanly instead of sending more REST calls
  if (globalRestPauseCheck() && cached) {
    return cached;
  }

  const cacheKey = `${guild.id || 'guild'}:${userId}`;
  const state = memberRefreshState.get(cacheKey);
  const now = Date.now();

  if (!bypassCache && state) {
    if (state.missing && now - state.fetchedAt < MISSING_MEMBER_TTL_MS) {
      return null;
    }
    if (!state.missing && cached && now - state.fetchedAt < ROLE_REFRESH_TTL_MS) {
      return cached;
    }
  }

  if (inFlightMemberFetches.has(cacheKey)) {
    return inFlightMemberFetches.get(cacheKey);
  }

  const fetchPromise = (async () => {
    try {
      const member = await guild.members.fetch({ user: userId, force });
      memberRefreshState.set(cacheKey, { fetchedAt: Date.now(), missing: false });
      return member;
    } catch (err) {
      if (err?.code === 10007 || err?.status === 404) {
        memberRefreshState.set(cacheKey, { fetchedAt: Date.now(), missing: true });
        return null;
      }
      return cached;
    } finally {
      inFlightMemberFetches.delete(cacheKey);
    }
  })();

  inFlightMemberFetches.set(cacheKey, fetchPromise);
  return fetchPromise;
}

async function takeTopNonExcluded(
  guild,
  sortedEntries,
  limit = 10,
  { excludedRoleIds = getDefaultRoleSets().excludedRoleIds, forceRefresh = false } = {}
) {
  if (!sortedEntries || sortedEntries.length === 0 || limit <= 0) {
    return [];
  }
  if (!guild || !excludedRoleIds || excludedRoleIds.size === 0) {
    return sortedEntries.slice(0, limit);
  }

  const kept = [];
  const concurrency = 2;
  const effectiveForceRefresh = forceRefresh && !globalRestPauseCheck();

  for (let i = 0; i < sortedEntries.length && kept.length < limit; i += concurrency) {
    const chunk = sortedEntries.slice(i, i + concurrency);
    const resolved = await Promise.all(
      chunk.map(async entry => {
        const member = await resolveGuildMember(guild, entry.userId, { force: effectiveForceRefresh });
        return { entry, excluded: hasExcludedRole(member, excludedRoleIds) };
      })
    );
    for (const item of resolved) {
      if (!item.excluded) {
        kept.push(item.entry);
        if (kept.length >= limit) break;
      }
    }
  }

  return kept;
}

async function filterExcludedRoleEntries(
  guild,
  entries,
  { excludedRoleIds = getDefaultRoleSets().excludedRoleIds, forceRefresh = false } = {}
) {
  return takeTopNonExcluded(guild, entries, entries?.length || 0, {
    excludedRoleIds,
    forceRefresh
  });
}

function getHighestRoleFromMember(guild, member) {
  if (!member) return null;
  if (member.roles?.highest) return member.roles.highest;

  const rawRoles = Array.isArray(member.roles) ? member.roles : member._roles;
  const roleCache = guild?.roles?.cache;
  if (Array.isArray(rawRoles) && roleCache && typeof roleCache.get === 'function') {
    let highest = roleCache.get(guild.id) || { id: guild.id, name: '@everyone', position: 0 };
    for (const roleId of rawRoles) {
      const role = roleCache.get(roleId);
      if (role && role.position > highest.position) {
        highest = role;
      }
    }
    return highest;
  }

  return null;
}

async function hasHigherRoleThanBot(interaction) {
  if (!interaction?.guild) {
    return { allowed: false, reason: 'dm' };
  }

  if (interaction.user?.id && interaction.user.id === interaction.guild.ownerId) {
    return { allowed: true };
  }

  const botMember =
    interaction.guild.members?.me ||
    (await interaction.guild.members?.fetchMe?.().catch(() => null));

  let callerHighest = getHighestRoleFromMember(interaction.guild, interaction.member);
  if (!callerHighest) {
    const fetchedMember = await resolveGuildMember(interaction.guild, interaction.user.id, { force: true });
    callerHighest = getHighestRoleFromMember(interaction.guild, fetchedMember);
  }

  if (!botMember || !callerHighest) {
    return { allowed: false, reason: 'unresolved' };
  }

  const botHighest = botMember.roles.highest;

  if (callerHighest.position > botHighest.position) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: 'role_too_low',
    botRoleName: botHighest.name,
    botRoleId: botHighest.id,
    botPosition: botHighest.position,
    callerPosition: callerHighest.position
  };
}

async function checkCommandAccess(
  interaction,
  { leaderboardRoleIds = getDefaultRoleSets().leaderboardAllowedRoleIds } = {}
) {
  if (!interaction?.guild) {
    return { allowed: false, reason: 'dm' };
  }

  if (
    LEADERBOARD_ONLY_COMMANDS.has(interaction.commandName) &&
    leaderboardRoleIds?.size > 0 &&
    hasAnyRole(interaction.member, leaderboardRoleIds)
  ) {
    return { allowed: true, reason: 'leaderboard_role' };
  }

  const roleGuard = await hasHigherRoleThanBot(interaction);
  if (roleGuard.allowed) {
    return { allowed: true, reason: 'higher_role' };
  }

  if (
    LEADERBOARD_ONLY_COMMANDS.has(interaction.commandName) &&
    leaderboardRoleIds?.size > 0
  ) {
    const callerMember =
      (interaction.member?.roles ? interaction.member : null) ||
      (await resolveGuildMember(interaction.guild, interaction.user?.id, { force: true }));

    if (hasAnyRole(callerMember, leaderboardRoleIds)) {
      return { allowed: true, reason: 'leaderboard_role' };
    }
  }

  return roleGuard;
}

module.exports = {
  hasAnyRole,
  hasExcludedRole,
  resolveGuildMember,
  invalidateMemberCache,
  clearMemberRoleCache,
  setMemberRestPauseGuard,
  takeTopNonExcluded,
  filterExcludedRoleEntries,
  hasHigherRoleThanBot,
  checkCommandAccess
};
