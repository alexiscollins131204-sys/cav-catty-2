const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

let fontsInitialized = false;

function ensureFonts() {
  if (fontsInitialized) return;
  try {
    GlobalFonts.loadSystemFonts();
  } catch {
    // Ignore if system fonts cannot be enumerated
  }
  fontsInitialized = true;
}

const FONT_STACK = '"Segoe UI", "DejaVu Sans", "Arial", sans-serif';

function drawRoundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawRankBadge(ctx, rankIndex, x, centerY) {
  const medalColors = [
    { bg: '#3b2e13', border: '#f5b82e', text: '#f5b82e' },
    { bg: '#262b36', border: '#cbd5e1', text: '#cbd5e1' },
    { bg: '#362316', border: '#d98743', text: '#d98743' }
  ];

  if (rankIndex < 3) {
    const style = medalColors[rankIndex];
    const boxSize = 20;
    const boxY = centerY - boxSize / 2;
    drawRoundedRect(ctx, x, boxY, boxSize, boxSize, 5);
    ctx.fillStyle = style.bg;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = style.border;
    ctx.stroke();

    ctx.fillStyle = style.text;
    ctx.font = `700 11px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(rankIndex + 1), x + boxSize / 2, centerY + 0.5);

    ctx.textAlign = 'left';
    ctx.font = `700 14px ${FONT_STACK}`;
    ctx.fillStyle = style.text;
    ctx.fillText(`Hạng ${rankIndex + 1}`, x + boxSize + 8, centerY + 0.5);
    return x + boxSize + 8 + 58;
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `700 14px ${FONT_STACK}`;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(`Hạng ${rankIndex + 1}`, x, centerY + 0.5);
  return x + 86;
}

function truncateText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let clipped = text;
  while (clipped.length > 1 && ctx.measureText(`${clipped}...`).width > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return `${clipped}...`;
}

async function fetchAvatarImage(avatarUrl) {
  if (!avatarUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(avatarUrl, { signal: controller.signal });
    if (!res.ok) return null;
    const arrayBuf = await res.arrayBuffer();
    return await loadImage(Buffer.from(arrayBuf));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function drawAvatar(ctx, image, displayName, cx, cy, radius) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();

  if (image) {
    ctx.drawImage(image, cx - radius, cy - radius, radius * 2, radius * 2);
  } else {
    ctx.fillStyle = '#5865f2';
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(radius * 0.9)}px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const initial = (displayName || '?').trim().charAt(0).toUpperCase() || '?';
    ctx.fillText(initial, cx, cy + 1);
  }
  ctx.restore();

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.stroke();
}

function formatCompactHoursMinutes(seconds) {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

async function renderLeaderboardCard({
  title,
  subtitle,
  valueColor = '#5b7bf9',
  rows = []
}) {
  ensureFonts();

  const items = rows.slice(0, 10);
  const hasSubValues = items.some(item => Boolean(item.subValueText));
  const width = hasSubValues ? 620 : 580;
  const paddingX = 28;
  const headerHeight = 112;
  const rowHeight = hasSubValues ? 62 : 56;
  const rowGap = 10;
  const bottomPadding = 26;

  const contentHeight = items.length > 0
    ? items.length * rowHeight + (items.length - 1) * rowGap
    : 80;
  const height = headerHeight + contentHeight + bottomPadding;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  drawRoundedRect(ctx, 0, 0, width, height, 18);
  ctx.fillStyle = '#0e0f14';
  ctx.fill();

  const topGlow = ctx.createRadialGradient(width / 2, 0, 10, width / 2, 0, 320);
  topGlow.addColorStop(0, 'rgba(99, 102, 241, 0.14)');
  topGlow.addColorStop(1, 'rgba(14, 15, 20, 0)');
  ctx.fillStyle = topGlow;
  ctx.fillRect(0, 0, width, 160);

  let titleFontSize = 30;
  const maxTitleWidth = width - paddingX * 2;
  ctx.font = `800 ${titleFontSize}px ${FONT_STACK}`;
  while (titleFontSize > 20 && ctx.measureText(title).width > maxTitleWidth) {
    titleFontSize -= 1;
    ctx.font = `800 ${titleFontSize}px ${FONT_STACK}`;
  }

  const titleGradient = ctx.createLinearGradient(paddingX, 0, width - paddingX, 0);
  titleGradient.addColorStop(0, '#5a8cff');
  titleGradient.addColorStop(0.5, '#7c6bff');
  titleGradient.addColorStop(1, '#9d6bff');

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = titleGradient;
  ctx.fillText(title, width / 2, 46);

  ctx.font = `500 14px ${FONT_STACK}`;
  ctx.fillStyle = '#7e8598';
  ctx.fillText(subtitle, width / 2, 80);

  if (items.length === 0) {
    drawRoundedRect(ctx, paddingX, headerHeight, width - paddingX * 2, 64, 12);
    ctx.fillStyle = '#171920';
    ctx.fill();
    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 15px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.fillText('Chưa có dữ liệu xếp hạng trong kỳ này.', width / 2, headerHeight + 32);
    return canvas.toBuffer('image/png');
  }

  const avatars = await Promise.all(items.map(item => fetchAvatarImage(item.avatarUrl)));

  const rowWidth = width - paddingX * 2;
  const rowBorders = [
    'rgba(245, 184, 46, 0.25)',
    'rgba(203, 213, 225, 0.20)',
    'rgba(217, 135, 67, 0.22)'
  ];

  items.forEach((item, index) => {
    const y = headerHeight + index * (rowHeight + rowGap);
    const centerY = y + rowHeight / 2;

    drawRoundedRect(ctx, paddingX, y, rowWidth, rowHeight, 12);
    ctx.fillStyle = '#171920';
    ctx.fill();

    ctx.lineWidth = 1;
    ctx.strokeStyle = index < 3 ? rowBorders[index] : 'rgba(255, 255, 255, 0.04)';
    ctx.stroke();

    const afterRankX = drawRankBadge(ctx, index, paddingX + 16, centerY);

    const avatarRadius = 17;
    const avatarCenterX = afterRankX + avatarRadius + 4;
    drawAvatar(ctx, avatars[index], item.username, avatarCenterX, centerY, avatarRadius);

    const valueX = paddingX + rowWidth - 18;
    const valueText = item.valueText || '';
    const subValueText = item.subValueText || '';

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    ctx.font = `700 15px ${FONT_STACK}`;
    const primaryWidth = ctx.measureText(valueText).width;
    let subWidth = 0;

    if (subValueText) {
      ctx.fillStyle = valueColor;
      ctx.fillText(valueText, valueX, centerY - 9);

      ctx.font = `500 12px ${FONT_STACK}`;
      ctx.fillStyle = '#94a3b8';
      subWidth = ctx.measureText(subValueText).width;
      ctx.fillText(subValueText, valueX, centerY + 11);
    } else {
      ctx.fillStyle = valueColor;
      ctx.fillText(valueText, valueX, centerY + 0.5);
    }

    const metricWidth = Math.max(primaryWidth, subWidth);

    const nameX = avatarCenterX + avatarRadius + 14;
    const maxNameWidth = Math.max(60, valueX - metricWidth - 16 - nameX);
    ctx.font = `700 15px ${FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f1f5f9';
    const safeName = truncateText(ctx, item.username || 'Unknown', maxNameWidth);
    ctx.fillText(safeName, nameX, centerY + 0.5);
  });

  return canvas.toBuffer('image/png');
}

async function buildCardRows(interaction, entries, valueFormatter, resolveMemberFn) {
  return Promise.all(
    entries.slice(0, 10).map(async entry => {
      const member = await resolveMemberFn(interaction.guild, entry.userId);
      const user = member?.user || (await interaction.client.users.fetch(entry.userId).catch(() => null));
      const formatted = valueFormatter(entry);
      const valueText = typeof formatted === 'string' ? formatted : (formatted?.valueText || '');
      const subValueText = typeof formatted === 'object' ? (formatted?.subValueText || '') : '';
      return {
        username: user?.username || entry.username || 'Unknown',
        avatarUrl: user ? user.displayAvatarURL({ extension: 'png', size: 128 }) : null,
        valueText,
        subValueText
      };
    })
  );
}

module.exports = {
  renderLeaderboardCard,
  formatCompactHoursMinutes,
  buildCardRows
};
