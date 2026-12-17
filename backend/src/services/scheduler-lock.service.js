const LOCK_NAME = 'assessly:scheduled-jobs';

export async function acquireSchedulerLock(connection, lockName = LOCK_NAME) {
  const [rows] = await connection.execute('SELECT GET_LOCK(?, 0) acquired', [lockName]);
  if (Number(rows[0]?.acquired) !== 1) return null;
  return async () => {
    const [releaseRows] = await connection.execute('SELECT RELEASE_LOCK(?) released', [lockName]);
    return Number(releaseRows[0]?.released) === 1;
  };
}
