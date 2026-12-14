const mongoose = require('mongoose');
const dns = require('dns');

// Apply custom DNS servers only when explicitly configured (e.g. DNS_SERVERS=8.8.8.8,8.8.4.4)
if (process.env.DNS_SERVERS) {
  const servers = process.env.DNS_SERVERS
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (servers.length > 0) {
    try {
      dns.setServers(servers);
    } catch (e) {
      console.warn('[db] Could not apply DNS_SERVERS:', e.message);
    }
  }
}

async function connectDB() {
  if (mongoose.connection.readyState >= 1) return;
  const uri = typeof process.env.MONGODB_URI === 'string' ? process.env.MONGODB_URI.trim() : '';
  if (!uri) {
    throw new Error('MONGODB_URI environment variable is required');
  }
  await mongoose.connect(uri);
  console.log('MongoDB connected');
}

module.exports = { connectDB };
