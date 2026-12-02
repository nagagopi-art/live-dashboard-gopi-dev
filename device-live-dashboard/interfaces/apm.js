import apm from 'elastic-apm-node';

// Get the APM instance that was started in index.js
// This allows us to reuse the same APM instance across the application
const getApm = () => {
  return apm;
};

// Helper function to create a database span
const createDatabaseSpan = (name, type = 'neo4j', subtype = 'query') => {
  const apmInstance = getApm();
  if (!apmInstance.currentTransaction) {
    return null;
  }
  return apmInstance.startSpan(name, { type: 'db', subtype, action: 'query' });
};

// Helper function to create a custom span
const createCustomSpan = (name, type = 'custom') => {
  const apmInstance = getApm();
  if (!apmInstance.currentTransaction) {
    return null;
  }
  return apmInstance.startSpan(name, { type });
};

// Helper function to end a span safely
const endSpan = (span) => {
  if (span) {
    span.end();
  }
};

export {
  getApm,
  createDatabaseSpan,
  createCustomSpan,
  endSpan
};
