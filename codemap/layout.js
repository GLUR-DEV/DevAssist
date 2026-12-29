// Code map: a place in 3D for every file. The same input always gives the same map: nothing here is random.
// Files sit in a ball per folder; folders with links between them move closer, and balls never overlap.

const SPACING = 9; // between two files of a folder
const GAP = 14; // between two folders
const add = (a, b, k = 1) => { a[0] += b[0] * k; a[1] += b[1] * k; a[2] += b[2] * k; };
const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const size = (v) => Math.hypot(v[0], v[1], v[2]);

// Evenly spread directions
function direction(i, n) {
  const y = n === 1 ? 0 : 1 - (2 * (i + 0.5)) / n;
  const r = Math.sqrt(1 - y * y);
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(angle) * r, y, Math.sin(angle) * r];
}

// `files` is [{ folder }], `links` [{ from, to }]. Resolves { folders: [{ pos, radius }], files: [pos], radius }.
function layout(folderCount, files, links) {
  const members = Array.from({ length: folderCount }, () => []);
  files.forEach((f, i) => members[f.folder].push(i));
  const radius = members.map((m) => (m.length < 2 ? SPACING * 0.6 : SPACING * (0.35 + 0.62 * Math.cbrt(m.length))));

  // 1. Folders: linked ones attract each other, all of them keep their distance
  const pull = new Map();
  for (const { from, to } of links) {
    const [a, b] = [files[from].folder, files[to].folder].sort((x, y) => x - y);
    if (a !== b) pull.set(`${a},${b}`, (pull.get(`${a},${b}`) || 0) + 1);
  }
  const spread = Math.max(...radius) + GAP * Math.cbrt(folderCount);
  const centre = radius.map((_, i) => direction(i, folderCount).map((x) => (folderCount === 1 ? 0 : x * spread * 1.6)));
  const STEPS = 400;
  for (let step = 0; step < STEPS; step++) {
    const heat = 0.12 * (1 - step / STEPS);
    const move = centre.map((c) => c.map((x) => -x * 0.25)); // towards the middle
    for (const [key, count] of pull) {
      const [a, b] = key.split(',').map(Number);
      const d = minus(centre[b], centre[a]);
      const k = Math.min(1, 0.25 + 0.1 * count);
      add(move[a], d, k);
      add(move[b], d, -k);
    }
    move.forEach((m, i) => add(centre[i], m, heat));
    for (let a = 0; a < folderCount; a++) {
      for (let b = a + 1; b < folderCount; b++) {
        const d = minus(centre[b], centre[a]);
        const far = size(d);
        const need = radius[a] + radius[b] + GAP;
        if (far >= need) continue;
        const u = far > 0.001 ? d.map((x) => x / far) : direction(a * folderCount + b, folderCount * folderCount);
        add(centre[a], u, -(need - far) / 2);
        add(centre[b], u, (need - far) / 2);
      }
    }
  }

  // 2. Files: inside their folder's ball, leaning towards what they are linked to
  const pos = files.map(() => [0, 0, 0]);
  members.forEach((m, f) => m.forEach((file, i) => {
    if (m.length > 1) add(pos[file], direction(i, m.length), radius[f] * 0.8);
    add(pos[file], centre[f]);
  }));
  // They push each other apart up to this distance, so a folder's ball is filled and not crowded on one side
  const apart = members.map((m, f) => Math.max(SPACING, (1.5 * radius[f]) / Math.cbrt(m.length)));
  for (let step = 0; step < 200; step++) {
    const move = files.map(() => [0, 0, 0]);
    for (const { from, to } of links) {
      const d = minus(pos[to], pos[from]);
      const k = 1 / (size(d) || 1);
      add(move[from], d, k);
      add(move[to], d, -k);
    }
    members.forEach((m, f) => {
      if (m.length < 2) return;
      for (const a of m) {
        const pullSize = size(move[a]) || 1;
        add(pos[a], move[a], (0.3 * (1 - step / 200)) / pullSize);
      }
      for (let x = 0; x < m.length; x++) {
        for (let y = x + 1; y < m.length; y++) {
          const d = minus(pos[m[y]], pos[m[x]]);
          const far = size(d) || 0.001;
          if (far >= apart[f]) continue;
          add(pos[m[x]], d, -(apart[f] - far) / 2 / far);
          add(pos[m[y]], d, (apart[f] - far) / 2 / far);
        }
      }
      const middle = [0, 0, 0];
      for (const a of m) add(middle, pos[a], 1 / m.length);
      const back = minus(centre[f], middle);
      for (const a of m) {
        add(pos[a], back);
        const d = minus(pos[a], centre[f]);
        const far = size(d);
        if (far > radius[f]) add(pos[a], d, radius[f] / far - 1);
      }
    });
  }

  // 3. Around the middle, scaled so that every map is equally big
  const middle = [0, 1, 2].map((k) => (Math.min(...centre.map((c, i) => c[k] - radius[i])) + Math.max(...centre.map((c, i) => c[k] + radius[i]))) / 2);
  for (const p of [...centre, ...pos]) add(p, middle, -1);
  const reach = Math.max(...centre.map((c, i) => size(c) + radius[i]));
  const scale = 100 / reach;
  const round = (v) => v.map((x) => Math.round(x * scale * 10) / 10 + 0);
  return { folders: centre.map((c, i) => ({ pos: round(c), radius: Math.round(radius[i] * scale * 10) / 10 })), files: pos.map(round) };
}

module.exports = { layout };
