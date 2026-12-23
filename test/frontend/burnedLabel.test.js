import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { HistoryPanel } from '../../frontend/src/app/contexts/profile/ProfilePanels';

describe('BURNED durum etiketi', () => {
  afterEach(cleanup);
  it.each([['TR', 'Hazineye aktarıldı'], ['EN', 'Sent to treasury']])('%s geçmiş satırı', (lang, label) => {
    render(React.createElement(HistoryPanel, { lang, tradeHistory: [{ _id: 'a', status: 'BURNED', financials: {} }] }));
    expect(screen.getByText(label)).toBeTruthy();
  });

  it('işlem odası modelinde yakma dili yok', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/app/contexts/trade-room/tradeDecisionModel.js'), 'utf8');
    expect(source).toContain("BURNED: { TR: 'Hazineye aktarıldı', EN: 'Sent to treasury' }");
    expect(source).not.toMatch(/yakıl|Yakıl|'Burned'|Trade burned|was burned/);
  });
});
