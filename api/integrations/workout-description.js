// Shared workout text for activity integrations.
const isCardioSet = s => Number(s.minutes) > 0 && !(Number(s.reps) > 0);
const liveSets = e => (e.sets || []).filter(s => !s.warmup);
const kgText = v => String(Math.round(Number(v) * 100) / 100);
const num = v => Number(v) || 0;

function cardioText(s) {
  const km = s.distanceKm != null ? s.distanceKm : s.speedKmh ? s.speedKmh * s.minutes / 60 : null;
  return [`${num(s.minutes)} min`, km ? `${Math.round(km * 100) / 100} km` : null,
    s.incline ? `${num(s.incline)}%` : null].filter(Boolean).join(' · ');
}

export function descriptionFor(w) {
  const working = (w.exercises || []).flatMap(e => liveSets(e));
  if (working.length && working.every(isCardioSet)) {
    const lines = (w.exercises || []).filter(e => liveSets(e).length)
      .map(e => `${e.name}: ${liveSets(e).map(cardioText).join(', ')}`);
    if (w.records?.length) lines.push(`PRs: ${w.records.map(r => r.name).join(', ')}`);
    if (w.note) lines.push('', w.note);
    return [...lines, '', 'Logged with openGym'].join('\n');
  }
  const unit = w.unit === 'lb' ? 'lb' : 'kg';
  const body = [];
  let exercises = 0, sets = 0, volume = 0;
  for (const e of w.exercises || []) {
    const live = liveSets(e);
    if (!live.length) continue;
    exercises += 1;
    body.push(titleCase(e.name || 'Exercise'));
    live.forEach((s, i) => {
      sets += 1;
      if (isCardioSet(s)) body.push(`Set ${i + 1}: ${Math.round(num(s.minutes))} min`);
      else if (s.sides) {
        for (const side of [s.sides.left, s.sides.right]) volume += num(side?.weight) * num(side?.reps);
        body.push(`Set ${i + 1}: L ${kgText(s.sides.left?.weight)} x ${num(s.sides.left?.reps)} / R ${kgText(s.sides.right?.weight)} x ${num(s.sides.right?.reps)}`);
      }
      else {
        volume += num(s.weight) * num(s.reps);
        body.push(`Set ${i + 1}: ${kgText(s.weight, unit)} ${unit} x ${num(s.reps)}`);
      }
    });
    body.push('');
  }
  const head = ['Logged with openGym', ''];
  if (Array.isArray(w.records) && w.records.length) head.push(`🥇 ${w.records.length} Records`);
  head.push(`${exercises} Exercises, ${sets} Sets, ${Math.round(volume)} ${unit} lifted`, '');
  if (w.note) body.push('', w.note);
  return [...head, ...body].join('\n').trim();
}

function titleCase(s) {
  return String(s).replace(/(^|[^\p{L}\p{N}])(\p{L})/gu, (_, prefix, letter) => prefix + letter.toLocaleUpperCase());
}


// Average only recorded working-set ratings. Missing ratings do not imply an effort.
export function sessionRpe(w) {
  const values = [];
  for (const exercise of w.exercises || []) for (const set of liveSets(exercise)) {
    const parts = set.sides && set.rpe == null ? [set.sides.left, set.sides.right] : [set];
    for (const part of parts) {
      const rpe = part?.rpe;
      if (typeof rpe === 'number' && Number.isFinite(rpe) && rpe >= 1 && rpe <= 10) values.push(rpe);
    }
  }
  return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
}

export { titleCase };

// Keep the link intact when a destination limits description length.
export function descriptionWithLink(body, url, max = 3500) {
  if (!url) return body;
  const tail = `\n\nCheck the full workout on openGym:\n${url}`;
  return body.slice(0, Math.max(0, max - tail.length)) + tail;
}
