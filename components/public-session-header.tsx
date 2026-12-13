export type PublicViewer = {
  handle: string;
  avatar: string;
  pro: boolean;
  tier?: string;
  wallet?: string;
  xUserId?: string;
  optedIn?: boolean;
  credits?: number;
};

/** Compact account menu. Pro is a word, not a colour. Sign out is a same-site POST. */
export function PublicSessionHeader({ viewer }: { viewer: PublicViewer }) {
  const status = viewer.pro ? 'Pro' : 'No Pro pass';
  return <details className="pot-session">
    <summary aria-label={'@' + viewer.handle + ', ' + status}>
      {viewer.avatar
        ? <img className="pot-avatar" src={viewer.avatar} alt="" width={28} height={28} />
        : <span className="pot-avatar" aria-hidden="true">{viewer.handle.slice(0, 1).toUpperCase()}</span>}
      <span>@{viewer.handle}</span>
    </summary>
    <div className="pot-session-panel">
      <span>{status}</span>
      <form method="post" action="/api/auth/x/logout">
        <button type="submit">Sign out</button>
      </form>
    </div>
  </details>;
}
