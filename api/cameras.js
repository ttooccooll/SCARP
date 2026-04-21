// api/cameras.js — Vercel serverless function
// Serves Ohio camera data from static JSON, proxies Overpass for other regions
const fetch = require('node-fetch');
const fs   = require('fs');
const path = require('path');

const OHIO_PATH = path.join(__dirname, '..', 'data', 'oh-statewide.json');
const OVERPASS  = 'https://overpass-api.de/api/interpreter';
const MAX_BBOX  = 6;

let ohioCache = null;
function getOhio() {
  if (!ohioCache) {
    try { ohioCache = JSON.parse(fs.readFileSync(OHIO_PATH, 'utf8')); } catch(e) {}
  }
  return ohioCache;
}

function overpassQuery(south, west, north, east) {
  return `[out:json][timeout:25];node["man_made"="surveillance"]("${south}","${west}","${north}","${east}");out body;`;
}

async function fetchFromOverpass(south, west, north, east) {
  const ds = Math.min(south, north);
  const dn = Math.max(south, north);
  const dw = Math.min(west, east);
  const de = Math.max(west, east);
  if (dn - ds > MAX_BBOX || de - dw > MAX_BBOX) {
    return { error: 'Area too large. Max 6° × 6°.' };
  }
  const body = overpassQuery(ds, dw, dn, de);
  const res  = await fetch(OVERPASS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'data=' + encodeURIComponent(body),
  });
  if (!res.ok) {
    const text = await res.text();
    return { error: 'Overpass error: ' + res.status };
  }
  const json    = await res.json();
  const cameras = (json.elements || []).map(n => ({
    lat: n.lat, lon: n.lon, tags: n.tags || {},
  }));
  return { cameras, generatedAt: Date.now(), region: 'overpass-custom' };
}

// ── Mapbox Geocoding ─────────────────────────────────────────────────────────
const MAPBOX_KEY = process.env.MAPBOX_KEY || '';

async function geocodeMapbox(addr) {
  if (!MAPBOX_KEY) return null;
  const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(addr)}.json?access_token=${MAPBOX_KEY}&limit=1&types=address,poi,place`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = await res.json();
  if (!data.features?.length) return null;
  const [lng, lat] = data.features[0].center;
  return { lat, lon: lng, name: data.features[0].place_name };
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.end();
  }

  // Parse URL
  const url      = req.url || '';
  const queryIdx = url.indexOf('?');
  const basePath  = queryIdx >= 0 ? url.slice(0, queryIdx) : url;
  const queryStr  = queryIdx >= 0 ? url.slice(queryIdx + 1) : '';
  const pathParts = basePath.replace(/^\/api\/cameras/, '').replace(/^\//, '').split('/');
  const regionFromPath = pathParts[0] || '';
  const params = {};
  if (queryStr) {
    queryStr.split('&').forEach(p => {
      const [k, v] = p.split('='); if (k) params[decodeURIComponent(k)] = decodeURIComponent(v || '');
    });
  }

  // ── GET /api/cameras?region=... ─────────────────────────────────────────
  if (req.method === 'GET') {
    const region = regionFromPath || params.region || 'oh-statewide';

    // Ohio (bundled static)
    if (region === 'oh-statewide' || region === 'oh-cincinnati' || region === 'oh-columbus') {
      const ohio = getOhio();
      if (ohio) return res.json(ohio);
      return res.status(503).json({ error: 'Ohio data not available.' });
    }

    // Named regions → Overpass
    const regionBounds = {
      'us-midwest':     [36.5, -95.5,  50.0, -80.0],
      'us-northeast':   [38.0, -80.5,  45.5, -66.5],
      'us-southeast':   [24.0, -91.0,  39.5, -74.5],
      'us-midatlantic': [35.0, -86.0,  40.5, -74.5],
      'us-west':        [31.5,-125.0,  49.5,-105.0],
      'us-texas':       [25.0,-107.0,  36.5, -89.0],
      'europe-west':    [36.0,  -8.0,  52.0,  12.0],
      'europe-uk':      [49.0,  -9.0,  61.0,   2.5],
    };

    if (region.startsWith('ua_')) {
      return res.status(400).json({ error: 'User-area regions must be drawn on the map.' });
    }

    const bounds = regionBounds[region];
    if (bounds) {
      const result = await fetchFromOverpass(...bounds);
      return res.json(result);
    }

    return res.status(404).json({ error: 'Unknown region: ' + region });
  }

  // ── POST /api/cameras — user-drawn bbox ──────────────────────────────────
  if (req.method === 'POST') {
    let body = {};
    try {
      const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
      body = JSON.parse(raw);
    } catch(e) {}

    const { south, west, north, east } = body;
    if (!south || !west || !north || !east) {
      return res.status(400).json({ error: 'bbox required: south, west, north, east.' });
    }
    return res.json(await fetchFromOverpass(+south, +west, +north, +east));
  }

  res.status(405).json({ error: 'Method not allowed.' });
};
