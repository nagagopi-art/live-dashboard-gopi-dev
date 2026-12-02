import Pool from 'pg-pool';
import { config, hydrophoneConfig } from './db_config.js'
import pkg from 'pg';
import { logger } from '../logger.js';
const { types } = pkg;
types.setTypeParser(types.builtins.NUMERIC, parseFloat);

// Create the pool instance
const originalPool = new Pool(config);
export const hydrophonePool = new Pool(hydrophoneConfig);

// Track active clients
let activeClients = 0;
const maxClients = config.max || 10;

// Create a proxy to intercept connect and release calls
export const pool = {
  ...originalPool,
  connect: async function() {
    try {
      // Check if we're approaching the pool limit
      if (activeClients >= maxClients - 1) {
        console.warn(`WARNING: DB pool approaching max capacity! Active clients: ${activeClients}, Max: ${maxClients}`);
        logger.warn(`DB pool approaching max capacity! Active clients: ${activeClients}, Max: ${maxClients}`);
      }
      
      const client = await originalPool.connect();
      activeClients++;

      // Wrap the release method to track when clients are released
      const originalRelease = client.release;
      client.release = function(err) {
        activeClients--;
        return originalRelease.call(this, err);
      };
      
      return client;
    } catch (error) {
      if (error.message && error.message.includes('too many clients')) {
        console.error(`ERROR: DB POOL EXCEEDED! Max connections (${maxClients}) reached. Consider increasing pool size or optimizing connection usage.`);
        logger.error(`DB POOL EXCEEDED! Max connections (${maxClients}) reached. Consider increasing pool size or optimizing connection usage.`);
      }
      throw error;
    }
  },
  
  // Add method to get current active clients count
  getActiveClientCount: function() {
    return activeClients;
  },
  
  // Add method to get max clients
  getMaxClientCount: function() {
    return maxClients;
  },
  
  // Ensure other pool methods are passed through
  query: function(...args) {
    return originalPool.query(...args);
  },
  end: function(...args) {
    return originalPool.end(...args);
  },
  on: function(...args) {
    return originalPool.on(...args);
  }
};