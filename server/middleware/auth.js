const jwt = require('jsonwebtoken');


function requireAuth(roles = []) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) {
      return res.status(401).json({ error: 'Missing token' });
    }
    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      if (roles.length && !roles.includes(payload.role)) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }
      req.user = payload;
      next();
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
  };
}


function isClinicWifi(req) {
  const allowed = (process.env.CLINIC_WIFI_PUBLIC_IPS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
    .split(',')[0]
    .trim();
  return { verified: allowed.includes(ip), ip };
}

module.exports = { requireAuth, isClinicWifi };