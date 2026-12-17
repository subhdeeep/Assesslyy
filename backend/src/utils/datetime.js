function invalidDateError(label = 'date/time') {
  return Object.assign(new Error(`Invalid ${label}.`), { status: 400 });
}

export function toUtcMysql(value, label = 'date/time') {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) throw invalidDateError(label);
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export function assertChronological(startAt, deadline) {
  if (startAt && deadline && new Date(startAt) >= new Date(deadline)) {
    throw Object.assign(new Error('Deadline must be after the start time.'), { status: 400 });
  }
}
