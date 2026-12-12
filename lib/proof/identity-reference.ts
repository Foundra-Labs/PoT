// Source-reported wallet labels. These are listings, not independent identity verification.
export const referenceWallets = [
  ['Cupsey', 'Cupseyy', '2fg5QD1eD7rzNNCsvnhmXFm5hqNgwTTG8p7kQ6f3rx6f', 'KOL Explorer', 'https://kolexplorer.com/kol/cupsey'],
  ['Cupsey', 'Cupseyy', 'suqh5sHtr8HyJ7q8scBimULPkPpA557prMG47xCHQfK', 'uwuu', 'https://uwuu.ai/trader/suqh5sHtr8HyJ7q8scBimULPkPpA557prMG47xCHQfK'],
  ['Ansem', 'blknoiz06', 'AVAZvHLR2PcWpDf8BXY4rVxNHYRBytycHkcB5z5QNXYm', 'KOL Explorer', 'https://kolexplorer.com/kol/ansem'],
  ['LJC', 'OnlyLJC', '6HJetMbdHBuk3mLUainxAPpBpWzDgYbHGTS2TqDAUSX2', 'KOL Explorer', 'https://kolexplorer.com/kol/ljc'],
  ['Coler', 'ColerCooks', '99xnE2zEFi8YhmKDaikc1EvH6ELTQJppnqUwMzmpLXrs', 'KOL Explorer', 'https://kolexplorer.com/kol/coler'],
  ['Cented', 'Cented7', 'CyaE1VxvBrahnPWkqm5VsdCvyS2QmNht2UFrKJHga54o', 'uwuu', 'https://uwuu.ai/trader/CyaE1VxvBrahnPWkqm5VsdCvyS2QmNht2UFrKJHga54o'],
  ['Mitch', 'idrawline', '4Be9CvxqHW6BYiRAxW9Q3xu1ycTMWaL5z8NX4HR3ha7t', 'uwuu', 'https://uwuu.ai/trader/4Be9CvxqHW6BYiRAxW9Q3xu1ycTMWaL5z8NX4HR3ha7t'],
  ['HarryPaulDavies', 'harrypauldavies', 'DuARUpsEzdVbVpSnbGipLJvWxaXUCPLDJDjNov6Rc6s6', 'Pump.fun', 'https://pump.fun/profile/HarryPaulDavies'],
  ['Cobie', '', '4TKyN1B2YZ44Eigib9C8gYhoPvD1cGnUiY8GVbPbDJCK', 'Pump.fun', 'https://pump.fun/profile/Cobie'],
].map(([name, handle, address, source, sourceUrl]) => ({
  name, address, socialUrl: handle ? 'https://x.com/' + handle : null, aliases: [] as string[], source, sourceUrl,
  directoryUrl: sourceUrl, collectedAt: source === 'Pump.fun' ? '2026-11-17T20:25:00.000Z' : '2026-11-17T06:40:00.000Z',
  kind: source === 'Pump.fun' ? 'Pump.fun profile' : 'KOL / trader', status: 'source-reported', identityVerified: false,
  requiresConfirmation: !handle,
  attributionNote: !handle ? 'Pump.fun username only. No linked X account; the person behind this wallet is unverified.' :
    source === 'Pump.fun' ? 'X handle linked by the Pump.fun profile. Source-reported attribution.' : 'Wallet attribution from a public listing.',
}));
