import test from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import {
  buildQrisCardSvg,
  extractNmidFromQrString,
  formatQrisExpiryText,
  renderQrisCardPngBuffer,
} from './qris-card.renderer';
import { resolveQrisCardImageBuffer } from './qris-image';
import { refreshConfig } from '../config/env';

test('QRIS Card Renderer builds SVG & PNG with .env store name, dynamic amount, and NMID extraction', async () => {
  const prevShop = process.env.SHOP_NAME;
  const prevMerchant = process.env.QRIS_MERCHANT_NAME;
  const prevNmid = process.env.QRIS_NMID;
  const prevTerm = process.env.QRIS_TERMINAL_ID;
  const prevEnabled = process.env.QRIS_CARD_ENABLED;

  process.env.SHOP_NAME = 'Toko Berkah Jaya';
  process.env.QRIS_MERCHANT_NAME = '';
  process.env.QRIS_NMID = '';
  process.env.QRIS_TERMINAL_ID = 'A02';
  process.env.QRIS_CARD_ENABLED = 'true';
  refreshConfig(process.env);

  try {
    // Subtag 02 inside Tag 26 holds Indonesian NMID
    const sub00 = '0015ID.CO.GOPAY.WWW';
    const sub02 = '0215ID1026638488621';
    const tag26Val = `${sub00}${sub02}`;
    const qrString = `00020101021226${String(tag26Val.length).padStart(2, '0')}${tag26Val}5204549953033605405123455802ID5910MYZZ STORE6007JAKARTA6304ABCD`;

    assert.equal(extractNmidFromQrString(qrString), 'ID1026638488621');

    const svg = buildQrisCardSvg({
      qrString,
      amount: 12345,
      expiresAt: '2026-12-11T15:48:00.000Z',
    });

    assert.ok(svg.includes('Toko Berkah Jaya'));
    assert.ok(svg.includes('NMID: ID1026638488621'));
    assert.ok(svg.includes('12.345'));
    assert.ok(svg.includes('A02'));
    assert.ok(svg.includes('11 Des 2026 22:48 WIB'));

    const pngFromQrString = await resolveQrisCardImageBuffer({
      qrString,
      amount: 12345,
      expiresAt: '2026-12-11T15:48:00.000Z',
    });
    assert.equal(pngFromQrString.subarray(0, 4).toString('hex'), '89504e47');
    assert.ok(pngFromQrString.length > 20_000);

    // Also verify wrapping an existing raw QR PNG buffer
    const rawQrPng = await QRCode.toBuffer(qrString, { width: 320, margin: 1 });
    const pngFromBuffer = await renderQrisCardPngBuffer({
      qrImageBuffer: rawQrPng,
      amount: 5000,
      merchantName: 'Sync v2',
      nmid: 'ID1026638488621',
    });
    assert.equal(pngFromBuffer.subarray(0, 4).toString('hex'), '89504e47');
    assert.ok(pngFromBuffer.length > 20_000);

    const expirySample = formatQrisExpiryText('2026-12-11T15:48:00.000Z', 'Asia/Jakarta');
    assert.equal(expirySample, '11 Des 2026 22:48 WIB');
  } finally {
    if (prevShop === undefined) delete process.env.SHOP_NAME;
    else process.env.SHOP_NAME = prevShop;
    if (prevMerchant === undefined) delete process.env.QRIS_MERCHANT_NAME;
    else process.env.QRIS_MERCHANT_NAME = prevMerchant;
    if (prevNmid === undefined) delete process.env.QRIS_NMID;
    else process.env.QRIS_NMID = prevNmid;
    if (prevTerm === undefined) delete process.env.QRIS_TERMINAL_ID;
    else process.env.QRIS_TERMINAL_ID = prevTerm;
    if (prevEnabled === undefined) delete process.env.QRIS_CARD_ENABLED;
    else process.env.QRIS_CARD_ENABLED = prevEnabled;
    refreshConfig(process.env);
  }
});
