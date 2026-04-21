// api/geocode.js — Mapbox Geocoding proxy (keeps API key server-side)
const fetch = require('node-fetch');

const MAPBOX_KEY = process.env.MAPBOX_KEY || '';

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.end();
  }

  if (!MAPBOX_KEY) {
    return res.status(500).json({ error: 'MAPBOX_KEY not configured on server.' });
  }

  // Parse: GET /api/geocode?address=...
  const url      = req.url || '';
  const queryIdx = url.indexOf('?');
  const queryStr = queryIdx >= 0 ? url.slice(queryIdx + 1) : '';
  const params = {};
  queryStr.split('&').forEach(p => {
    const [k, v] = p.split('=');
    if (k) params[decodeURIComponent(k)] = decodeURIComponent(v || '');
  });

  const address = params.address || params.q || params.addr;
  if (!address) {
    return res.status(400).json({ error: 'address parameter required.' });
  }

  const mapboxUrl = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(address)}.json?access_token=${MAPBOX_KEY}&limit=1&types=address,poi,place,locality`;

  try {
    const mbRes = await fetch(mapboxUrl);
    const data  = await mbRes.json();

    if (!data.features?.length) {
      return res.json({ error: 'Address not found.', address });
    }

    const feat = data.features[0];
    const [lng, lat] = feat.center;

    return res.json({
      address: feat.place_name,
      lat:     lat,
      lon:     lng,
      type:    feat.place_type?.[0] || 'place',
    });
  } catch(err) {
    return res.status(502).json({ error: 'Geocoding failed: ' + err.message });
  }
};
