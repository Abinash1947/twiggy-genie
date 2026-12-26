/** The green and red square marks printed on Indian food packaging. */
export function VegMark({ type }: { type: string }) {
  const label = type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return <span className={`mark mark-${type}`} role="img" aria-label={label} title={label} />;
}
export function Spice({ level }: { level: number }) {
  if (!level) return null;
  return <span className="spice" title={`Spice ${level} of 5`} aria-label={`Spice ${level} of 5`}>{Array.from({ length: 5 }, (_, i) => <i key={i} className={i < level ? 'on' : ''} />)}</span>;
}
export const ErrorLine = ({ text }: { text: string }) => (text ? <p className="error" role="alert">{text}</p> : null);
