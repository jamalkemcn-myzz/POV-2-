import QRCode from 'qrcode';
import { Resvg } from '@resvg/resvg-js';
import { config } from '../config/env';

export interface RenderQrisCardParams {
  qrString?: string;
  qrImageBuffer?: Buffer;
  amount?: number | null;
  merchantName?: string;
  nmid?: string;
  terminalId?: string;
  expiresAt?: string | null;
  timezone?: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function detectImageMimeForDataUrl(buf: Buffer): 'image/png' | 'image/jpeg' | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
}

/**
 * Extract EMVCo QRIS NMID (subtag 02 in tags 26..45 or 51) when qrString is available.
 */
export function extractNmidFromQrString(qrString?: string): string | null {
  const raw = (qrString || '').trim();
  if (!raw || raw.length < 16 || !/^\d{4}/.test(raw)) return null;

  const parseTlv = (input: string): Array<{ tag: string; value: string }> => {
    const items: Array<{ tag: string; value: string }> = [];
    let idx = 0;
    while (idx + 4 <= input.length) {
      const tag = input.slice(idx, idx + 2);
      const lenStr = input.slice(idx + 2, idx + 4);
      if (!/^\d{2}$/.test(lenStr)) break;
      const len = Number.parseInt(lenStr, 10);
      const start = idx + 4;
      const end = start + len;
      if (end > input.length) break;
      items.push({ tag, value: input.slice(start, end) });
      idx = end;
    }
    return items;
  };

  for (const item of parseTlv(raw)) {
    const tagNum = Number.parseInt(item.tag, 10);
    if ((tagNum >= 26 && tagNum <= 45) || tagNum === 51) {
      for (const sub of parseTlv(item.value)) {
        if (sub.tag === '02' && /^ID\d{8,}$/i.test(sub.value.trim())) {
          return sub.value.trim().toUpperCase();
        }
      }
    }
  }
  return null;
}

const MONTH_SHORT_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function resolveTimezoneLabel(timezone: string): string {
  if (timezone === 'Asia/Makassar') return 'WITA';
  if (timezone === 'Asia/Jayapura') return 'WIT';
  return 'WIB';
}

export function formatQrisExpiryText(expiresAt?: string | null, timezone = 'Asia/Jakarta'): string | null {
  if (!expiresAt) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);

    const map: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== 'literal') {
        map[part.type] = part.value;
      }
    }
    const day = Number.parseInt(map.day || '1', 10);
    const monthIdx = Math.max(0, Math.min(11, Number.parseInt(map.month || '1', 10) - 1));
    const year = map.year || String(date.getFullYear());
    const hour = (map.hour === '24' ? '00' : map.hour || '00').padStart(2, '0');
    const minute = (map.minute || '00').padStart(2, '0');
    return `${day} ${MONTH_SHORT_ID[monthIdx]} ${year} ${hour}:${minute} ${resolveTimezoneLabel(timezone)}`;
  } catch {
    return date.toISOString();
  }
}

function buildQrVectorSvgPath(qrString: string, x: number, y: number, targetSize: number): string {
  const qr = QRCode.create(qrString, { errorCorrectionLevel: 'M' });
  const count = qr.modules.size;
  const data = qr.modules.data;
  const cellSize = targetSize / count;

  const commands: string[] = [];
  for (let row = 0; row < count; row++) {
    let col = 0;
    while (col < count) {
      if (data[row * count + col]) {
        const startCol = col;
        while (col < count && data[row * count + col]) {
          col++;
        }
        const runLen = col - startCol;
        const rx = (x + startCol * cellSize).toFixed(3);
        const ry = (y + row * cellSize).toFixed(3);
        const rw = (runLen * cellSize + 0.08).toFixed(3);
        const rh = (cellSize + 0.08).toFixed(3);
        commands.push(`M${rx},${ry}h${rw}v${rh}h-${rw}z`);
      } else {
        col++;
      }
    }
  }

  return `<path d="${commands.join('')}" fill="#000000" shape-rendering="crispEdges"/>`;
}

function buildSideGeometricPattern(): string {
  const cells: string[] = [];
  const tile = 32;
  for (let row = 0; row < 28; row++) {
    for (let col = 0; col < 22; col++) {
      // Render subtle pattern predominantly along left and right borders of the white card
      if (col >= 4 && col <= 17 && row >= 2 && row <= 24) continue;
      const cx = 56 + col * tile;
      const cy = 152 + row * tile;
      cells.push(
        `<rect x="${cx + 2}" y="${cy + 2}" width="${tile - 4}" height="${tile - 4}" rx="2" fill="none" stroke="#EDEFF4" stroke-width="1.3"/>`,
        `<rect x="${cx + 10}" y="${cy + 10}" width="${tile - 20}" height="${tile - 20}" rx="1.5" fill="#F5F7FA"/>`
      );
    }
  }
  return cells.join('');
}

export function buildQrisCardSvg(params: RenderQrisCardParams): string {
  const width = 800;
  const height = 1200;
  const fontStack = 'DejaVu Sans, Liberation Sans, Noto Sans, Arial, Helvetica, sans-serif';

  const merchantName = (params.merchantName || config.qrisCard.merchantName || config.shopName || 'Sync v2').trim();
  const safeMerchant = merchantName.length > 34 ? `${merchantName.slice(0, 31)}...` : merchantName;
  const merchantFontSize = safeMerchant.length > 26 ? 21 : safeMerchant.length > 18 ? 24 : 27;

  const resolvedNmid = (params.nmid ?? config.qrisCard.nmid ?? '').trim() || extractNmidFromQrString(params.qrString) || '';
  const terminalId = (params.terminalId ?? config.qrisCard.terminalId ?? 'A01').trim();
  const timezone = params.timezone || config.timezone || 'Asia/Jakarta';
  const expiryText = formatQrisExpiryText(params.expiresAt, timezone);

  const amountVal =
    typeof params.amount === 'number' && Number.isFinite(params.amount) && params.amount > 0
      ? Math.round(params.amount)
      : null;
  const formattedAmount = amountVal !== null ? amountVal.toLocaleString('id-ID') : null;

  // Dynamic vertical layout inside the top header section of the card (y = 266..412)
  const merchantY = resolvedNmid ? 276 : 288;
  const nmidY = 304;
  const amountY = resolvedNmid ? 354 : 344;
  const terminalY = resolvedNmid ? 386 : 378;

  const qrSize = 408;
  const qrX = (width - qrSize) / 2; // 196
  const qrY = 418;

  let qrContentSvg = '';
  if (params.qrString && params.qrString.trim()) {
    qrContentSvg = buildQrVectorSvgPath(params.qrString.trim(), qrX, qrY, qrSize);
  } else if (params.qrImageBuffer && params.qrImageBuffer.length > 0) {
    const mime = detectImageMimeForDataUrl(params.qrImageBuffer);
    if (!mime) {
      throw new Error('Format gambar QRIS tidak didukung untuk komposisi kartu (harus PNG atau JPEG)');
    }
    const b64 = params.qrImageBuffer.toString('base64');
    qrContentSvg = `<image x="${qrX}" y="${qrY}" width="${qrSize}" height="${qrSize}" href="data:${mime};base64,${b64}" preserveAspectRatio="xMidYMid meet"/>`;
  } else {
    throw new Error('qrString atau qrImageBuffer wajib tersedia untuk merender kartu QRIS');
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <clipPath id="qrisCardClip">
      <rect x="58" y="156" width="684" height="862" rx="42" ry="42"/>
    </clipPath>
  </defs>

  <!-- Main Cyan Header/Body Background & White Bottom Footer -->
  <rect x="0" y="0" width="${width}" height="1058" fill="#00AED6"/>
  <rect x="0" y="1058" width="${width}" height="142" fill="#FFFFFF"/>

  <!-- Top Header: White Wallet Icon + "gopay merchant" -->
  <g transform="translate(116, 48)">
    <!-- Wallet Outer Silhouette -->
    <rect x="0" y="10" width="76" height="58" rx="16" fill="#FFFFFF"/>
    <path d="M10 10 C10 2, 18 0, 56 4 C64 5, 68 8, 68 13 L10 13 Z" fill="#FFFFFF"/>
    <!-- Wallet Clasp Slot -->
    <rect x="46" y="29" width="32" height="22" rx="11" fill="#00AED6"/>
    <circle cx="57" cy="40" r="5" fill="#FFFFFF"/>
    <text x="96" y="54" fill="#FFFFFF" font-family="${fontStack}" font-size="47" letter-spacing="-0.6">
      <tspan font-weight="700">gopay</tspan><tspan font-weight="400"> merchant</tspan>
    </text>
  </g>

  <!-- White Rounded QRIS Card -->
  <rect x="58" y="156" width="684" height="862" rx="42" ry="42" fill="#FFFFFF"/>

  <g clip-path="url(#qrisCardClip)">
    <!-- Subtle Geometric Pattern -->
    ${buildSideGeometricPattern()}

    <!-- Signature QRIS Red Triangles -->
    <polygon points="58,242 214,394 58,546" fill="#E21B3C"/>
    <polygon points="442,1018 742,812 742,1018" fill="#E21B3C"/>
  </g>

  <!-- Top Row inside Card: QRIS Official Emblem (Left) & GPN Emblem (Right) -->
  <g transform="translate(102, 186)">
    <!-- Bracket Frame + QRIS Wordmark -->
    <path d="M0 10 V0 H12 M116 32 V42 H104" fill="none" stroke="#111827" stroke-width="2.6" stroke-linecap="square"/>
    <!-- Q -->
    <rect x="6" y="8" width="24" height="24" rx="2" fill="none" stroke="#111827" stroke-width="5"/>
    <rect x="14" y="16" width="8" height="8" fill="#111827"/>
    <polygon points="24,26 33,35 28,35 21,28" fill="#111827"/>
    <!-- R -->
    <path d="M38 32 V8 H56 Q62 8 62 14.5 Q62 21 56 21 H44 M52 21 L62 32" fill="none" stroke="#111827" stroke-width="5" stroke-linejoin="round" stroke-linecap="square"/>
    <!-- I -->
    <rect x="70" y="6" width="6" height="28" fill="#111827"/>
    <!-- S -->
    <path d="M104 11 H87 Q84 11 84 15 Q84 19 88 19 H100 Q105 19 105 25 Q105 31 99 31 H83" fill="none" stroke="#111827" stroke-width="5" stroke-linecap="square" stroke-linejoin="round"/>
    <!-- QRIS Subtitle -->
    <text x="128" y="18" fill="#111827" font-family="${fontStack}" font-size="15.5" font-weight="600">QR Code Standar</text>
    <text x="128" y="38" fill="#111827" font-family="${fontStack}" font-size="15.5" font-weight="600">Pembayaran Nasional</text>
  </g>

  <!-- GPN Eagle Badge (Top Right) -->
  <g transform="translate(646, 174)">
    <!-- Stylized Wing / Shield -->
    <path d="M14 4 L40 20 L31 24 L48 34 L25 31 L22 44 L14 28 L4 34 L12 18 Z" fill="#E21B3C"/>
    <path d="M22 14 L38 22 L28 25 L34 33 L21 29 Z" fill="#1E3A8A"/>
    <text x="25" y="59" text-anchor="middle" fill="#1E3A8A" font-family="${fontStack}" font-size="18" font-weight="800" letter-spacing="0.5">GPN</text>
  </g>

  <!-- Merchant Name, NMID, Dynamic Amount & Terminal -->
  <text x="400" y="${merchantY}" text-anchor="middle" fill="#0F172A" font-family="${fontStack}" font-size="${merchantFontSize}" font-weight="700">${escapeXml(safeMerchant)}</text>
  ${
    resolvedNmid
      ? `<text x="400" y="${nmidY}" text-anchor="middle" fill="#334155" font-family="${fontStack}" font-size="16" font-weight="500">NMID: ${escapeXml(resolvedNmid)}</text>`
      : ''
  }
  ${
    formattedAmount
      ? `<text x="400" y="${amountY}" text-anchor="middle" fill="#0F172A" font-family="${fontStack}">
           <tspan font-size="25" font-weight="700">Rp </tspan><tspan font-size="42" font-weight="800">${escapeXml(formattedAmount)}</tspan>
         </text>`
      : `<text x="400" y="${amountY}" text-anchor="middle" fill="#0F172A" font-family="${fontStack}" font-size="24" font-weight="700">Scan QRIS untuk Bayar</text>`
  }
  ${
    terminalId
      ? `<text x="400" y="${terminalY}" text-anchor="middle" fill="#1E293B" font-family="${fontStack}" font-size="16" font-weight="500">${escapeXml(terminalId)}</text>`
      : ''
  }

  <!-- Clean White Quiet-Zone Box + QR Code -->
  <rect x="${qrX - 16}" y="${qrY - 16}" width="${qrSize + 32}" height="${qrSize + 32}" rx="6" fill="#FFFFFF"/>
  ${qrContentSvg}

  <!-- Validity Notice Inside Card -->
  <text x="400" y="886" text-anchor="middle" fill="#1E293B" font-family="${fontStack}" font-size="18">
    <tspan font-weight="400">Berlaku hanya untuk </tspan><tspan font-weight="700">1x transaksi</tspan>
  </text>
  ${
    expiryText
      ? `<text x="400" y="914" text-anchor="middle" fill="#1E293B" font-family="${fontStack}" font-size="18">
           <tspan font-weight="400">hingga </tspan><tspan font-weight="700">${escapeXml(expiryText)}</tspan>
         </text>`
      : ''
  }

  <!-- Bottom White Footer: Accepted Channels -->
  <text x="400" y="1102" text-anchor="middle" fill="#111827" font-family="${fontStack}" font-size="19" font-weight="700">Terima pembayaran QRIS dari mana saja</text>

  <g transform="translate(38, 1134)">
    <!-- gopay -->
    <g transform="translate(0, 0)">
      <rect x="0" y="3" width="26" height="20" rx="5" fill="#00AED6"/>
      <rect x="16" y="10" width="11" height="7" rx="3.5" fill="#FFFFFF"/>
      <circle cx="20" cy="13.5" r="1.8" fill="#00AED6"/>
      <text x="33" y="21" fill="#0F172A" font-family="${fontStack}" font-size="22" font-weight="700">gopay</text>
    </g>

    <!-- BCA -->
    <g transform="translate(124, 0)">
      <circle cx="13" cy="14" r="11" fill="#005BAA"/>
      <path d="M8 14 Q13 7 18 14 Q13 21 8 14 Z" fill="#FFFFFF"/>
      <text x="29" y="21" fill="#005BAA" font-family="${fontStack}" font-size="21" font-weight="800" font-style="italic">BCA</text>
    </g>

    <!-- mandiri -->
    <g transform="translate(226, 0)">
      <path d="M40 3 Q65 -1 82 5 Q68 9 42 7 Z" fill="#F59E0B"/>
      <text x="0" y="21" fill="#003D79" font-family="${fontStack}" font-size="20" font-weight="700">mandiri</text>
    </g>

    <!-- BNI -->
    <g transform="translate(328, 0)">
      <rect x="0" y="3" width="20" height="20" rx="3" fill="#F97316"/>
      <path d="M3 19 L17 6" stroke="#FFFFFF" stroke-width="2.5"/>
      <text x="24" y="21" fill="#006877" font-family="${fontStack}" font-size="22" font-weight="800">BNI</text>
    </g>

    <!-- BANK BRI -->
    <g transform="translate(414, 0)">
      <rect x="0" y="3" width="22" height="20" rx="4" fill="#FFFFFF" stroke="#00529C" stroke-width="2.2"/>
      <text x="11" y="17" text-anchor="middle" fill="#00529C" font-family="${fontStack}" font-size="11" font-weight="800">B</text>
      <text x="27" y="20" fill="#00529C" font-family="${fontStack}" font-size="16" font-weight="800">BANK BRI</text>
    </g>

    <!-- dan bank lainnya -->
    <text x="536" y="20" fill="#1E293B" font-family="${fontStack}" font-size="16" font-weight="500">dan bank lainnya</text>
  </g>
</svg>`;
}

export async function renderQrisCardPngBuffer(params: RenderQrisCardParams): Promise<Buffer> {
  const svg = buildQrisCardSvg(params);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 800 },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'DejaVu Sans',
    },
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}
