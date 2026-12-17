import { useEffect, useState } from 'react';
import { api } from '../services/api';
import { formatDateTime, getTimeZone } from '../utils/datetime';

export default function ServerClock() {
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      try {
        const clientBefore = Date.now();
        const data = await api.get('/time', { timeout: 5000 });
        const clientAfter = Date.now();
        const clientMidpoint = clientBefore + Math.round((clientAfter - clientBefore) / 2);
        if (!cancelled && Number.isFinite(Number(data.now))) setOffset(Number(data.now) - clientMidpoint);
      } catch {
        // Fall back to the browser clock when the server-time endpoint is unavailable.
      }
    };
    sync();
    const syncTimer = setInterval(sync, 5 * 60 * 1000);
    const clockTimer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearInterval(syncTimer);
      clearInterval(clockTimer);
    };
  }, []);

  return <div className="server-clock" title={`Time zone: ${getTimeZone()}`}>
    <span className="server-clock-dot" />
    <span>{formatDateTime(now + offset)}</span>
  </div>;
}
