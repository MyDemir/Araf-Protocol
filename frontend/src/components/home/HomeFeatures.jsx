import { BadgeCheck, BellRing, CirclePause, Coins, Flame, Handshake, KeyRound, ShieldCheck, Timer } from 'lucide-react';
import HomeSectionHeader from './HomeSectionHeader';

const ICONS = {
  custody: ShieldCheck,
  bond: Coins,
  window: Timer,
  ping: BellRing,
  bleed: Flame,
  settle: Handshake,
  tier: BadgeCheck,
  pause: CirclePause,
  owner: KeyRound,
};

// [TR] Kontrattan doğrulanabilen özellikler (kaynak satırları homeContent.js'te). Tıklanmayan öğeler olduğu için
//      kart/hover yok: tek yüzey içinde sakin bir liste; ikon başlığın yanında küçük işaret.
// [EN] Contract-verifiable features. Items are not clickable, so no per-item card or hover: one surface, calm list.
const HomeFeatures = ({ content }) => (
  <section className="mb-10 md:mb-14 min-w-0" data-testid="home-features" aria-labelledby="home-features-title">
    <HomeSectionHeader eyebrow={content.eyebrow} title={content.title} id="home-features-title" />
    <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-6 rounded-2xl border border-borderSubtle bg-surface p-5 md:p-6">
      {content.items.map((item) => {
        const Icon = ICONS[item.key] || ShieldCheck;
        return (
          <li key={item.key} className="min-w-0">
            <div className="mb-1.5 flex items-center gap-2.5">
              <Icon className={`h-4 w-4 shrink-0 ${item.key === 'bleed' ? 'text-danger' : 'text-textMuted'}`} strokeWidth={1.8} aria-hidden="true" />
              <p className="min-w-0 text-sm font-bold text-textPrimary">{item.title}</p>
            </div>
            <p className="text-sm text-textSecondary leading-relaxed">{item.text}</p>
          </li>
        );
      })}
    </ul>
  </section>
);

export default HomeFeatures;
