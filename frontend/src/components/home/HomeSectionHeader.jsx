// [TR] Ana sayfa bölüm başlığı: isteğe bağlı küçük üst etiket + başlık. İçerik taşımayan etiket verilmez.
// [EN] Home section header: optional eyebrow + title. Omit the eyebrow when it adds nothing.
const HomeSectionHeader = ({ eyebrow, title, id, tone = 'brand', className = '' }) => (
  <div className={`mb-5 min-w-0 ${className}`}>
    {eyebrow && <p className={`text-sm font-semibold mb-1.5 ${tone === 'muted' ? 'text-textMuted' : 'text-brand'}`}>{eyebrow}</p>}
    {title && <h2 id={id} className="text-xl md:text-2xl font-bold text-textPrimary tracking-tight text-balance">{title}</h2>}
  </div>
);

export default HomeSectionHeader;
