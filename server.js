const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  });
  next();
});

// --- tiny in-memory cache + rate limit for the Roblox lookup proxy ---
const cache = new Map();
const hits = new Map();
const TTL = 10 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.t > TTL) cache.delete(k);
  hits.clear();
}, 60 * 1000).unref();

function limited(ip) {
  const n = (hits.get(ip) || 0) + 1;
  hits.set(ip, n);
  return n > 30; // 30 lookups / minute / IP
}

async function robloxJson(url, options = {}) {
  const r = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Roblox API returned ' + r.status);
  return r.json();
}

// Looks up PUBLIC profile info (id, display name, avatar). No login data involved.
app.get('/api/roblox/lookup', async (req, res) => {
  const username = String(req.query.username || '').trim();
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    return res.status(400).json({ error: 'Enter a valid Roblox username (3-20 letters, numbers or _).' });
  }
  if (limited(req.ip)) return res.status(429).json({ error: 'Too many lookups. Try again in a minute.' });

  const key = username.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return res.json(hit.data);

  try {
    const found = await robloxJson('https://users.roblox.com/v1/usernames/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usernames: [username], excludeBannedUsers: true }),
    });
    const user = found.data && found.data[0];
    if (!user) return res.status(404).json({ error: 'No Roblox user with that username.' });

    let avatar = '';
    try {
      const thumb = await robloxJson(
        `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${user.id}&size=150x150&format=Png&isCircular=false`
      );
      avatar = (thumb.data && thumb.data[0] && thumb.data[0].imageUrl) || '';
    } catch { /* avatar is optional */ }

    const data = { userId: user.id, username: user.name, displayName: user.displayName, avatar };
    cache.set(key, { t: Date.now(), data });
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: 'Could not reach Roblox right now. Try again shortly.' });
  }
});

app.get('/healthz', (req, res) => res.type('text').send('ok'));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.listen(PORT, () => console.log(`RoLauncher running on port ${PORT}`));
