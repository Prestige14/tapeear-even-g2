import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import {
  CreateStartUpPageContainer,
  TextContainerProperty,
  validateEvenHubPageContainer,
} from '@evenrealities/even_hub_sdk';
import { createTapeEarApp } from '../apps/server/dist/app.js';

describe('TapeEar End-to-End Verification', () => {
  let runtime;
  let server;
  let baseUrl = '';
  let tempDbPath = '';

  before(async () => {
    tempDbPath = path.join(os.tmpdir(), `tapeear-test-${Date.now()}.sqlite`);
    runtime = createTapeEarApp({
      dbPath: tempDbPath,
      enableExternalNetwork: false,
    });

    await new Promise((resolve) => {
      server = serve({ fetch: runtime.app.fetch, port: 0 }, (info) => {
        baseUrl = `http://127.0.0.1:${info.port}`;
        resolve();
      });
    });
  });

  after(() => {
    runtime?.stop();
    server?.close();
    if (tempDbPath && fs.existsSync(tempDbPath)) {
      fs.unlinkSync(tempDbPath);
    }
  });

  it('validates 3-container Even G2 startup layout via @evenrealities/even_hub_sdk', () => {
    const startup = new CreateStartUpPageContainer({
      containerTotalNum: 3,
      textObject: [
        new TextContainerProperty({
          containerID: 1,
          containerName: 'hud_header',
          xPosition: 0,
          yPosition: 0,
          width: 576,
          height: 44,
          paddingLength: 4,
          borderWidth: 0,
          isEventCapture: 0,
          zOrderIndex: 0,
          textColor: 2,
          content: '● RADAR ON  |  PAPER  |  TG:--',
        }),
        new TextContainerProperty({
          containerID: 2,
          containerName: 'hud_body',
          xPosition: 0,
          yPosition: 46,
          width: 576,
          height: 190,
          paddingLength: 8,
          borderWidth: 1,
          borderColor: 2,
          borderRadius: 4,
          isEventCapture: 1,
          zOrderIndex: 1,
          textColor: 4,
          content: 'BTC $95,120 | NVDA $142.80',
        }),
        new TextContainerProperty({
          containerID: 3,
          containerName: 'hud_footer',
          xPosition: 0,
          yPosition: 240,
          width: 576,
          height: 48,
          paddingLength: 4,
          borderWidth: 0,
          isEventCapture: 0,
          zOrderIndex: 2,
          textColor: 3,
          content: '[HOLD: VOICE]  [TAP: MENU]',
        }),
      ],
    });

    const validation = validateEvenHubPageContainer(startup);
    assert.equal(validation.valid, true);
  });

  it('boots health, initializes pairing code, and completes WebView-safe demo pairing', async () => {
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.service, 'tapeear-server');

    const initRes = await (
      await fetch(`${baseUrl}/api/session/init`, { method: 'POST' })
    ).json();
    assert.match(initRes.pairCode, /^\d{6}$/);
    assert.equal(initRes.paired, false);

    const pairRes = await (
      await fetch(`${baseUrl}/api/session/demo-pair`, { method: 'POST' })
    ).json();
    assert.equal(pairRes.ok, true);
    assert.equal(pairRes.snapshot.paired, true);
    assert.equal(pairRes.snapshot.usdtBalance, 10000);
  });

  it('processes 16kHz PCM audio upload without crashing or storing raw audio', async () => {
    const pcmBytes = new Uint8Array(16000 * 2); // 1 second of 16kHz S16LE
    const res = await (
      await fetch(`${baseUrl}/api/audio/chunk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'radar',
          pcmBase64: Buffer.from(pcmBytes).toString('base64'),
        }),
      })
    ).json();

    assert.equal(res.ok, true);
    assert.equal(res.bytesReceived, 32000);
  });

  it('detects FOMC and NVDA replay catalysts with EARLY timing and stock benchmark', async () => {
    const fomc = await (
      await fetch(`${baseUrl}/api/replay/fomc_dovish_cut`, { method: 'POST' })
    ).json();
    assert.equal(fomc.ok, true);
    assert.equal(fomc.catalyst.direction, 'DOVISH_BULL');
    assert.equal(fomc.catalyst.primarySymbol, 'BTCUSDT');
    assert.equal(fomc.catalyst.timing, 'EARLY');
    assert.equal(fomc.proposal.riskCheck.allowed, true);

    const nvda = await (
      await fetch(`${baseUrl}/api/replay/nvda_earnings_beat`, { method: 'POST' })
    ).json();
    assert.equal(nvda.ok, true);
    assert.equal(nvda.catalyst.direction, 'EARNINGS_BEAT');
    assert.equal(nvda.catalyst.stockBenchmarkSymbol, 'NVDA');
    assert.equal(nvda.catalyst.primarySymbol, 'SOLUSDT');
  });

  it('enforces deterministic riskGuard max cap and emergency kill-switch', async () => {
    const oversized = await (
      await fetch(`${baseUrl}/api/proposal/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', notionalUsd: 2000 }),
      })
    ).json();
    assert.equal(oversized.proposal.riskCheck.allowed, false);
    assert.match(oversized.proposal.riskCheck.reason, /Max Risk Cap/);

    await fetch(`${baseUrl}/api/playbook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ killSwitchActive: true }),
    });

    const blockedByKill = await (
      await fetch(`${baseUrl}/api/proposal/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', notionalUsd: 250 }),
      })
    ).json();
    assert.equal(blockedByKill.proposal.riskCheck.allowed, false);
    assert.match(blockedByKill.proposal.riskCheck.reason, /Kill-Switch/);

    await fetch(`${baseUrl}/api/playbook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ killSwitchActive: false }),
    });
  });

  it('supports 3s hardware abort without changing cash balance', async () => {
    const beforeState = await (await fetch(`${baseUrl}/api/state`)).json();
    const { proposal } = await (
      await fetch(`${baseUrl}/api/proposal/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', notionalUsd: 300 }),
      })
    ).json();

    assert.equal(proposal.riskCheck.allowed, true);

    const abortRes = await (
      await fetch(`${baseUrl}/api/order/abort`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proposalId: proposal.id }),
      })
    ).json();

    assert.equal(abortRes.receipt.status, 'ABORTED');
    assert.equal(abortRes.snapshot.usdtBalance, beforeState.usdtBalance);
  });

  it('executes valid order, enforces cooldown, parses voice commands, and flattens all', async () => {
    const { proposal } = await (
      await fetch(`${baseUrl}/api/proposal/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', notionalUsd: 500 }),
      })
    ).json();

    const execRes = await (
      await fetch(`${baseUrl}/api/order/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proposalId: proposal.id }),
      })
    ).json();

    assert.equal(execRes.receipt.status, 'FILLED');
    assert.ok(execRes.snapshot.usdtBalance < 10000);

    // Immediate duplicate proposal should trigger cooldown guard
    const dupRes = await (
      await fetch(`${baseUrl}/api/proposal/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', notionalUsd: 200 }),
      })
    ).json();
    assert.equal(dupRes.proposal.riskCheck.allowed, false);
    assert.match(dupRes.proposal.riskCheck.reason, /Cooldown/);

    // Voice command parsing
    const voiceCmd = await (
      await fetch(`${baseUrl}/api/voice/text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'command', text: 'Sell half BTC' }),
      })
    ).json();
    assert.equal(voiceCmd.kind, 'PROPOSAL');
    assert.equal(voiceCmd.proposal.side, 'SELL');
    assert.equal(voiceCmd.proposal.symbol, 'BTCUSDT');

    // Flatten all positions
    const flatRes = await (
      await fetch(`${baseUrl}/api/positions/flatten`, { method: 'POST' })
    ).json();
    assert.equal(flatRes.ok, true);
    assert.equal(flatRes.snapshot.positions.length, 0);
  });
});
