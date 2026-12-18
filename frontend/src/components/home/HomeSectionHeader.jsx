// [TR] Ana sayfa bölüm başlığı: isteğe bağlı küçük üst etiket + başlık. İçerik taşımayan etiket verilmez.
// [EN] Home section header: optional eyebrow + title. Omit the eyebrow when it adds nothing.
// [TR] Marka yeşili açık zeminde küçük metin için 4.5:1'in altında; açık temada textSecondary (HomeHero kalıbı).
// [EN] Brand green fails 4.5:1 for small text on light; textSecondary in day theme (same pattern as HomeHero).
const HomeSectionHeader = ({ eyebrow, title, id, tone = 'brand', className = '' }) => (
  <div className={`mb-5 min-w-0 ${className}`}>
    {eyebrow && <p className={`text-sm font-semibold mb-1.5 ${tone === 'muted' ? 'text-textMuted' : 'text-textSecondary [:root[data-theme=night]_&]:text-brand'}`}>{eyebrow}</p>}
    {title && <h2 id={id} className="text-xl md:text-2xl font-bold text-textPrimary tracking-tight text-balance">{title}</h2>}
  </div>
);

export default HomeSectionHeader;
