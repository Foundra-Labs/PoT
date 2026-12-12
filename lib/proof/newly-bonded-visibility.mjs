/** Keep one bounded launch-event teaser for guests and pay-as-you-go accounts. */
export function visibleBondFeed(feed, access) {
  if (access?.tools === true) return { ...feed, preview: false };
  return {
    ...feed, preview: true,
    tokens: feed.tokens.slice(0, 12).map(({ rank, ...event }) => event),
  };
}
