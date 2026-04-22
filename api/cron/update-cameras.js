// api/cron/update-cameras.js — Vercel Cron (runs weekly)
// Fetches fresh Ohio surveillance cameras from Overpass and writes to data/
// Vercel free tier: 1 execution/day. Paid: up to every minute.
// Trigger: GET /api/cron/update-cameras or Vercel cron schedule

const fetch  = require('node-fetch');
const fs    = require('fs');
const path  = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const OHIO_META_PATH = path.join(DATA_DIR, 'oh-meta.json');
const OHIO_DATA_PATH = path.join(DATA_DIR, 'oh-statewide.json');

// Ohio bounding box split into 3 horizontal slices for 25s timeout each
const OHIO_REGIONS = [
  { id: 'north',  south: 40.0,  west: -84.82, north: 42.0,  east: -80.50 },
  { id: 'central', south: 38.7, west: -84.82, north: 40.0,  east: -80.50 },
  { id: 'south',  south: 37.0,  west: -84.82, north: 38.7,  east: -80.50 },
];

const OVERPASS = 'https://overpass-api.de/api/interpreter';

function overpassQuery(south, west, north, east) {
  return `[out:json][timeout:30];
node["man_made"="surveillance"]("${south}","${west}","${north}","${east}");
out body;`;
}

function buildOhioBundle(cameras) {
  return JSON.stringify({
    region:      'oh-statewide',
    name:        'Ohio (statewide)',
    generatedAt: Date.now(),
    generatedISO: new Date().toISOString(),
    count:       cameras.length,
    cameras:     cameras,
  }, null, 2);
}

async function fetchRegion(region) {
  const body = overpassQuery(region.south, region.west, region.north, region.east);
  console.log(`[cron] Fetching ${region.id} (${region.south}-${region.north})…`);

  let attempts = 0;
  while (attempts < 3) {
    try {
      const res = await fetch(OVERPASS, {
        method: 'POST',
        headers: { 'User-Agent': 'SCARP/1.0 (sebaszchian@sebaszchian.xyz)' },
        body:    'data=' + encodeURIComponent(body),
        timeout: 28000,
      });

      if (res.status === 429 || res.status === 504) {
        // Rate limited or timeout — wait and retry
        const wait = parseInt(res.headers.get('Retry-After') || '30');
        console.log(`[cron] ${region.id} got ${res.status}, waiting ${wait}s…`);
        await new Promise(r => setTimeout(r, wait * 1000));
        attempts++;
        continue;
      }

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      return parseOverpassResponse(json);
    } catch(e) {
      console.error(`[cron] ${region.id} failed: ${e.message}`);
      attempts++;
      if (attempts >= 3) return [];
      await new Promise(r => setTimeout(r, 5000));
    }
  }
  return [];
}

module.exports = async (req, res) => {
  // Optional secret check so nobody can trigger it blindly
  if (process.env.CRON_SECRET && req.headers['x-cron-secret'] !== process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  console.log('[cron] Starting Ohio camera update…');
  const startAll = Date.now();

  const results = await Promise.all(OHIO_REGIONS.map(r => fetchRegion(r)));

  // Merge all regions, deduplicate by lat/lon (float precision)
  const seen = new Set();
  const merged = [];
  for (const region of results) {
    for (const cam of region) {
      const key = `${cam.lat.toFixed(6)},${cam.lon.toFixed(6)}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(cam);
      }
    }
  }

  const now = new Date().toISOString();
  const meta = {
    lastUpdated: now,
    regionCount: merged.length,
    regionBreakdown: {
      north:  results[0].length,
      central: results[1].length,
      south:  results[2].length,
    }
  };

  const bundle = buildOhioBundle(merged);
  fs.writeFileSync(OHIO_DATA_PATH, bundle);
  fs.writeFileSync(OHIO_META_PATH, JSON.stringify(meta, null, 2));

  const elapsed = ((Date.now() - startAll) / 1000).toFixed(1);
  console.log(`[cron] Done — ${merged.length} cameras in ${elapsed}s`);

  return res.json({ ok: true, cameras: merged.length, seconds: elapsed, updatedAt: now });
};