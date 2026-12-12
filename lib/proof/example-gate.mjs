/** The example card is for viewports at least 1024px wide, including after a resize. */
export function bindExampleGate(media, onMatch) {
  if (!media || typeof onMatch !== 'function') return () => {};
  const notify = () => onMatch(media.matches === true);
  notify();
  if (typeof media.addEventListener === 'function') media.addEventListener('change', notify);
  return () => {
    if (typeof media.removeEventListener === 'function') media.removeEventListener('change', notify);
  };
}
