import fs from 'fs';
import path from 'path';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../frontend/src/components/PIIDisplay', () => ({ default: () => null }));
vi.mock('../../frontend/src/components/SettlementProposalCard', () => ({ default: () => null }));

import { buildAppViews } from '../../frontend/src/app/AppViews';
import { getHomeContent, HOME_VIDEO_EMBED_URL, HOME_VIDEO_ID, HOME_VIDEO_URL } from '../../frontend/src/app/homeContent';

afterEach(() => cleanup());

const baseCtx = (extra = {}) => ({
  lang: 'EN',
  setLang: vi.fn(),
  currentView: 'home',
  setCurrentView: vi.fn(),
  // [TR] openCreateOrder AppViews içinde türetilir: oturum varsa handleOpenMakerModal, yoksa handleAuthAction.
  //      newTxBlocked = isPaused || txGate.blocked.
  isConnected: true,
  isAuthenticated: true,
  handleOpenMakerModal: vi.fn(),
  handleAuthAction: vi.fn(),
  isPaused: false,
  protocolStats: null,
  statsLoading: false,
  statsError: false,
  fetchStats: vi.fn(),
  protocolFeeConfig: null,
  activeEscrows: [],
  activeEscrowCounts: { LOCKED: 0, PAID: 0, CHALLENGED: 0 },
  SUPPORTED_TOKEN_ADDRESSES: {},
  tokenDecimalsMap: {},
  isSupportedChainId: () => true,
  formatAddress: (a) => String(a),
  chainFallback: { active: false },
  ...extra,
});

const renderHome = (extra) => {
  const ctx = baseCtx(extra);
  render(<div>{buildAppViews(ctx).renderHome()}</div>);
  return ctx;
};

describe('Ana sayfa (tanıtım)', () => {
  it('EN: hero, tüm bölümler ve korunan testid’ler görünür', () => {
    renderHome();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('It makes dishonesty expensive.');
    for (const id of ['home-hero', 'home-stats', 'home-about', 'home-video', 'home-philosophy', 'home-features', 'home-how-it-works', 'home-faq']) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    expect(screen.getByText('Trust the Time, Not the Oracle.', { selector: 'h2' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Common questions' })).toHaveAttribute('data-testid', 'home-faq');
    expect(screen.getByRole('region', { name: 'The contract decides, not the backend.' })).toHaveAttribute('data-testid', 'home-how-it-works');
    expect(within(screen.getByTestId('home-features')).getAllByRole('listitem')).toHaveLength(getHomeContent('EN').features.items.length);
  });

  it('TR: Türkçe metin ve karakterler doğru', () => {
    renderHome({ lang: 'TR' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Dürüstsüzlüğü pahalıya mal eder.');
    expect(screen.getByText('Zamana Güven, Hakeme Değil.', { selector: 'h2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pazara git/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ Emir oluştur' })).toBeInTheDocument();
    expect(screen.getByText('Sık sorulanlar')).toBeInTheDocument();
  });

  it('düğme davranışı aynı: pazar, emir oluştur ve newTxBlocked kilidi', async () => {
    const user = userEvent.setup();
    const ctx = renderHome();
    await user.click(screen.getByRole('button', { name: /Open market/ }));
    expect(ctx.setCurrentView).toHaveBeenCalledWith('market');
    await user.click(screen.getByRole('button', { name: '+ Create order' }));
    expect(ctx.handleOpenMakerModal).toHaveBeenCalledTimes(1);
    cleanup();
    const guest = renderHome({ isAuthenticated: false });
    await user.click(screen.getByRole('button', { name: '+ Create order' }));
    expect(guest.handleAuthAction).toHaveBeenCalledTimes(1);
    expect(guest.handleOpenMakerModal).not.toHaveBeenCalled();
    cleanup();
    const blocked = renderHome({ isPaused: true });
    const create = screen.getByRole('button', { name: '+ Create order' });
    expect(create).toBeDisabled();
    await user.click(create);
    expect(blocked.handleOpenMakerModal).not.toHaveBeenCalled();
    cleanup();
    renderHome({ txGate: { blocked: true } });
    expect(screen.getByRole('button', { name: '+ Create order' })).toBeDisabled();
  });

  it('video: başta yalnız poster (iframe/istek yok), tıklayınca dnt=1 Vimeo oynatıcısı; yeni sekme bağlantısı kalır', async () => {
    const user = userEvent.setup();
    renderHome();
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    const play = screen.getByRole('button', { name: /Play the Araf intro video/ });
    expect(play).toHaveAttribute('type', 'button');
    // [TR] Klavye ile erişilebilir: odaklanıp Enter ile açılır. [EN] Keyboard accessible.
    play.focus();
    expect(play).toHaveFocus();
    await user.keyboard('{Enter}');
    const frame = screen.getByTestId('home-video-player');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('src', `https://player.vimeo.com/video/${HOME_VIDEO_ID}?dnt=1`);
    expect(frame).toHaveAttribute('title', 'Araf intro video (Vimeo)');
    expect(frame).toHaveAttribute('loading', 'lazy');
    expect(frame).toHaveAttribute('allow', 'autoplay; fullscreen; picture-in-picture');
    expect(frame).toHaveAttribute('allowfullscreen');
    expect(frame).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    expect(screen.queryByRole('button', { name: /Play the Araf intro video/ })).not.toBeInTheDocument();
    const link = screen.getByTestId('home-video-link');
    expect(link).toHaveAttribute('href', HOME_VIDEO_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel').split(' ')).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
    expect(HOME_VIDEO_URL).toBe(`https://vimeo.com/${HOME_VIDEO_ID}`);
    expect(HOME_VIDEO_EMBED_URL).toBe(`https://player.vimeo.com/video/${HOME_VIDEO_ID}?dnt=1`);
  });

  it('CSP: frame-src yalnız Vimeo oynatıcısı ve gömme URL’iyle uyumlu; frame-ancestors none', () => {
    const cfg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
    const csp = cfg.headers.flatMap((h) => h.headers).find((i) => i.key === 'Content-Security-Policy').value;
    const dir = (n) => (csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${n} `)) || '').split(/\s+/).slice(1);
    expect(dir('frame-src')).toEqual(['https://player.vimeo.com']);
    expect(new URL(HOME_VIDEO_EMBED_URL).origin).toBe('https://player.vimeo.com');
    expect(dir('frame-ancestors')).toEqual(["'none'"]);
    expect(dir('script-src')).toEqual(["'self'"]);
    expect(dir('child-src')).toEqual([]);
  });

  it('video TR: düğme etiketi Türkçe', async () => {
    const user = userEvent.setup();
    renderHome({ lang: 'TR' });
    await user.click(screen.getByRole('button', { name: /Araf tanıtım videosunu oynat/ }));
    expect(screen.getByTestId('home-video-player')).toHaveAttribute('title', 'Araf tanıtım videosu (Vimeo)');
  });

  it('istatistik yokken tire, hata varken tekrar dene fetchStats çağırır', async () => {
    const user = userEvent.setup();
    const ctx = renderHome({ statsError: true });
    expect(within(screen.getByTestId('home-stats')).getAllByText('—').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(ctx.fetchStats).toHaveBeenCalledTimes(1);
  });

  it('yedek mod paneli yalnız aktifken görünür', () => {
    renderHome();
    expect(screen.queryByTestId('chain-fallback-panel')).not.toBeInTheDocument();
    cleanup();
    renderHome({ chainFallback: { active: true, trades: [], loading: false, loadedAt: 1, submitManualId: vi.fn(), openTrade: vi.fn() } });
    expect(screen.getByTestId('chain-fallback-panel')).toBeInTheDocument();
  });

  it('metinde abartılı ya da yanlış güvence iddiası yok; testnet/denetimsiz notu var', () => {
    for (const lang of ['TR', 'EN']) {
      const json = JSON.stringify(getHomeContent(lang));
      expect(json).not.toMatch(/risksiz|risk[- ]free|denetlendi|denetimden geçti|audited by|is audited|guarantee|garanti/i);
      // [TR] Denetçi bulgusu: çıkış taraf hareketi bekler; "her zaman kapatılabilir" garanti verilemez.
      expect(json).not.toMatch(/her zaman kapatılabilir|can always be closed/i);
      // [TR] Dağıtım Base Sepolia testnet (README.md:17, :188); "zincirde doğrulanabilir" bugün doğru değil.
      expect(json).not.toMatch(/zincirde doğrulanabilir|verifiable on-chain/i);
      expect(getHomeContent(lang).hero.eyebrow).toMatch(/Base Sepolia testnet/);
    }
    renderHome();
    expect(screen.getByTestId('home-status-note')).toHaveTextContent(/not externally audited/);
  });
});

// [TR] Metindeki sayılar kontrat sabitlerinden sapmasın. [EN] Copy numbers must match the contract constants.
describe('ana sayfa metni ↔ ArafEscrow sabitleri', () => {
  const sol = fs.readFileSync(path.resolve(process.cwd(), '../contracts/src/ArafEscrow.sol'), 'utf8');
  const hours = (name) => Number(sol.match(new RegExp(`${name}\\s*=\\s*(\\d+)\\s*hours`))[1]);
  const bps = (name) => Number(sol.match(new RegExp(`${name}\\s*=\\s*([\\d_]+)\\s*;`))[1].replace(/_/g, ''));

  it('süreler ve oranlar', () => {
    const payment = hours('PAYMENT_WINDOW');
    const grace = hours('GRACE_PERIOD');
    const principalStart = grace + hours('USDT_DECAY_START');
    const maxBleed = hours('MAX_BLEEDING');
    const penaltyPct = bps('AUTO_RELEASE_PENALTY_BPS') / 100;
    expect([payment, grace, principalStart, maxBleed, penaltyPct]).toEqual([48, 48, 144, 240, 2]);
    expect(sol).toMatch(/t\.pingedAt \+ 24 hours/);

    const tr = getHomeContent('TR');
    const en = getHomeContent('EN');
    expect(tr.philosophy.bleed.map((s) => [s.from, s.to])).toEqual([[0, grace], [grace, principalStart], [principalStart, maxBleed]]);
    expect(en.philosophy.bleed.map((s) => [s.from, s.to])).toEqual(tr.philosophy.bleed.map((s) => [s.from, s.to]));
    const feat = (c, k) => c.features.items.find((i) => i.key === k).text;
    expect(feat(tr, 'window')).toContain(`${payment} saat`);
    expect(feat(en, 'window')).toContain(`${payment} hours`);
    expect(feat(tr, 'window')).toContain(`%${penaltyPct}`);
    expect(feat(en, 'window')).toContain(`${penaltyPct}%`);
    expect(feat(tr, 'bleed')).toContain(`${principalStart}.`);
    expect(feat(tr, 'bleed')).toContain(`${maxBleed}.`);
    expect(feat(en, 'bleed')).toContain(`hour ${maxBleed}`);
  });

  it('teminat aralığı ve tier sayısı', () => {
    const maker = [0, 1, 2, 3, 4].map((t) => bps(`MAKER_BOND_TIER${t}_BPS`) / 100);
    const taker = [0, 1, 2, 3, 4].map((t) => bps(`TAKER_BOND_TIER${t}_BPS`) / 100);
    expect(sol).toMatch(/if \(_tier > 4\) revert InvalidTier\(\)/);
    const tr = getHomeContent('TR').features.items.find((i) => i.key === 'bond').text;
    expect(tr).toContain(`%${Math.min(...maker)}–${Math.max(...maker)}`);
    expect(tr).toContain(`%${Math.min(...taker)}–${Math.max(...taker)}`);
    // [TR] Tier 0 teminatsız; Tier 1→4 azalan (denetçi bulgusu: "üst tier daha düşük" Tier 0 için yanlıştı).
    expect(maker[0]).toBe(0);
    expect(taker[0]).toBe(0);
    const tierTr = getHomeContent('TR').features.items.find((i) => i.key === 'tier').text;
    const tierEn = getHomeContent('EN').features.items.find((i) => i.key === 'tier').text;
    expect(tierTr).toContain(`satıcı %${maker[1]}→%${maker[4]}, alıcı %${taker[1]}→%${taker[4]}`);
    expect(tierEn).toContain(`seller ${maker[1]}%→${maker[4]}%, buyer ${taker[1]}%→${taker[4]}%`);
    expect(tierTr).toContain('Tier 0’da teminat yoktur');
    expect(bps('GOOD_REP_DISCOUNT_BPS')).toBe(100);
    expect(bps('BAD_REP_PENALTY_BPS')).toBe(300);
    expect(tierTr).toMatch(/1 yüzde puan düşürür; herhangi bir risk puanı 3 yüzde puan/);
    expect(tierEn).toMatch(/1 percentage point; any risk points raise it by 3/);
    // [TR] Ücret tavanı: MAX_FEE_CONFIG_BPS / 100 = sahip kartındaki yüzde.
    const feeCapPct = Number(sol.match(/MAX_FEE_CONFIG_BPS\s*=\s*([\d_]+)/)[1].replace(/_/g, '')) / 100;
    expect(getHomeContent('TR').features.items.find((i) => i.key === 'owner').text).toContain(`en fazla %${feeCapPct}`);
    expect(getHomeContent('EN').features.items.find((i) => i.key === 'owner').text).toContain(`at most ${feeCapPct}%`);
  });

  it('duraklatma yalnız emir oluşturma ve eşleşmede; çekme/kurtarma fonksiyonu yok', () => {
    const paused = [...sol.matchAll(/function (\w+)\([^)]*\)[^{;]*whenNotPaused/gs)].map((m) => m[1]).sort();
    expect(paused).toEqual(['createBuyOrder', 'createSellOrder', 'fillBuyOrder', 'fillSellOrder']);
    const fns = [...sol.matchAll(/function (\w+)\s*\(/g)].map((m) => m[1]);
    expect(fns.filter((f) => /withdraw|rescue|sweep|emergency/i.test(f))).toEqual(['withdrawSettlement']);
  });
});

describe('SSS (homeContent.faq.items)', () => {
  const sol = fs.readFileSync(path.resolve(process.cwd(), '../contracts/src/ArafEscrow.sol'), 'utf8');
  const num = (name) => Number(sol.match(new RegExp(`${name}\\s*=\\s*([\\d_]+)\\s*;`))[1].replace(/_/g, ''));
  const tr = getHomeContent('TR').faq.items;
  const en = getHomeContent('EN').faq.items;

  it('TR ve EN soru sayısı eşit; en az 16 soru; her soru ve cevap dolu', () => {
    expect(tr.length).toBe(en.length);
    expect(tr.length).toBeGreaterThanOrEqual(16);
    for (const item of [...tr, ...en]) {
      expect(item.q.trim()).not.toBe('');
      expect(item.a.trim()).not.toBe('');
      // [TR] {fee} içeren her cevabın, ücret bilinmediğinde kullanılacak yedeği vardır.
      if (item.a.includes('{fee}')) expect(item.aNoFee.trim()).not.toBe('');
    }
    expect(new Set(tr.map((i) => i.q)).size).toBe(tr.length);
    expect(new Set(en.map((i) => i.q)).size).toBe(en.length);
    expect(tr.map((i) => i.a.includes('{fee}'))).toEqual(en.map((i) => i.a.includes('{fee}')));
  });

  it.each(['TR', 'EN'])('%s: ekranda {fee} kalmaz (ücret biliniyorsa da bilinmiyorsa da)', (lang) => {
    renderHome({ lang, protocolFeeConfig: { takerFeeBps: 15, makerFeeBps: 15 } });
    expect(screen.getByTestId('home-faq').querySelectorAll('details')).toHaveLength(getHomeContent(lang).faq.items.length);
    expect(screen.getByTestId('home-faq').textContent).not.toContain('{fee}');
    expect(screen.getByTestId('home-faq').textContent).toMatch(/0[.,]15/);
    cleanup();
    renderHome({ lang, protocolFeeConfig: null });
    expect(screen.getByTestId('home-faq').textContent).not.toContain('{fee}');
  });

  it('rakamlar kontrat sabitleriyle uyumlu; mutlak ifade ve hakem çağrışımı yok', () => {
    const maker = [1, 2, 3, 4].map((t) => num(`MAKER_BOND_TIER${t}_BPS`) / 100);
    const taker = [1, 2, 3, 4].map((t) => num(`TAKER_BOND_TIER${t}_BPS`) / 100);
    const pairs = maker.map((m, i) => `${m}%/${taker[i]}%`);
    const tierEn = en.find((i) => i.q === 'What are the tiers and bond rates?').a;
    expect(tierEn).toContain(`${pairs[0]}, ${pairs[1]}, ${pairs[2]} and ${pairs[3]}`);
    const feeCapBps = num('MAX_FEE_CONFIG_BPS');
    expect(en.find((i) => i.q.startsWith('How high can fees go')).a).toContain(`${feeCapBps.toLocaleString('en-US')} bps (${feeCapBps / 100}%)`);
    expect(sol).toMatch(/PAYMENT_WINDOW\s*=\s*48 hours/);
    expect(sol).toMatch(/MAKER_CHALLENGE_WINDOW\s*=\s*24 hours/);
    expect(sol).toMatch(/AUTO_RELEASE_PENALTY_BPS\s*=\s*200/);
    expect(sol).toMatch(/_tier == 0 \? 0 : uint16\(makerFeeBps\)/);
    expect(sol).toMatch(/DUST_LIMIT\s*=\s*0\.001 ether/);
    expect(sol).toMatch(/WALLET_AGE_MIN\s*=\s*2 days/);
    // [TR] Düzeltme 1: owner cevabı onlyOwner fonksiyon listesiyle eşleşir; iptal "nötr" değil; yakım hazineye gider.
    const ownerFns = [...sol.matchAll(/function (\w+)\([^)]*\)[^{;]*\bonlyOwner\b/gs)].map((m) => m[1]).sort();
    expect(ownerFns).toEqual(['cancelTreasuryChange', 'executeTreasuryChange', 'pause', 'setCooldownConfig', 'setFeeConfig', 'setReputationPolicy', 'setReputationTierThresholds', 'setTokenConfig', 'setTreasury', 'unpause']);
    const ownerEn = en.find((i) => i.q === 'What can the contract owner do?').a;
    const ownerTr = tr.find((i) => i.q.startsWith('Kontrat sahibi')).a;
    for (const re of [/fees/, /cooldowns/, /supported tokens/, /reputation policy/, /tier thresholds/, /treasury/, /pause/]) expect(ownerEn).toMatch(re);
    for (const re of [/Ücreti/, /bekleme/, /token/, /itibar politikasını/, /tier eşiklerini/, /hazine/, /duraklat/]) expect(ownerTr).toMatch(re);
    expect(sol).toMatch(/TREASURY_CHANGE_DELAY\s*=\s*7 days/);
    expect(ownerEn).toMatch(/7 days/);
    expect(ownerTr).toMatch(/7 gün/);
    expect(en.find((i) => i.q === 'How does mutual cancel work?').a).not.toMatch(/neutral/i);
    expect(tr.find((i) => i.q.startsWith('Karşılıklı iptal')).a).not.toMatch(/nötr/i);
    expect(sol).toMatch(/mutualCancelPenaltyPts\s*=\s*20/);
    expect(en.find((i) => i.q === 'What is the bleeding escrow?').a).toMatch(/treasury/);
    expect(tr.find((i) => i.q === 'Eriyen kasa nedir?').a).toMatch(/hazine/);
    expect(`${en.map((i) => i.a).join(' ')} ${tr.map((i) => i.a).join(' ')}`).not.toMatch(/burned|yakılır/i);
    for (const item of [...tr, ...en]) {
      expect(`${item.q} ${item.a} ${item.aNoFee || ''}`).not.toMatch(/risksiz|risk[- ]free|always|every time|her zaman|garanti|guarantee|oracle|kâhin/i);
    }
  });
});
