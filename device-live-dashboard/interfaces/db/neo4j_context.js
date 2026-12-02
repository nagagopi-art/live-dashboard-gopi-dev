import neo4j from "neo4j-driver";
import { createDatabaseSpan, endSpan } from '../apm.js';

export const driver = neo4j.driver(process.env.NEO_HOST||"bolt://localhost:7687", neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD||"123123123"),  { disableLosslessIntegers: true });

// Create a wrapper for session to include APM tracking
export const createTracedSession = () => {
  const session = driver.session();
  
  // Wrap the run method to include APM span tracking
  const originalRun = session.run;
  session.run = async function(query, params = {}) {
    const span = createDatabaseSpan('   neo4j.query', 'neo4j');
    
    if (span) {
      // Add query details to the span
      span.setLabel('db_statement', query);
      span.setLabel('db_type', 'neo4j');
      
      if (Object.keys(params).length > 0) {
        try {
          span.setLabel('db.params', JSON.stringify(params));
        } catch (e) {
          // Ignore serialization errors
        }
      }
    }
    
    try {
      const result = await originalRun.call(this, query, params);
      return result;
    } catch (error) {
      if (span) {
        span.setLabel('error', true);
        span.setLabel('error.message', error.message);
      }
      throw error;
    } finally {
      endSpan(span);
    }
  };
  
  return session;
};