// api/cameras-meta.js — Returns last-updated timestamp for camera data
const fs   = require('fs');
const path = require('path');

const META_PATH = path.join(__dirname, '..', 'data', 'oh-meta.json');

module.exports = (req, res) => {
  try {
    const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    return res.json(meta);
  } catch(e) {
    return res.json({ lastUpdated: null, error: 'No meta file yet' });
  }
};